import { createDimensionBracket, createMeasurementOverlay, updateMeasurementOverlay } from './measurement-overlay.js';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { getAssemblyPartWorldBox, getGeometryWorldBox, applyAssemblyTransform, scadToViewportMatrix } from './assembly-transform.js';
import { getMaterialSwatch, getViewportBackgroundStops, normalizeRenderAppearance } from './render-appearance.js';
import { getThemeColors } from './theme.js';
import { getCameraFitDistance } from './camera-fit.js';
import { createPrintBedOutline } from './print-bed.js';
import { createSlicePreview, setSlicePreviewLayer, slicePlacement } from './slice-preview.js';

const DEFAULT_CAMERA = { theta: 0.8, phi: 0.6, dist: 50, panX: 0, panY: 0, panZ: 0 };
// Far enough back to see a whole printer bed; the camera's far plane is 2000.
const MAX_CAMERA_DISTANCE = 1500;

function createViewportBackgroundTexture(theme, appearance) {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  const colors = getThemeColors(theme);
  const [top, middle, bottom] = getViewportBackgroundStops(colors, appearance.background);
  gradient.addColorStop(0, top);
  gradient.addColorStop(0.56, middle);
  gradient.addColorStop(1, bottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createInfiniteGrid(theme) {
  const group = new THREE.Group();
  const fine = new THREE.GridHelper(800, 80, theme === 'dark' ? 0x243242 : 0xd7e0ea, theme === 'dark' ? 0x243242 : 0xd7e0ea);
  const major = new THREE.GridHelper(800, 16, theme === 'dark' ? 0x49627c : 0xa8bacd, theme === 'dark' ? 0x49627c : 0xa8bacd);
  [fine, major].forEach((grid, index) => {
    const materials = Array.isArray(grid.material) ? grid.material : [grid.material];
    materials.forEach((material) => {
      material.transparent = true;
      material.opacity = index === 0 ? (theme === 'dark' ? 0.2 : 0.32) : (theme === 'dark' ? 0.42 : 0.5);
      material.depthWrite = false;
    });
    grid.position.y = index === 0 ? -0.02 : -0.01;
    grid.userData.forgeExcludeFromExport = true;
    group.add(grid);
  });
  group.userData = { fine, major, fineStep: 10, majorStep: 50, forgeExcludeFromExport: true };
  return group;
}

function applyViewportAppearance(resources, theme, appearance) {
  if (!resources) return;
  resources.renderer.toneMappingExposure = appearance.exposure;
  resources.hemi.intensity = (theme === 'dark' ? 0.72 : 0.58) * (1.08 - appearance.contrast * 0.08);
  resources.key.intensity = (theme === 'dark' ? 0.42 : 0.36) * appearance.contrast;
  resources.fill.intensity = (theme === 'dark' ? 0.18 : 0.14) * Math.max(0.72, 1.3 - appearance.contrast * 0.35);
  resources.ambient.intensity = (theme === 'dark' ? 0.08 : 0.06) * Math.max(0.72, 1.25 - appearance.contrast * 0.25);
  if (resources.backgroundAppearance !== `${theme}:${appearance.background}`) {
    resources.background?.dispose?.();
    resources.background = createViewportBackgroundTexture(theme, appearance);
    resources.scene.background = resources.background;
    resources.backgroundAppearance = `${theme}:${appearance.background}`;
  }
}

function createPartMaterial({ appearance, selected = false, secondarySelected = false, locked = false, missing = false, theme }) {
  const color = new THREE.Color(getMaterialSwatch(appearance.material).color);
  if (missing) color.lerp(new THREE.Color(theme === 'dark' ? '#64748b' : '#94a3b8'), 0.55);
  const emissive = selected
    ? new THREE.Color(theme === 'dark' ? '#18455c' : '#2b6cb0')
    : secondarySelected
      ? new THREE.Color(theme === 'dark' ? '#5c2b16' : '#c24d1a')
      : new THREE.Color(0x000000);
  const emissiveIntensity = selected ? 0.45 : secondarySelected ? 0.32 : 0;
  return new THREE.MeshStandardMaterial({
    color,
    metalness: 0,
    roughness: 0.82,
    envMapIntensity: 0.12 + appearance.contrast * 0.08,
    emissive,
    emissiveIntensity,
    transparent: locked || missing,
    opacity: missing ? 0.42 : locked ? 0.75 : 1,
  });
}

function updateInfiniteGridPosition(group, targetX, targetZ) {
  if (!group?.userData) return;
  const { fine, major, fineStep, majorStep } = group.userData;
  fine.position.x = Math.round(targetX / fineStep) * fineStep;
  fine.position.z = Math.round(targetZ / fineStep) * fineStep;
  major.position.x = Math.round(targetX / majorStep) * majorStep;
  major.position.z = Math.round(targetZ / majorStep) * majorStep;
}

function updateCamera(camera, state) {
  const x = state.panX + state.dist * Math.sin(state.theta) * Math.cos(state.phi);
  const y = state.panY + state.dist * Math.sin(state.phi);
  const z = state.panZ + state.dist * Math.cos(state.theta) * Math.cos(state.phi);
  camera.position.set(x, y, z);
  camera.lookAt(state.panX, state.panY, state.panZ);
}

function frameBoundingBox(camera, state, box) {
  if (!box || box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1);
  const distance = getCameraFitDistance(radius, camera.fov, camera.aspect);
  camera.far = Math.max(2000, distance + radius * 2);
  camera.updateProjectionMatrix();
  Object.assign(state, DEFAULT_CAMERA, { dist: distance, panX: center.x, panY: center.y, panZ: center.z });
  updateCamera(camera, state);
}

function getPointerNdc(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
}

function snapValue(value, step) {
  return step ? Math.round(value / step) * step : value;
}

function buildBox(meshes) {
  const box = new THREE.Box3();
  let hasMesh = false;
  meshes.forEach((mesh) => {
    if (!mesh.visible) return;
    mesh.updateMatrixWorld(true);
    const bounds = getGeometryWorldBox(mesh.geometry, mesh.matrixWorld);
    if (bounds && !bounds.isEmpty()) {
      box.union(bounds);
      hasMesh = true;
    }
  });
  return hasMesh ? box : null;
}

function getAssemblyHandleColor(theme) {
  return theme === 'dark' ? 0xffd166 : 0xd99100;
}

function clearOverlay(root) {
  root.traverse((object) => {
    if (!object.userData.sharedGeometry && !object.isSprite) object.geometry?.dispose();
    if (object.material) {
      object.material.map?.dispose();
      object.material.dispose();
    }
  });
  root.clear();
}

function syncMeasurement(resources, measurement) {
  clearOverlay(resources.measureRoot);
  if (measurement?.enabled && measurement.points?.length) resources.measureRoot.add(createMeasurementOverlay(measurement));
}

function createSplitPlaneOverlay(splitPreview) {
  if (!splitPreview?.planeCenter || !splitPreview?.u || !splitPreview?.v || !splitPreview?.normal) return null;
  const group = new THREE.Group();
  group.userData.forgeExcludeFromExport = true;

  const u = new THREE.Vector3(...splitPreview.u);
  const v = new THREE.Vector3(...splitPreview.v);
  const normal = new THREE.Vector3(...splitPreview.normal);
  const center = new THREE.Vector3(...splitPreview.planeCenter);
  const width = Math.max(Number(splitPreview.planeWidth) || 20, 4);
  const height = Math.max(Number(splitPreview.planeHeight) || 20, 4);
  const intersects = splitPreview.status === 'intersects';
  const color = intersects ? 0xf07a45 : 0xfbbf24;

  const basis = new THREE.Matrix4().makeBasis(u, v, normal);
  basis.setPosition(center);
  group.applyMatrix4(basis);

  const planeGeometry = new THREE.PlaneGeometry(width, height);
  const planeMesh = new THREE.Mesh(
    planeGeometry,
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: intersects ? 0.22 : 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  planeMesh.renderOrder = 6;
  planeMesh.userData.forgeExcludeFromExport = true;
  group.add(planeMesh);

  const border = new THREE.LineSegments(
    new THREE.EdgesGeometry(planeGeometry),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.92, depthWrite: false }),
  );
  border.renderOrder = 7;
  border.userData.forgeExcludeFromExport = true;
  group.add(border);

  // Subtle crosshair lines across the plane for spatial depth clarity.
  const gridPoints = [
    new THREE.Vector3(-width / 2, 0, 0), new THREE.Vector3(width / 2, 0, 0),
    new THREE.Vector3(0, -height / 2, 0), new THREE.Vector3(0, height / 2, 0),
  ];
  const gridLines = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(gridPoints),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false }),
  );
  gridLines.renderOrder = 7;
  gridLines.userData.forgeExcludeFromExport = true;
  group.add(gridLines);

  // Positive-side normal indicator arrow so "+" vs "−" keep options are unambiguous.
  const arrowLen = Math.min(Math.max(Math.min(width, height) * 0.14, 3), 14);
  const shaft = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, arrowLen)]),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false }),
  );
  shaft.renderOrder = 8;
  shaft.userData.forgeExcludeFromExport = true;
  group.add(shaft);

  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(Math.max(arrowLen * 0.16, 0.7), Math.max(arrowLen * 0.32, 1.6), 12),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false }),
  );
  cone.rotation.x = Math.PI / 2;
  cone.position.z = arrowLen;
  cone.renderOrder = 8;
  cone.userData.forgeExcludeFromExport = true;
  group.add(cone);

  return group;
}

