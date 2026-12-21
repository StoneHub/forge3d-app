import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import * as THREE from 'three';
import { applyAssemblyTransform, viewportToScadMatrix } from './assembly-transform.js';

export function sanitizeExportFileName(name, fallback = 'part') {
  const cleaned = String(name ?? '')
    .replace(/\.(scad|stl|forge3dscene\.json|forge3d|json)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return cleaned || fallback;
}

/**
 * Serializes visible user meshes from the Y-up viewport into Z-up STL millimeters.
 * @param {THREE.Scene} scene The scene to export
 * @returns {string}
 */
export function exportSceneToSTL(scene) {
  const exportScene = new THREE.Scene();
  const ownedGeometry = [];
  scene.updateWorldMatrix(true, true);

  const collect = (object) => {
    if (!object.visible || object.userData?.forgeExcludeFromExport) return;
    if (object.isMesh && object.geometry?.getAttribute('position')?.count) {
      const mesh = object.clone(false);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(viewportToScadMatrix().multiply(object.matrixWorld));
      // Reflections reverse face winding. Correct only the export copy so the
      // resulting STL still describes outward-facing solid surfaces.
      if (mesh.matrix.determinant() < 0) {
        mesh.geometry = object.geometry.clone();
        ownedGeometry.push(mesh.geometry);
        if (!mesh.geometry.index) {
          mesh.geometry.setIndex(Array.from({ length: mesh.geometry.getAttribute('position').count }, (_, i) => i));
        }
        const index = mesh.geometry.index;
        for (let i = 0; i < index.count; i += 3) {
          const second = index.getX(i + 1);
          index.setX(i + 1, index.getX(i + 2));
          index.setX(i + 2, second);
        }
      }
      exportScene.add(mesh);
    }
    object.children.forEach(collect);
  };

  try {
    collect(scene);
    if (!exportScene.children.length) throw new Error('No visible geometry to export.');
    exportScene.updateMatrixWorld(true);
    return new STLExporter().parse(exportScene);
  } finally {
    ownedGeometry.forEach((geometry) => geometry.dispose());
  }
}

/**
 * Serializes a chosen subset of visible Assembly parts into a Z-up STL string,
 * using the exact same coordinate conversion and winding rules as exportSceneToSTL.
 * @param {Array<object>} parts
 * @returns {string}
 */
export function exportAssemblyPartsToSTL(parts = []) {
  const visibleParts = (parts || []).filter(
    (part) => part && part.visible !== false && part.geometry?.getAttribute?.('position')?.count,
  );
  if (!visibleParts.length) throw new Error('No visible selected part to export.');

  const group = new THREE.Group();
  for (const part of visibleParts) {
    const mesh = new THREE.Mesh(part.geometry);
    applyAssemblyTransform(mesh, part.transform);
    group.add(mesh);
  }
  return exportSceneToSTL(group);
}