function syncSelection(resources, assemblyScene, selectedPartId, selectedPartIds, theme) {
  resources.selectionRoot.clear();
  resources.gizmoRoot.clear();
  const orderedIds = Array.isArray(selectedPartIds) && selectedPartIds.length > 0
    ? selectedPartIds
    : (selectedPartId ? [selectedPartId] : []);
  const primaryColor = theme === 'dark' ? 0x4fc3f7 : 0x1565c0;
  const secondaryColor = theme === 'dark' ? 0xf07a45 : 0xd2551f;

  orderedIds.forEach((partId) => {
    const part = assemblyScene?.parts?.find((candidate) => candidate.id === partId);
    const mesh = resources.assemblyMeshes.get(partId);
    if (!part || !mesh) return;
    mesh.updateMatrixWorld(true);
    const box = getAssemblyPartWorldBox(part);
    if (!box || box.isEmpty()) return;
    const helper = new THREE.Box3Helper(box, partId === selectedPartId ? primaryColor : secondaryColor);
    helper.userData.forgeExcludeFromExport = true;
    resources.selectionRoot.add(helper);
  });

  if (orderedIds.length !== 1) return;
  const selectedPart = assemblyScene?.parts?.find((part) => part.id === selectedPartId);
  const selectedMesh = resources.assemblyMeshes.get(selectedPartId);
  if (!selectedPart || !selectedMesh || selectedPart.locked) return;
  const box = getAssemblyPartWorldBox(selectedPart);
  if (!box || box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const handleColor = getAssemblyHandleColor(theme);
  const moveRadius = Math.max(Math.min(size.length() * 0.075, 3.4), 1.5);
  const moveHandle = new THREE.Mesh(
    new THREE.SphereGeometry(moveRadius, 18, 18),
    new THREE.MeshBasicMaterial({ color: handleColor, depthTest: false }),
  );
  moveHandle.position.set(center.x, box.max.y + 1.4, center.z);
  moveHandle.renderOrder = 10;
  moveHandle.userData = { forgeExcludeFromExport: true, gizmoType: 'move', partId: selectedPartId };
  resources.gizmoRoot.add(moveHandle);
  const rotateRadius = Math.max(Math.max(size.x, size.z) * 0.55, 6);
  const rotateHandle = new THREE.Mesh(
    new THREE.TorusGeometry(rotateRadius, 0.32, 16, 72),
    new THREE.MeshBasicMaterial({ color: handleColor, depthTest: false }),
  );
  rotateHandle.rotation.x = Math.PI / 2;
  rotateHandle.position.set(center.x, box.min.y + 0.2, center.z);
  rotateHandle.renderOrder = 9;
  rotateHandle.userData = { forgeExcludeFromExport: true, gizmoType: 'rotate', partId: selectedPartId };
  resources.gizmoRoot.add(rotateHandle);
  const rotateHitArea = new THREE.Mesh(
    new THREE.TorusGeometry(rotateRadius, 0.95, 12, 48),
    new THREE.MeshBasicMaterial({ color: handleColor, depthTest: false, transparent: true, opacity: 0.001 }),
  );
  rotateHitArea.rotation.copy(rotateHandle.rotation);
  rotateHitArea.position.copy(rotateHandle.position);
  rotateHitArea.renderOrder = 8;
  rotateHitArea.userData = { forgeExcludeFromExport: true, gizmoType: 'rotate', partId: selectedPartId };
  resources.gizmoRoot.add(rotateHitArea);
}

export function useThreeRenderer({
  canvasRef,
  mode = 'design',
  viewSettings,
  resetViewSignal = 0,
  fitViewSignal = 0,
  theme = 'dark',
  stlGeometry = null,
  assemblyScene = null,
  selectedPartId = null,
  selectedPartIds = null,
  measurement = null,
  activeModifyTool = null,
  surfacePickActive = false,
  holeTool = false,
  holePreview = null,
  splitPreview = null,
  designPrintBed = null,
  slicePreview = null,
  viewInsetRight = 0,
  onSurfacePick,
  onSelectAssemblyPart,
  onAssemblyMeasurementPick,
  onUpdateAssemblyPartTransform,
}) {
  const [scene, setScene] = useState(null);
  const resourcesRef = useRef(null);
  const cameraStateRef = useRef({ ...DEFAULT_CAMERA, down: false, button: -1, x: 0, y: 0 });
  const raycasterRef = useRef(new THREE.Raycaster());
  const interactionRef = useRef(null);
  const latestRef = useRef({});
  const signalsRef = useRef({ reset: resetViewSignal, fit: fitViewSignal });

  latestRef.current = { viewInsetRight, holeTool, surfacePickActive: Boolean(surfacePickActive || holeTool), activeModifyTool, onSurfacePick, mode, assemblyScene, selectedPartId, selectedPartIds, measurement, onAssemblyMeasurementPick, onSelectAssemblyPart, onUpdateAssemblyPartTransform };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const appearance = normalizeRenderAppearance(viewSettings?.appearance);
    const resizeTarget = canvas.parentElement || canvas;
    const nextScene = new THREE.Scene();
    const background = createViewportBackgroundTexture(theme, appearance);
    nextScene.background = background;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    Object.assign(cameraStateRef.current, DEFAULT_CAMERA, { down: false, button: -1, x: 0, y: 0 });
    updateCamera(camera, cameraStateRef.current);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = appearance.exposure;
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTexture = pmremGenerator.fromScene(new RoomEnvironment(renderer), 0.04).texture;
    pmremGenerator.dispose();
    nextScene.environment = envTexture;
    const hemi = new THREE.HemisphereLight(theme === 'dark' ? 0xcfe6ff : 0xfafcff, theme === 'dark' ? 0x243242 : 0xc6d2de, theme === 'dark' ? 0.78 : 0.62);
    hemi.userData.forgeExcludeFromExport = true;
    const key = new THREE.DirectionalLight(0xffffff, theme === 'dark' ? 0.42 : 0.36);
    key.position.set(30, 50, 30);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.userData.forgeExcludeFromExport = true;
    const fill = new THREE.DirectionalLight(theme === 'dark' ? 0x9fc5ff : 0xffffff, theme === 'dark' ? 0.18 : 0.14);
    fill.position.set(-35, 18, -24);
    fill.userData.forgeExcludeFromExport = true;
    const ambient = new THREE.AmbientLight(0xffffff, theme === 'dark' ? 0.08 : 0.06);
    ambient.userData.forgeExcludeFromExport = true;
    nextScene.add(hemi, key, fill, ambient);
    const resources = {
      scene: nextScene,
      camera,
      renderer,
      background,
      backgroundAppearance: `${theme}:${appearance.background}`,
      hemi,
      key,
      fill,
      ambient,
      grid: createInfiniteGrid(theme),
      axes: new THREE.AxesHelper(15),
      designRoot: new THREE.Group(),
      assemblyRoot: new THREE.Group(),
      printBedRoot: new THREE.Group(),
      slicePreviewRoot: new THREE.Group(),
      selectionRoot: new THREE.Group(),
      gizmoRoot: new THREE.Group(),
      measureRoot: new THREE.Group(),
      dimRoot: new THREE.Group(),
      displayMeshes: [],
      assemblyMeshes: new Map(),
      frameId: null,
      disposed: false,
      requestRender: () => {},
    };
    applyViewportAppearance(resources, theme, appearance);
    [resources.grid, resources.axes, resources.printBedRoot, resources.slicePreviewRoot, resources.selectionRoot, resources.gizmoRoot, resources.measureRoot, resources.dimRoot].forEach((item) => {
      item.userData.forgeExcludeFromExport = true;
    });
    [resources.grid, resources.axes, resources.designRoot, resources.assemblyRoot, resources.printBedRoot, resources.slicePreviewRoot, resources.selectionRoot, resources.gizmoRoot, resources.measureRoot, resources.dimRoot].forEach((item) => {
      nextScene.add(item);
    });
    resourcesRef.current = resources;
    setScene(nextScene);

    const getIntersections = (targets, event) => {
      const ndc = getPointerNdc(event, canvas);
      raycasterRef.current.setFromCamera(ndc, camera);
      return raycasterRef.current.intersectObjects(targets, false);
    };
    const getPlanePoint = (plane, event) => {
      const ndc = getPointerNdc(event, canvas);
      raycasterRef.current.setFromCamera(ndc, camera);
      const point = new THREE.Vector3();
      return raycasterRef.current.ray.intersectPlane(plane, point) ? point : null;
    };
    const onMouseDown = (event) => {
      const current = latestRef.current;
      if (event.button === 0 && (current.measurement?.enabled || current.surfacePickActive)) {
        interactionRef.current = { type: 'pick', x: event.clientX, y: event.clientY, moved: false };
      } else if (current.mode === 'assembly' && event.button === 0) {
        const selected = current.assemblyScene?.parts?.find((part) => part.id === current.selectedPartId);
        const gizmoHit = resources.gizmoRoot.visible ? getIntersections(resources.gizmoRoot.children, event)[0] : null;
        if (gizmoHit && selected && !selected.locked) {
          const box = getAssemblyPartWorldBox(selected);
          const center = box?.getCenter(new THREE.Vector3()) || new THREE.Vector3(...selected.transform.position);
          const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -center.y);
          const point = getPlanePoint(plane, event);
          if (point) {
            interactionRef.current = gizmoHit.object.userData.gizmoType === 'move'
              ? { type: 'move', partId: selected.id, plane, point, start: { ...selected.transform, position: [...selected.transform.position], rotation: [...selected.transform.rotation], scale: [...selected.transform.scale] } }
              : { type: 'rotate', partId: selected.id, plane, center, angle: Math.atan2(point.z - center.z, point.x - center.x), start: { ...selected.transform, position: [...selected.transform.position], rotation: [...selected.transform.rotation], scale: [...selected.transform.scale] } };
            return;
          }
        }
        const partHit = getIntersections(Array.from(resources.assemblyMeshes.values()), event)[0];
        if (partHit?.object?.userData?.partId) {
          const isMultiModify = current.activeModifyTool === 'merge'
            || current.activeModifyTool === 'subtract'
            || current.activeModifyTool === 'intersect';
          current.onSelectAssemblyPart?.(partHit.object.userData.partId, {
            toggle: Boolean(event.shiftKey || event.metaKey || event.ctrlKey || isMultiModify),
          });
          return;
        }
      }
      cameraStateRef.current.down = true;
      cameraStateRef.current.button = event.button;
      cameraStateRef.current.x = event.clientX;
      cameraStateRef.current.y = event.clientY;
    };
    const onMouseMove = (event) => {
      const interaction = interactionRef.current;
      if (interaction?.type === 'pick') {
        if (Math.hypot(event.clientX - interaction.x, event.clientY - interaction.y) > 4) interaction.moved = true;
      }
      if (interaction && interaction.type !== 'pick') {
        const current = latestRef.current;
        const part = current.assemblyScene?.parts?.find((candidate) => candidate.id === interaction.partId);
        const mesh = resources.assemblyMeshes.get(interaction.partId);
        if (!part || !mesh) return;
        if (interaction.type === 'move') {
          const point = getPlanePoint(interaction.plane, event);
          if (!point) return;
          const delta = point.clone().sub(interaction.point);
          const step = current.assemblyScene?.snap?.enabled === false ? 0 : current.assemblyScene?.snap?.translateStepMm || 1;
          interaction.next = { ...interaction.start, position: [snapValue(interaction.start.position[0] + delta.x, step), interaction.start.position[1], snapValue(interaction.start.position[2] + delta.z, step)] };
        } else {
          const point = getPlanePoint(interaction.plane, event);
          if (!point) return;
          const step = current.assemblyScene?.snap?.enabled === false ? 0 : current.assemblyScene?.snap?.rotateStepDeg || 15;
          const delta = THREE.MathUtils.radToDeg(Math.atan2(point.z - interaction.center.z, point.x - interaction.center.x) - interaction.angle);
          interaction.next = { ...interaction.start, rotation: [interaction.start.rotation[0], snapValue(interaction.start.rotation[1] + delta, step), interaction.start.rotation[2]] };
        }
        applyAssemblyTransform(mesh, interaction.next);
        syncSelection(resources, { parts: current.assemblyScene.parts.map((candidate) => candidate.id === part.id ? { ...candidate, transform: interaction.next } : candidate) }, part.id, [part.id], theme);
        resources.requestRender();
        return;
      }
      if (!cameraStateRef.current.down) return;
      const dx = event.clientX - cameraStateRef.current.x;
      const dy = event.clientY - cameraStateRef.current.y;
      cameraStateRef.current.x = event.clientX;
      cameraStateRef.current.y = event.clientY;
      if (cameraStateRef.current.button === 2) {
        const panSpeed = cameraStateRef.current.dist * 0.001;
        const right = new THREE.Vector3();
        const up = new THREE.Vector3(0, 1, 0);
        const forward = new THREE.Vector3(Math.sin(cameraStateRef.current.theta) * Math.cos(cameraStateRef.current.phi), Math.sin(cameraStateRef.current.phi), Math.cos(cameraStateRef.current.theta) * Math.cos(cameraStateRef.current.phi)).normalize();
        right.crossVectors(forward, up).normalize().multiplyScalar(-dx * panSpeed);
        const upVec = up.clone().multiplyScalar(-dy * panSpeed);
        cameraStateRef.current.panX -= right.x + upVec.x;
        cameraStateRef.current.panY -= right.y + upVec.y;
        cameraStateRef.current.panZ -= right.z + upVec.z;
      } else {
        cameraStateRef.current.theta -= dx * 0.01;
        cameraStateRef.current.phi = Math.max(-1.5, Math.min(1.5, cameraStateRef.current.phi + dy * 0.01));
      }
      updateCamera(camera, cameraStateRef.current);
      resources.requestRender();
    };
    const onMouseUp = (event) => {
      const interaction = interactionRef.current;
      const current = latestRef.current;
      if (event.target === canvas && interaction?.type === 'pick' && !interaction.moved && event.button === 0) {
        const hit = getIntersections(resources.displayMeshes, event)[0];
        if (hit) {
          const payload = { position: hit.point.toArray(), partId: hit.object.userData.partId || null };
          if (current.surfacePickActive && hit.face) {
            payload.normal = hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize().toArray();
            current.onSurfacePick?.(payload);
          } else if (current.measurement?.enabled) current.onAssemblyMeasurementPick?.(payload);
        }
      }
      if (interactionRef.current?.next) latestRef.current.onUpdateAssemblyPartTransform?.(interactionRef.current.partId, interactionRef.current.next);
      interactionRef.current = null;
      cameraStateRef.current.down = false;
      cameraStateRef.current.button = -1;
    };
    const onWheel = (event) => {
      event.preventDefault();
      cameraStateRef.current.dist = Math.max(3, Math.min(MAX_CAMERA_DISTANCE, cameraStateRef.current.dist * (1 + event.deltaY * 0.001)));
      updateCamera(camera, cameraStateRef.current);
      resources.requestRender();
    };
    const onContextMenu = (event) => {
      event.preventDefault();
    };
    const onResize = () => {
      const width = Math.max(resizeTarget.clientWidth || canvas.clientWidth || 1, 1);
      const height = Math.max(resizeTarget.clientHeight || canvas.clientHeight || 1, 1);
      camera.aspect = width / height;
      // A panel floating over the right edge: shift the picture left so the
      // model sits in the part of the viewport that is still visible.
      const inset = Math.max(0, Math.min(latestRef.current.viewInsetRight || 0, width * 0.6));
      if (inset) camera.setViewOffset(width, height, inset / 2, 0, width, height);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      resources.requestRender();
    };
    const renderFrame = () => {
      resources.frameId = null;
      if (resources.disposed) return;
      updateInfiniteGridPosition(resources.grid, cameraStateRef.current.panX, cameraStateRef.current.panZ);
      camera.updateMatrixWorld();
      updateMeasurementOverlay(resources.measureRoot, camera, canvas.clientWidth, canvas.clientHeight);
      updateMeasurementOverlay(resources.dimRoot, camera, canvas.clientWidth, canvas.clientHeight);
      renderer.render(nextScene, camera);
    };
    const requestRender = () => {
      if (resources.disposed || resources.frameId !== null) return;
      resources.frameId = requestAnimationFrame(renderFrame);
    };
    const onContextRestored = () => {
      requestRender();
    };
    resources.requestRender = requestRender;
    resources.applyViewInset = onResize;
    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    window.addEventListener('resize', onResize);
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => onResize()) : null;
    resizeObserver?.observe(resizeTarget);
    // Render on demand instead of spinning a continuous RAF loop when idle.
    onResize();
    const resizeTimeoutId = window.setTimeout(onResize, 50);
    return () => {
      resources.disposed = true;
      window.clearTimeout(resizeTimeoutId);
      if (resources.frameId !== null) cancelAnimationFrame(resources.frameId);
      resizeObserver?.disconnect();
      clearOverlay(resources.measureRoot);
      clearOverlay(resources.dimRoot);
      clearOverlay(resources.printBedRoot);
      clearOverlay(resources.slicePreviewRoot);
      renderer.dispose();
      envTexture.dispose();
      resources.background?.dispose?.();
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      window.removeEventListener('resize', onResize);
      resourcesRef.current = null;
    };
  }, [canvasRef, theme]);

  useEffect(() => {
    const resources = resourcesRef.current;
    if (!resources) return;
    const appearance = normalizeRenderAppearance(viewSettings?.appearance);
    applyViewportAppearance(resources, theme, appearance);
    resources.grid.visible = viewSettings.grid;
    resources.axes.visible = viewSettings.axes;
    clearOverlay(resources.dimRoot);
    clearOverlay(resources.printBedRoot);
    if (mode === 'assembly') {
      const bed = createPrintBedOutline(assemblyScene?.printBed, theme);
      if (bed) resources.printBedRoot.add(bed);
    } else if (designPrintBed && stlGeometry) {
      // The slicer centres the part on the bed, so draw the bed under the model.
      const bed = createPrintBedOutline(designPrintBed, theme);
      if (bed) {
        if (!stlGeometry.boundingBox) stlGeometry.computeBoundingBox();
        const [x, y, z] = slicePlacement(stlGeometry.boundingBox).bedOrigin;
        bed.position.set(x, z, -y);
        resources.printBedRoot.add(bed);
      }
    }
    if (mode === 'design') {
      resources.designRoot.clear();
      resources.displayMeshes = [];
      resources.assemblyRoot.clear();
      resources.assemblyMeshes = new Map();
      resources.selectionRoot.clear();
      resources.gizmoRoot.clear();
      clearOverlay(resources.measureRoot);
      if (stlGeometry) {
        const mesh = new THREE.Mesh(stlGeometry, createPartMaterial({ appearance, theme }));
        mesh.applyMatrix4(scadToViewportMatrix());
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        resources.designRoot.add(mesh);
        resources.displayMeshes.push(mesh);
        if (viewSettings.wireframe) {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(stlGeometry), new THREE.LineBasicMaterial({ color: new THREE.Color('#4fc3f7').multiplyScalar(0.6), transparent: true, opacity: appearance.edgeStrength }));
          edges.rotation.copy(mesh.rotation);
          edges.userData.forgeExcludeFromExport = true;
          resources.designRoot.add(edges);
        }
      }
    } else {
      resources.designRoot.clear();
      resources.displayMeshes = [];
      resources.assemblyRoot.clear();
      resources.assemblyMeshes = new Map();
      const selectedSet = new Set(Array.isArray(selectedPartIds) && selectedPartIds.length > 0 ? selectedPartIds : (selectedPartId ? [selectedPartId] : []));
      (assemblyScene?.parts || []).forEach((part) => {
        if (part.visible === false) return;
        const isPrimary = part.id === selectedPartId;
        const isSecondary = !isPrimary && selectedSet.has(part.id);
        const mesh = new THREE.Mesh(
          part.geometry,
          createPartMaterial({
            appearance,
            selected: isPrimary,
            secondarySelected: isSecondary,
            locked: part.locked,
            missing: part.status === 'missing',
            theme,
          }),
        );
        applyAssemblyTransform(mesh, part.transform);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.partId = part.id;
        resources.assemblyRoot.add(mesh);
        resources.displayMeshes.push(mesh);
        resources.assemblyMeshes.set(part.id, mesh);
        if (viewSettings.wireframe) {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(part.geometry), new THREE.LineBasicMaterial({ color: new THREE.Color(isPrimary ? '#4fc3f7' : isSecondary ? '#f07a45' : '#6d88a5'), transparent: true, opacity: appearance.edgeStrength }));
          edges.position.copy(mesh.position);
          edges.rotation.copy(mesh.rotation);
          edges.scale.copy(mesh.scale);
          edges.userData.forgeExcludeFromExport = true;
          resources.assemblyRoot.add(edges);
        }
      });

      syncSelection(resources, assemblyScene, selectedPartId, selectedPartIds, theme);
    }
    resources.gizmoRoot.visible = !measurement?.enabled && !holeTool && !activeModifyTool;
    syncMeasurement(resources, measurement);
    if (holePreview) {
      const cutter = new THREE.Mesh(holePreview.geometry, new THREE.MeshBasicMaterial({ color: 0xff6b78, transparent: true, opacity: 0.45, depthWrite: false }));
      cutter.userData.forgeExcludeFromExport = true;
      cutter.userData.sharedGeometry = true;
      resources.measureRoot.add(cutter);
    }
    if (splitPreview) {
      const planeOverlay = createSplitPlaneOverlay(splitPreview);
      if (planeOverlay) resources.measureRoot.add(planeOverlay);
    }
    const box = buildBox(resources.displayMeshes);
    if (viewSettings.dimensions && box) {
      const size = box.getSize(new THREE.Vector3());
      const min = box.min;
      const max = box.max;
      if (size.x > 0.1) resources.dimRoot.add(createDimensionBracket(new THREE.Vector3(min.x, min.y - 3, max.z + 3), new THREE.Vector3(max.x, min.y - 3, max.z + 3), new THREE.Vector3(0, 0, 2)));
      if (size.z > 0.1) resources.dimRoot.add(createDimensionBracket(new THREE.Vector3(max.x + 3, min.y - 3, min.z), new THREE.Vector3(max.x + 3, min.y - 3, max.z), new THREE.Vector3(2, 0, 0)));
      if (size.y > 0.1) resources.dimRoot.add(createDimensionBracket(new THREE.Vector3(max.x + 3, min.y, min.z - 3), new THREE.Vector3(max.x + 3, max.y, min.z - 3), new THREE.Vector3(2, 0, 0)));
    }
    const shouldReset = signalsRef.current.reset !== resetViewSignal;
    const shouldFit = signalsRef.current.fit !== fitViewSignal;
    signalsRef.current = { reset: resetViewSignal, fit: fitViewSignal };
    if (shouldReset) Object.assign(cameraStateRef.current, DEFAULT_CAMERA);
    if (shouldReset) updateCamera(resources.camera, cameraStateRef.current);
    if (shouldReset || shouldFit) {
      const fitBox = box?.clone() || new THREE.Box3();
      if (resources.printBedRoot.children.length) fitBox.union(new THREE.Box3().setFromObject(resources.printBedRoot));
      if (!fitBox.isEmpty()) frameBoundingBox(resources.camera, cameraStateRef.current, fitBox);
    }
    resources.requestRender();
  }, [mode, viewSettings, stlGeometry, assemblyScene, selectedPartId, selectedPartIds, measurement, activeModifyTool, holeTool, holePreview, splitPreview, resetViewSignal, fitViewSignal, theme, designPrintBed]);

  useEffect(() => { resourcesRef.current?.applyViewInset?.(); }, [scene, viewInsetRight]);

  // Sliced layers: built once per slice, then the slider only moves the draw range.
  const sliceToolpath = mode === 'design' ? slicePreview?.toolpath || null : null;
  const sliceBedCenter = slicePreview?.bedCenter;
  useEffect(() => {
    const resources = resourcesRef.current;
    if (!resources) return;
    clearOverlay(resources.slicePreviewRoot);
    if (!sliceToolpath || !stlGeometry) {
      resources.requestRender();
      return;
    }
    if (!stlGeometry.boundingBox) stlGeometry.computeBoundingBox();
    const lines = createSlicePreview(sliceToolpath, { modelBox: stlGeometry.boundingBox, bedCenter: sliceBedCenter });
    if (lines) resources.slicePreviewRoot.add(lines);
    resources.requestRender();
  }, [scene, sliceToolpath, sliceBedCenter, stlGeometry]);

  useEffect(() => {
    const resources = resourcesRef.current;
    if (!resources) return;
    resources.slicePreviewRoot.children.forEach((lines) => setSlicePreviewLayer(lines, slicePreview?.layer ?? Infinity));
    // While layers are shown the solid model would hide them. Camera layer 1
    // is never drawn, and the mesh stays "visible" so STL export still works.
    const hideModel = Boolean(sliceToolpath && resources.slicePreviewRoot.children.length && !slicePreview?.showModel);
    resources.designRoot.traverse((object) => object.layers.set(hideModel ? 1 : 0));
    resources.requestRender();
  }, [scene, sliceToolpath, slicePreview?.layer, slicePreview?.showModel, mode, viewSettings, stlGeometry, theme]);

  return scene;
}
