import {
  applyAssemblyPartBuildResult,
  getAssemblyPartRebuildBlockReason,
  getAssemblyRefreshBlockReason,
  isCurrentDesignRender,
  refreshAssemblyPartFromRender,
} from './forge3d/assembly-refresh.js';
import {
  appendMeasurementPick,
  clearMeasurementDraft,
  cloneMeasurementState,
  getAssemblyPartMeasurementSignature,
  seedMeasurementPartSnapshots,
} from './forge3d/measurement.js';
import { createHoleTool } from './forge3d/surface-hole.js';
import {
  getOrderedSelectedParts,
  normalizeAssemblySelection,
  removePartFromSelection,
  selectPartRange,
  selectSinglePart,
  setPrimarySelectedPart,
  swapPrimaryWithSecondary,
  togglePartInSelection,
} from './forge3d/assembly-selection.js';
import {
  applyAssemblySplitResult,
  buildSplitHalfName,
  createSplitTool,
} from './forge3d/assembly-split.js';
import { COLLAPSED_BOTTOM_PANEL_HEIGHT, DEFAULT_BOTTOM_PANEL_HEIGHT, clampBottomPanelHeight } from './forge3d/bottom-panel-layout.js';
import { normalizeTransform as cloneTransformState } from './forge3d/assembly-transform.js';
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import * as THREE from "three";
import Icons from "./forge3d/icons.jsx";
import { useThreeRenderer } from "./forge3d/renderer.js";
import { useSlicer } from "./forge3d/use-slicer.js";
import SlicePanel, { SLICE_PANEL_WIDTH } from "./forge3d/slice-panel.jsx";
import ExportDialog from "./forge3d/export-dialog.jsx";
import { DEFAULT_FILE_NAME, getDefaultWorkspace, loadWorkspace, saveWorkspace } from "./forge3d/workspace.js";
import { CodeEditor } from "./forge3d/editor.jsx";
import { extractOpenScadSymbols } from "./forge3d/editor-language.js";
import { exportAssemblyPartsToSTL, exportSceneToSTL, sanitizeExportFileName } from "./forge3d/exporter.js";
import { generateGrblGcode } from "./forge3d/gcode-export.js";
import GcodeExportDialog from "./forge3d/gcode-export-dialog.jsx";
import { parseSTL } from "./forge3d/stl-parser.js";
import { useLSP } from "./forge3d/lsp-client.js";
import { parseParams, applyParamChange } from "./forge3d/param-parser.js";
import { requireForgeAPI } from "./forge3d/forge-api.js";
import { useMcpModelBridge } from './forge3d/mcp-model-bridge.js';
import ForgeToolbar from "./forge3d/toolbar.jsx";
import StatusBar from "./forge3d/status-bar.jsx";
import StartSidebar from "./forge3d/start-sidebar.jsx";
import WorkspaceSidebar from "./forge3d/workspace-sidebar.jsx";
import ParamsSidebar from "./forge3d/params-sidebar.jsx";
import BottomPane from "./forge3d/bottom-pane.jsx";
import ViewportPane from "./forge3d/viewport-pane.jsx";
import DocsDrawer from "./forge3d/docs-drawer.jsx";
import AssemblySidebar from "./forge3d/assembly-sidebar.jsx";
import AssemblyInspector from "./forge3d/assembly-inspector.jsx";
import { createHistoryState, pushHistoryState, redoHistoryState, replaceHistoryState, undoHistoryState, updateHistoryPresent } from "./forge3d/history.js";
import { prepareTemplateInsertion } from "./forge3d/template-merge.js";
import { getThemeColors } from "./forge3d/theme.js";
import {
  createAssemblyGeometryFromDesignGeometry,
  createAssemblyGeometryFromStlBytes,
  createAssemblyPart,
  createCenteredTransform,
  createFloorAlignedTransform,
  deserializeAssemblyScene,
  duplicateAssemblyPart,
  getAssemblyPartMetrics,
} from "./forge3d/assembly.js";
import {
  applyAssemblyBooleanResult,
  createAssemblyBooleanIntent,
  createBooleanError,
  createDerivedBooleanPart,
} from "./forge3d/assembly-boolean.js";
import {
  buildAssemblyProject,
  collectAssemblyWatchPaths,
  computeAssemblyDirtySignature,
  computeProjectDocDirtySignature,
  normalizeSourceParams,
  normalizeSourceProfile,
  openAssemblyProject,
  partSourceToProject,
  projectSourceToPart,
  scadTransformToViewport,
  summarizeAssemblyProjectDiff,
} from "./forge3d/assembly-project.js";

function getParentDirectory(filePath) {
  if (!filePath) return null;
  const normalized = String(filePath).replace(/[\\/]+$/, '');
  const separatorIndex = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (separatorIndex <= 0) return null;
  return normalized.slice(0, separatorIndex);
}

function buildMergedInsertionStatus(itemName, mode, stats = {}) {
  const actionLabel = mode === 'replace' ? 'Replaced with' : mode === 'cursor' ? 'Inserted' : 'Added';
  const details = [];

  if (stats.reusedParamCount > 0) {
    details.push(`kept ${stats.reusedParamCount} existing param${stats.reusedParamCount === 1 ? '' : 's'}`);
  }

  if (stats.addedParamCount > 0) {
    details.push(`added ${stats.addedParamCount} new param${stats.addedParamCount === 1 ? '' : 's'}`);
  }

  if (stats.reusedSpecialCount > 0) {
    details.push(`reused ${stats.reusedSpecialCount} render setting${stats.reusedSpecialCount === 1 ? '' : 's'}`);
  }

  if (details.length === 0) return `${actionLabel} ${itemName}`;
  return `${actionLabel} ${itemName} (${details.join(', ')})`;
}

function extractDiagnosticLineNumber(entry) {
  if (entry && typeof entry === 'object' && Number.isInteger(entry.lineNumber)) {
    return entry.lineNumber;
  }

  const message = typeof entry === 'string'
    ? entry
    : (entry?.raw || entry?.message || '');
  const lineMatch = String(message).match(/\bline\s+(\d+)\b/i);
  return lineMatch ? Number.parseInt(lineMatch[1], 10) : null;
}

function buildCodeExcerpt(sourceCode, lineNumber, radius = 1) {
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return null;
  const lines = String(sourceCode || '').split(/\r?\n/);
  if (lines.length === 0) return null;

  const startLine = Math.max(1, lineNumber - radius);
  const endLine = Math.min(lines.length, lineNumber + radius);
  return {
    highlightLine: lineNumber,
    lines: Array.from({ length: endLine - startLine + 1 }, (_, index) => {
      const number = startLine + index;
      return { number, text: lines[number - 1] ?? '' };
    }),
  };
}

function createOpenScadIssue(lines, sourceCode, fallbackSeverity = 'error') {
  const filteredLines = Array.isArray(lines)
    ? lines.map((line) => String(line).trimEnd()).filter(Boolean)
    : [];
  const raw = filteredLines.join('\n').trim();
  const firstLine = filteredLines[0] || 'OpenSCAD reported an issue.';
  const severity = /^(warning|deprecated):/i.test(firstLine)
    ? 'warning'
    : /^(error):/i.test(firstLine)
      ? 'error'
      : fallbackSeverity;
  const message = firstLine.replace(/^(error|warning|deprecated):\s*/i, '').trim() || firstLine.trim();
  const lineNumber = extractDiagnosticLineNumber(raw);

  return {
    severity,
    message,
    raw,
    detail: filteredLines.slice(1).join('\n'),
    lineNumber,
    excerpt: buildCodeExcerpt(sourceCode, lineNumber),
  };
}

function parseOpenScadOutput(output, sourceCode, { treatLooseLinesAsIssues = true } = {}) {
  const normalizedLines = String(output || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean);

  if (normalizedLines.length === 0) {
    return { errors: [], warnings: [], logs: [] };
  }

  const groupedIssues = [];
  const looseLines = [];
  let currentIssue = null;

  normalizedLines.forEach((line) => {
    if (/^(error|warning|deprecated):/i.test(line)) {
      if (currentIssue) groupedIssues.push(currentIssue);
      currentIssue = { severity: /^(warning|deprecated):/i.test(line) ? 'warning' : 'error', lines: [line] };
      return;
    }

    if (currentIssue) {
      currentIssue.lines.push(line);
      return;
    }

    looseLines.push(line);
  });

  if (currentIssue) groupedIssues.push(currentIssue);

  if (treatLooseLinesAsIssues && groupedIssues.length === 0 && looseLines.length > 0) {
    groupedIssues.push({ severity: 'error', lines: looseLines });
  }

  const errors = [];
  const warnings = [];

  groupedIssues.forEach((issue) => {
    const entry = createOpenScadIssue(issue.lines, sourceCode, issue.severity);
    if (entry.severity === 'warning') {
      warnings.push(entry);
    } else {
      errors.push(entry);
    }
  });

  return { errors, warnings, logs: looseLines };
}

function buildRenderLifecycleLogEntries(response = {}, { includeStreams = true } = {}) {
  return [
    response.command ? `OpenSCAD command: ${response.command}` : null,
    Number.isInteger(response.exitCode) ? `Exit code: ${response.exitCode}` : null,
    Number.isInteger(response.elapsedMs) ? `OpenSCAD render time: ${response.elapsedMs}ms` : null,
    response.debugSourcePath ? `Debug source: ${response.debugSourcePath}` : null,
    includeStreams && response.stdout ? `stdout:\n${response.stdout}` : null,
    includeStreams && response.stderr ? `stderr:\n${response.stderr}` : null,
  ].filter(Boolean);
}

function formatBuildElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0
    ? `${minutes}m ${String(seconds).padStart(2, '0')}s`
    : `${seconds}s`;
}

function getRenderProfileConfig(profile) {
  if (profile === 'final') {
    return {
      id: 'final',
      label: 'Final',
      defineOverrides: [],
      statusSuffix: 'full detail',
    };
  }

  return {
    id: 'quick',
    label: 'Quick',
    defineOverrides: ['$fn=28', '$fa=14', '$fs=1.5'],
    statusSuffix: 'reduced detail',
  };
}

function appendIssueDetail(issue, detail) {
  if (!detail) return issue;
  return {
    ...issue,
    detail: [issue.detail, detail].filter(Boolean).join('\n\n'),
  };
}

function appendStageDetailToDiagnostics(diagnostics, detail) {
  if (!detail) return diagnostics;
  if (diagnostics.errors.length > 0) {
    return {
      ...diagnostics,
      errors: diagnostics.errors.map((entry, index) => index === 0 ? appendIssueDetail(entry, detail) : entry),
    };
  }
  if (diagnostics.warnings.length > 0) {
    return {
      ...diagnostics,
      warnings: diagnostics.warnings.map((entry, index) => index === 0 ? appendIssueDetail(entry, detail) : entry),
    };
  }
  return diagnostics;
}

function buildRenderDiagnostics(response, sourceCode) {
  const hasExplicitFailure = Boolean(response?.error);
  const diagnostics = parseOpenScadOutput(
    [response?.stderr, response?.stdout, response?.error].filter(Boolean).join('\n'),
    sourceCode,
    { treatLooseLinesAsIssues: hasExplicitFailure },
  );
  const renderDetail = [
    response?.command ? `Command:\n${response.command}` : null,
    Number.isInteger(response?.exitCode) ? `Exit code: ${response.exitCode}` : null,
    Number.isInteger(response?.elapsedMs) ? `Render time: ${response.elapsedMs}ms` : null,
    response?.debugSourcePath ? `Debug source:\n${response.debugSourcePath}` : null,
  ].filter(Boolean).join('\n\n');

  if (!hasExplicitFailure) {
    return diagnostics;
  }

  if (diagnostics.errors.length === 0 && diagnostics.warnings.length === 0) {
    const fallbackMessage = response?.error || 'OpenSCAD render failed.';
    const lineNumber = extractDiagnosticLineNumber(fallbackMessage);
    return {
      errors: [{
        severity: 'error',
        message: fallbackMessage,
        raw: fallbackMessage,
        detail: [
          renderDetail,
          response?.stdout ? `stdout:\n${response.stdout}` : null,
          response?.stderr ? `stderr:\n${response.stderr}` : null,
        ].filter(Boolean).join('\n\n'),
        lineNumber,
        excerpt: buildCodeExcerpt(sourceCode, lineNumber),
      }],
      warnings: [],
      logs: diagnostics.logs,
    };
  }

  return {
    errors: diagnostics.errors.map((entry, index) => index === 0 ? appendIssueDetail(entry, renderDetail) : entry),
    warnings: diagnostics.warnings.map((entry, index) => index === 0 && diagnostics.errors.length === 0 ? appendIssueDetail(entry, renderDetail) : entry),
    logs: diagnostics.logs,
  };
}

function createRenderStageError(stageLabel, error, response, sourceCode) {
  const message = error instanceof Error ? error.message : String(error || 'Unknown render pipeline failure.');
  const stageDetail = [
    `Pipeline stage:\n${stageLabel}`,
    Array.isArray(response?.stl) ? `STL bytes:\n${response.stl.length}` : null,
  ].filter(Boolean).join('\n\n');

  return appendStageDetailToDiagnostics(
    buildRenderDiagnostics({
      ...response,
      error: `Forge3D ${stageLabel.toLowerCase()} failed: ${message}`,
    }, sourceCode),
    stageDetail,
  );
}

function formatDiagnosticForPrompt(entry) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return String(entry);

  const parts = [];
  const severityLabel = entry.severity ? `${String(entry.severity).toUpperCase()}: ` : '';
  parts.push(`${severityLabel}${entry.message || entry.raw || 'Issue'}`);

  if (entry.detail) {
    parts.push(entry.detail);
  }

  if (entry.excerpt?.lines?.length) {
    const excerptText = entry.excerpt.lines
      .map(({ number, text }) => `${String(number).padStart(4, ' ')} | ${text}`)
      .join('\n');
    parts.push(`Code excerpt:\n${excerptText}`);
  }

  return parts.join('\n');
}

const DEFAULT_ASSEMBLY_SCENE = {
  parts: [],
  selectedPartId: null,
  selectedPartIds: [],
  snap: {
    enabled: true,
    translateStepMm: 1,
    rotateStepDeg: 15,
  },
};

const DEFAULT_ASSEMBLY_MEASUREMENT = {
  enabled: false,
  points: [],
  distance: null,
  history: [],
};



function snapMetric(value, step) {
  if (!step) return value;
  return Math.round(value / step) * step;
}

function applyAssemblySnap(transform, snap) {
  if (snap?.enabled === false) return cloneTransformState(transform);
  const next = cloneTransformState(transform);
  const translateStep = snap?.translateStepMm || 1;
  const rotateStep = snap?.rotateStepDeg || 15;
  next.position = next.position.map((value) => snapMetric(value, translateStep));
  next.rotation = next.rotation.map((value) => snapMetric(value, rotateStep));
  return next;
}

// ─── MAIN APP ────────────────────────────────────────────────────────
export default function Forge3D() {
  const ACTIVITY_RAIL_WIDTH = 44;
  const initialWorkspace = useMemo(() => loadWorkspace(), []);
  const initialPanelLayout = initialWorkspace.panelLayout || {};
  const [history, setHistory] = useState(() => createHistoryState(initialWorkspace.code));
  const code = history.present;
  const [result, setResult] = useState({ objects: [], logs: [], errors: [], warnings: [], variables: {} });
  const [activeTab, setActiveTab] = useState(initialWorkspace.workbenchTab || 'console');
  const [viewSettings, setViewSettings] = useState(initialWorkspace.viewSettings);
  const initialHasActiveCode = Boolean(initialWorkspace.currentFilePath || initialWorkspace.code.trim());
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof initialPanelLayout.sidebarOpen === 'boolean') {
      if (initialHasActiveCode && (initialWorkspace.activeActivity || 'start') === 'start') return false;
      return initialPanelLayout.sidebarOpen;
    }
    return !initialHasActiveCode;
  });
  const [sidebarTab, setSidebarTab] = useState(initialWorkspace.activeActivity || (initialWorkspace.code.trim() ? 'params' : 'start'));
  const [autoRun, setAutoRun] = useState(initialWorkspace.autoRun);
  const [autoRunAllowed, setAutoRunAllowed] = useState(false);
  const [renderProfile, setRenderProfile] = useState(initialWorkspace.renderProfile || 'quick');
  const [buildElapsedMs, setBuildElapsedMs] = useState(0);
  const [buildStatusDetail, setBuildStatusDetail] = useState('');
  const [currentFileName, setCurrentFileName] = useState(initialWorkspace.currentFileName || DEFAULT_FILE_NAME);
  const [currentFilePath, setCurrentFilePath] = useState(initialWorkspace.currentFilePath || null);
  const designDocumentIdRef = useRef(crypto.randomUUID());
  const [savedCode, setSavedCode] = useState(initialWorkspace.lastSavedCode ?? initialWorkspace.code);
  const [comparisonCode, setComparisonCode] = useState(initialWorkspace.comparisonCode ?? initialWorkspace.lastSavedCode ?? initialWorkspace.code);
  const [statusMessage, setStatusMessage] = useState('Workspace restored');
  const [zoomFactor, setZoomFactor] = useState(1);
  const [resetViewSignal, setResetViewSignal] = useState(0);
  const [fitViewSignal, setFitViewSignal] = useState(0);
  const [theme, setTheme] = useState(initialWorkspace.theme || 'dark');
  const [startState, setStartState] = useState(initialWorkspace.startState || { search: '', sectionFilter: 'all' });
  const [currentRenderMeta, setCurrentRenderMeta] = useState({ profileId: null, sourceCode: null });
  const [renderDependencies, setRenderDependencies] = useState({ documentId: null, paths: [] });
  const appRef = useRef(null);
  const contentRef = useRef(null);
  const canvasRef = useRef(null);
  const releaseScreenshotStartedRef = useRef(false);
  const timerRef = useRef(null);
  const editorRef = useRef(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [gcodeDialogOpen, setGcodeDialogOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [slicePanelOpen, setSlicePanelOpen] = useState(false);
  const [stlGeometry, setStlGeometry] = useState(null);
  const [mode, setMode] = useState('design');
  const [assemblyScenePath, setAssemblyScenePath] = useState(null);
  const [assemblyAutoRebuild, setAssemblyAutoRebuild] = useState(initialWorkspace.assemblyAutoRebuild ?? true);
  const latestAssemblyScenePathRef = useRef(assemblyScenePath);
  latestAssemblyScenePathRef.current = assemblyScenePath;
  const [booleanOperandId, setBooleanOperandId] = useState(null);
  const [assemblyHistory, setAssemblyHistory] = useState(() => createHistoryState(DEFAULT_ASSEMBLY_SCENE));
  const assemblyScene = assemblyHistory.present;
  const latestAssemblySceneRef = useRef(assemblyScene);
  latestAssemblySceneRef.current = assemblyScene;
  const [assemblyMeasurement, setAssemblyMeasurement] = useState(DEFAULT_ASSEMBLY_MEASUREMENT);
  const latestAssemblyMeasurementRef = useRef(assemblyMeasurement);
  latestAssemblyMeasurementRef.current = assemblyMeasurement;
  const [savedAssemblySignature, setSavedAssemblySignature] = useState(() => computeAssemblyDirtySignature(DEFAULT_ASSEMBLY_SCENE, DEFAULT_ASSEMBLY_MEASUREMENT));
  const latestSavedAssemblySignatureRef = useRef(savedAssemblySignature);
  latestSavedAssemblySignatureRef.current = savedAssemblySignature;
  const [pendingAssemblyExternalSnapshot, setPendingAssemblyExternalSnapshot] = useState(null);
  const [showAssemblyExternalDiff, setShowAssemblyExternalDiff] = useState(false);
  const [rebuildingPartIds, setRebuildingPartIds] = useState({});
  const assemblyProjectSessionRef = useRef(0);
  const partBuildTokensRef = useRef(new Map());
  const currentAssemblySignature = useMemo(
    () => computeAssemblyDirtySignature(assemblyScene, assemblyMeasurement),
    [assemblyScene, assemblyMeasurement],
  );
  const isAssemblyDirty = useMemo(() => {
    const hasContent = assemblyScene.parts.length > 0
      || (assemblyScene.unbuiltParts?.length || 0) > 0
      || (assemblyMeasurement.history?.length || 0) > 0;
    return hasContent && currentAssemblySignature !== savedAssemblySignature;
  }, [assemblyMeasurement.history?.length, assemblyScene.parts.length, assemblyScene.unbuiltParts?.length, currentAssemblySignature, savedAssemblySignature]);
  const staleAssemblyPartCount = useMemo(() => (
    [...assemblyScene.parts, ...(assemblyScene.unbuiltParts || [])]
      .filter((entry) => !entry.locked && entry.status === 'stale').length
  ), [assemblyScene.parts, assemblyScene.unbuiltParts]);
  const [holeTool, setHoleTool] = useState(false);
  const [holePick, setHolePick] = useState(null);
  const [holeDiameter, setHoleDiameter] = useState(5);
  const [holeError, setHoleError] = useState('');
  const [activeModifyTool, setActiveModifyTool] = useState(null);
  const [modifyError, setModifyError] = useState('');
  const [splitState, setSplitState] = useState({ mode: 'x', offset: 0, keep: 'both', facePick: null });
  const pendingModifyToolRef = useRef(null);
  const effectiveModifyTool = holeTool ? 'hole' : activeModifyTool;
  const normalizedSelection = useMemo(() => normalizeAssemblySelection(assemblyScene), [assemblyScene]);
  const selectedPartIds = normalizedSelection.selectedPartIds;
  const selectedAssemblyParts = useMemo(() => getOrderedSelectedParts(assemblyScene), [assemblyScene]);
  const holeTarget = assemblyScene.parts.find((part) => part.id === holePick?.partId);
  const holePreview = useMemo(() => {
    if (!holeTarget || !holePick || !holeTool) return null;
    try { return createHoleTool(holeTarget, holePick, holeDiameter); } catch { return null; }
  }, [holeTarget, holePick, holeDiameter, holeTool]);
  useEffect(() => () => holePreview?.geometry.dispose(), [holePreview]);
  const splitTarget = activeModifyTool === 'split' ? (selectedAssemblyParts[0] || null) : null;
  const splitPreview = useMemo(() => {
    if (!splitTarget || activeModifyTool !== 'split') return null;
    try { return createSplitTool(splitTarget, splitState, { includeGeometry: true }); } catch { return null; }
  }, [splitTarget, splitState, activeModifyTool]);
  useEffect(() => () => splitPreview?.geometry?.dispose(), [splitPreview]);
  useEffect(() => {
    setAssemblyMeasurement((current) => clearMeasurementDraft(current));
    setHolePick(null);
    setModifyError('');
    const pendingTool = pendingModifyToolRef.current;
    if (mode === 'assembly' && pendingTool && assemblyScene.parts.length > 0) {
      pendingModifyToolRef.current = null;
      if (pendingTool === 'hole') {
        setActiveModifyTool(null);
        setHoleTool(true);
      } else {
        setHoleTool(false);
        if (pendingTool === 'split') setSplitState({ mode: 'x', offset: 0, keep: 'both', facePick: null });
        setActiveModifyTool(pendingTool);
      }
      return;
    }
    setHoleTool(false);
    setActiveModifyTool(null);
  }, [mode, stlGeometry, assemblyScene.parts]);
  const [assemblyBooleanState, setAssemblyBooleanState] = useState({ running: false, operation: null });
  const [lastBooleanFailure, setLastBooleanFailure] = useState(null);
  const [building, setBuilding] = useState(false);
  const [lspDiagnostics, setLspDiagnostics] = useState({ errors: [], warnings: [], markers: [] });
  const [showDiffEditor, setShowDiffEditor] = useState(false);
  const [activeReference, setActiveReference] = useState(null);
  const [pendingExternalSnapshot, setPendingExternalSnapshot] = useState(null);
  const forgeAPI = requireForgeAPI();

  // ─── Phase 1 state ──────────────────────────────────────────────────
  const [recentFiles, setRecentFiles] = useState([]);
  const [workspaceFolder, setWorkspaceFolder] = useState(null);
  const [workspaceFiles, setWorkspaceFiles] = useState([]);
  const [parsedParams, setParsedParams] = useState([]);

  // ─── Resizable panels ───────────────────────────────────────────────
  const [sidebarWidth, setSidebarWidth] = useState(initialPanelLayout.sidebarWidth ?? 240);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(() => clampBottomPanelHeight(initialPanelLayout.bottomPanelHeight ?? DEFAULT_BOTTOM_PANEL_HEIGHT));
  const lastExpandedBottomHeightRef = useRef(bottomPanelHeight > COLLAPSED_BOTTOM_PANEL_HEIGHT ? bottomPanelHeight : DEFAULT_BOTTOM_PANEL_HEIGHT);
  const bottomPanelCollapsed = bottomPanelHeight === COLLAPSED_BOTTOM_PANEL_HEIGHT;
  const [editorWidth, setEditorWidth] = useState(initialPanelLayout.editorWidth ?? 480);
  const resizingRef = useRef(null); // null | 'sidebar' | 'bottom' | 'editor'
  const dragStartRef = useRef({});
  const shouldAutoFitViewRef = useRef(true);

  const DEFAULT_SIDEBAR_WIDTH = 240;
  const DEFAULT_EDITOR_WIDTH = 480;
  const MIN_SIDEBAR_WIDTH = 180;
  const MAX_SIDEBAR_WIDTH = 420;
  const MIN_EDITOR_WIDTH = 280;
  const MIN_VIEWPORT_WIDTH = 320;
  const MIN_BOTTOM_PANEL_HEIGHT = COLLAPSED_BOTTOM_PANEL_HEIGHT;

  const buildIdRef = useRef(0);
  const buildStartRef = useRef(0);
  const buildTimeoutRef = useRef(null);
  const booleanRequestIdRef = useRef(0);
  const activeBooleanRequestIdRef = useRef(null);
  const renderRequestIdRef = useRef(null);
  const renderLogBufferRef = useRef([]);
  const latestRenderedGeometryRef = useRef(null);
  const latestRenderMetaRef = useRef(currentRenderMeta);
  const latestDesignDocumentRef = useRef(null);
  const updateCurrentRenderMeta = useCallback((meta) => {
    latestRenderMetaRef.current = meta;
    setCurrentRenderMeta(meta);
  }, []);
  const currentBuildProfileRef = useRef(getRenderProfileConfig(initialWorkspace.renderProfile || 'quick'));
  const BUILD_TIMEOUT = 5 * 60 * 1000;

  const colors = getThemeColors(theme);
  const activeRenderProfile = useMemo(() => getRenderProfileConfig(renderProfile), [renderProfile]);
  const projectWorkingDirectory = useMemo(() => workspaceFolder || getParentDirectory(currentFilePath), [workspaceFolder, currentFilePath]);
  const documentSymbols = useMemo(() => extractOpenScadSymbols(code), [code]);
  const previewCode = code;
  const selectedAssemblyPart = selectedAssemblyParts[0] || null;
  const selectedAssemblyMetrics = useMemo(
    () => (selectedAssemblyPart ? getAssemblyPartMetrics(selectedAssemblyPart) : null),
    [selectedAssemblyPart],
  );
  const currentDesignDocument = { documentId: designDocumentIdRef.current, filePath: currentFilePath, sourceCode: previewCode };
  latestDesignDocumentRef.current = currentDesignDocument;
  const currentRenderContext = { geometry: stlGeometry, renderMeta: currentRenderMeta, document: currentDesignDocument, building };
  const hasCurrentRenderableGeometry = isCurrentDesignRender(currentRenderContext);
  const hasCurrentFinalRender = hasCurrentRenderableGeometry && currentRenderMeta.profileId === 'final';
  const canEnterAssembly = Boolean(hasCurrentRenderableGeometry || assemblyScene.parts.length > 0 || (assemblyScene.unbuiltParts?.length || 0) > 0);
  const refreshCurrentRenderBlockReason = getAssemblyRefreshBlockReason(selectedAssemblyPart, currentRenderContext);
  const canRefreshCurrentRender = !refreshCurrentRenderBlockReason;
  const booleanBusy = assemblyBooleanState.running;
  const booleanOperandOptions = useMemo(
    () => assemblyScene.parts.filter((part) => part.id !== selectedAssemblyPart?.id),
    [assemblyScene.parts, selectedAssemblyPart],
  );

  useEffect(() => {
    if (!selectedAssemblyPart || booleanOperandOptions.length === 0) {
      if (booleanOperandId !== null) setBooleanOperandId(null);
      return;
    }
    if (!booleanOperandOptions.some((part) => part.id === booleanOperandId)) {
      setBooleanOperandId(booleanOperandOptions[0].id);
    }
  }, [booleanOperandId, booleanOperandOptions, selectedAssemblyPart]);

  // ─── History ────────────────────────────────────────────────────────
  const applyCodeChange = useCallback((nextCodeOrUpdater) => {
    setHistory((current) => {
      const nextCode = typeof nextCodeOrUpdater === 'function'
        ? nextCodeOrUpdater(current.present)
        : nextCodeOrUpdater;
      return pushHistoryState(current, nextCode);
    });
  }, []);

  const replaceCodeWithoutHistory = useCallback((nextCode) => {
    setHistory(replaceHistoryState(nextCode));
  }, []);

  const undoCode = useCallback(() => {
    let changed = false;
    setHistory((current) => {
      const result = undoHistoryState(current);
      changed = result.changed;
      return result.state;
    });
    if (changed) setStatusMessage('Undo applied');
  }, []);

  const redoCode = useCallback(() => {
    let changed = false;
    setHistory((current) => {
      const result = redoHistoryState(current);
      changed = result.changed;
      return result.state;
    });
    if (changed) setStatusMessage('Redo applied');
  }, []);

  const canUndoCode = history.past.length > 0;
  const canRedoCode = history.future.length > 0;
  const canUndoAssembly = assemblyHistory.past.length > 0;
  const canRedoAssembly = assemblyHistory.future.length > 0;
  const canUndo = mode === 'assembly' ? canUndoAssembly : canUndoCode;
  const canRedo = mode === 'assembly' ? canRedoAssembly : canRedoCode;
  const isDirty = code !== savedCode;
  const hasComparisonDiff = code !== comparisonCode;

  const updateStartState = useCallback((partialState) => {
    setStartState((current) => ({ ...current, ...partialState }));
  }, []);

  const expandBottomPanel = useCallback(() => {
    const maximum = Math.min(520, (appRef.current?.clientHeight || window.innerHeight) - 220);
    setBottomPanelHeight((height) => clampBottomPanelHeight(
      height === COLLAPSED_BOTTOM_PANEL_HEIGHT ? lastExpandedBottomHeightRef.current : height, maximum,
    ));
  }, []);

  const renderTriggerRef = useRef(null);
  const replaceRenderLogs = useCallback((nextLogs) => {
    renderLogBufferRef.current = nextLogs;
    setResult((current) => ({
      ...current,
      logs: nextLogs,
    }));
  }, []);

  // ─── STL loader helper ───────────────────────────────────────────────
  const loadStlBytes = useCallback((bytes, elapsed) => {
    const stlBytes = bytes instanceof Uint8Array
      ? bytes
      : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes));

    if (stlBytes.byteLength < 84) {
      throw new Error(`STL output is too small to parse (${stlBytes.byteLength} bytes).`);
    }

    const parsed = parseSTL(stlBytes);
    if (!Number.isFinite(parsed.triangleCount) || parsed.triangleCount <= 0 || parsed.vertices.length === 0) {
      throw new Error('STL output contained no triangles.');
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(parsed.vertices, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(parsed.normals, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const bounds = geometry.boundingBox;
    const sphere = geometry.boundingSphere;
    const boundsAreFinite = bounds
      && Number.isFinite(bounds.min.x)
      && Number.isFinite(bounds.min.y)
      && Number.isFinite(bounds.min.z)
      && Number.isFinite(bounds.max.x)
      && Number.isFinite(bounds.max.y)
      && Number.isFinite(bounds.max.z);

    if (!boundsAreFinite || !sphere || !Number.isFinite(sphere.radius) || sphere.radius <= 0) {
      throw new Error('STL geometry parsed, but produced invalid bounds for viewport rendering.');
    }

    latestRenderedGeometryRef.current = geometry;
    setStlGeometry(geometry);
    return parsed.triangleCount;
  }, []);

  const queueAutoFitView = useCallback(() => {
    shouldAutoFitViewRef.current = true;
  }, []);

  const queueAssemblyFitView = useCallback(() => {
    queueAutoFitView();
    setFitViewSignal((value) => value + 1);
  }, [queueAutoFitView]);

  const clearBuildTimeout = useCallback((timeoutHandle = buildTimeoutRef.current) => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    if (buildTimeoutRef.current === timeoutHandle) {
      buildTimeoutRef.current = null;
    }
  }, []);

  const resetAssemblyState = useCallback(({ keepMode = false } = {}) => {
    // Every caller starts a different design document, including unsaved examples.
    designDocumentIdRef.current = crypto.randomUUID();
    buildIdRef.current += 1;
    clearBuildTimeout();
    const requestId = renderRequestIdRef.current;
    renderRequestIdRef.current = null;
    if (requestId) {
      Promise.resolve().then(() => forgeAPI.cancelOpenScadRender(requestId)).catch(() => {});
    }
    latestRenderedGeometryRef.current = null;
    updateCurrentRenderMeta({ profileId: null, sourceCode: null });
    setStlGeometry(null);
    setBuilding(false);
    setBuildStatusDetail('');
    setAssemblyHistory(replaceHistoryState(DEFAULT_ASSEMBLY_SCENE));
    setAssemblyMeasurement(DEFAULT_ASSEMBLY_MEASUREMENT);
    setAssemblyScenePath(null);
    setBooleanOperandId(null);
    if (typeof setLastBooleanFailure === 'function') setLastBooleanFailure(null);
    if (!keepMode) setMode('design');
  }, [clearBuildTimeout, forgeAPI, updateCurrentRenderMeta]);

  const replaceAssemblySceneWithoutHistory = useCallback((nextScene) => {
    setAssemblyHistory(replaceHistoryState(nextScene));
  }, []);

  const updateAssemblyScene = useCallback((updater, { recordHistory = true } = {}) => {
    setAssemblyHistory((current) => {
      const baseScene = current.present;
      const nextScene = typeof updater === 'function' ? updater(baseScene) : updater;
      if (!nextScene || Object.is(nextScene, baseScene)) return current;
      return recordHistory
        ? pushHistoryState(current, nextScene)
        : updateHistoryPresent(current, nextScene);
    });
  }, []);

  const resolveAssemblyPartName = useCallback((partId) => (
    assemblyScene.parts.find((part) => part.id === partId)?.name || 'Measurement'
  ), [assemblyScene.parts]);

  const resolveAssemblyPartSnapshot = useCallback((partId) => {
    const part = latestAssemblySceneRef.current.parts.find((entry) => entry.id === partId);
    return getAssemblyPartMeasurementSignature(part);
  }, []);

  const undoAssemblyScene = useCallback(() => {
    let changed = false;
    setAssemblyHistory((current) => {
      const result = undoHistoryState(current);
      changed = result.changed;
      return result.state;
    });
    if (changed) {
      setAssemblyMeasurement((current) => clearMeasurementDraft(current, { disable: false }));
      setStatusMessage('Assembly undo applied');
    }
  }, []);

  const redoAssemblyScene = useCallback(() => {
    let changed = false;
    setAssemblyHistory((current) => {
      const result = redoHistoryState(current);
      changed = result.changed;
      return result.state;
    });
    if (changed) {
      setAssemblyMeasurement((current) => clearMeasurementDraft(current, { disable: false }));
      setStatusMessage('Assembly redo applied');
    }
  }, []);

  const handleAssemblyMeasurementPick = useCallback((payload) => {
    if (!payload?.position) return;
    let nextStatus = null;
    setAssemblyMeasurement((current) => {
      const { entry, nextMeasurement } = appendMeasurementPick(
        current,
        payload,
        resolveAssemblyPartName,
        resolveAssemblyPartSnapshot,
      );
      nextStatus = entry
        ? `Logged measurement ${entry.distance.toFixed(2)} mm`
        : 'First point picked. Click a second point to log the measurement.';
      return nextMeasurement;
    });
    if (nextStatus) setStatusMessage(nextStatus);
  }, [resolveAssemblyPartName, resolveAssemblyPartSnapshot]);

  const handleMeasurementPrimaryAction = useCallback(() => {
    setHoleTool(false);
    setHolePick(null);
    setActiveModifyTool(null);
    setModifyError('');
    let activating = false;
    setAssemblyMeasurement((current) => {
      const shouldActivate = !(current.enabled || current.points.length > 0);
      activating = shouldActivate;
      return shouldActivate
        ? { ...cloneMeasurementState(current), enabled: true, points: [], distance: null }
        : clearMeasurementDraft(current);
    });
    setStatusMessage(activating ? 'Pick two points in the viewport to log a measurement' : 'Cleared active measurement picks');
  }, []);

  const handleClearMeasurementHistory = useCallback(() => {
    setAssemblyMeasurement((current) => ({
      ...clearMeasurementDraft(current, { disable: current.enabled === false }),
      history: [],
    }));
    setStatusMessage('Cleared measurement log');
  }, []);

  const addAssemblyPart = useCallback(({ name, source, geometry, build = null, centerOnAdd = false, switchMode = true }) => {
    const basePart = createAssemblyPart({ name, source, geometry, build, status: 'current' });
    const floorTransform = centerOnAdd ? createCenteredTransform(basePart) : createFloorAlignedTransform(basePart);
    const nextPart = { ...basePart, transform: floorTransform };

    updateAssemblyScene((current) => ({
      ...current,
      parts: [...current.parts, nextPart],
      selectedPartId: nextPart.id,
      selectedPartIds: [nextPart.id],
    }));
    setAssemblyMeasurement((current) => clearMeasurementDraft(current));
    if (switchMode) {
      setMode('assembly');
      setSidebarTab('assembly');
      setSidebarOpen(true);
    }
    queueAssemblyFitView();
    return nextPart;
  }, [queueAssemblyFitView, updateAssemblyScene]);

  const addCurrentRenderToAssembly = useCallback(({ centerOnAdd = false, switchMode = true } = {}) => {
    const geometry = latestRenderedGeometryRef.current || stlGeometry;
    const renderMeta = latestRenderMetaRef.current;
    if (!isCurrentDesignRender({ geometry, renderMeta, document: latestDesignDocumentRef.current, building: Boolean(renderRequestIdRef.current) })) {
      setStatusMessage('Build the current design before adding it to Assembly Mode');
      return null;
    }

    const baseName = currentFileName.replace(/\.scad$/i, '') || 'Current Render';
    const nextPart = addAssemblyPart({
      name: baseName,
      // An unsaved design keeps its code so a saved project can reopen it as inline-scad.
      source: renderMeta.filePath
        ? { kind: 'active-render', filePath: renderMeta.filePath, documentId: renderMeta.documentId }
        : { kind: 'active-render', filePath: null, documentId: renderMeta.documentId, code: renderMeta.sourceCode ?? null },
      build: renderMeta.build || null,
      geometry: createAssemblyGeometryFromDesignGeometry(geometry),
      centerOnAdd,
      switchMode,
    });
    setStatusMessage(`Added ${nextPart.name} to Assembly Mode`);
    return nextPart;
  }, [addAssemblyPart, currentFileName, stlGeometry]);

  const updateAssemblyPart = useCallback((partId, updater) => {
    updateAssemblyScene((current) => {
      let changed = false;
      const nextParts = current.parts.map((part) => {
        if (part.id !== partId) return part;
        const nextPart = typeof updater === 'function' ? updater(part) : { ...part, ...updater };
        if (nextPart !== part) changed = true;
        return nextPart;
      });
      return changed ? { ...current, parts: nextParts } : current;
    });
  }, [updateAssemblyScene]);

  const updateAssemblyPartTransform = useCallback((partId, nextTransform) => {
    const sourcePart = assemblyScene.parts.find((part) => part.id === partId);
    if (!sourcePart || sourcePart.locked) {
      if (sourcePart?.locked) setStatusMessage(`Unlock ${sourcePart.name} before changing its transform`);
      return;
    }
    updateAssemblyPart(partId, (part) => {
      const merged = applyAssemblySnap({
        ...cloneTransformState(part.transform),
        ...nextTransform,
        position: nextTransform.position ? [...nextTransform.position] : [...part.transform.position],
        rotation: nextTransform.rotation ? [...nextTransform.rotation] : [...part.transform.rotation],
        scale: nextTransform.scale ? [...nextTransform.scale] : [...part.transform.scale],
      }, assemblyScene.snap);
      return { ...part, transform: merged };
    });
  }, [assemblyScene.parts, assemblyScene.snap, updateAssemblyPart]);

  const selectAssemblyPart = useCallback((partId, options = {}) => {
    updateAssemblyScene((current) => {
      if (options?.range) return selectPartRange(current, partId);
      if (options?.toggle) return togglePartInSelection(current, partId);
      return selectSinglePart(current, partId);
    }, { recordHistory: false });
  }, [updateAssemblyScene]);

  const setPrimaryAssemblyPart = useCallback((partId) => {
    updateAssemblyScene((current) => setPrimarySelectedPart(current, partId), { recordHistory: false });
  }, [updateAssemblyScene]);

  const removeAssemblyPartFromSelection = useCallback((partId) => {
    updateAssemblyScene((current) => removePartFromSelection(current, partId), { recordHistory: false });
  }, [updateAssemblyScene]);

  const swapPrimaryAssemblyPart = useCallback(() => {
    updateAssemblyScene((current) => swapPrimaryWithSecondary(current), { recordHistory: false });
  }, [updateAssemblyScene]);

  const refreshSelectedCurrentRenderPart = useCallback(() => {
    const context = {
      geometry: stlGeometry,
      renderMeta: currentRenderMeta,
      document: { documentId: designDocumentIdRef.current, filePath: currentFilePath, sourceCode: previewCode },
      building,
    };
    const part = latestAssemblySceneRef.current.parts.find((entry) => entry.id === selectedAssemblyPart?.id);
    const reason = getAssemblyRefreshBlockReason(part, context);
    if (reason) {
      setStatusMessage(reason);
      return;
    }

    // Recheck inside the history update too, so a queued lock/removal cannot be bypassed.
    updateAssemblyPart(part.id, (currentPart) => refreshAssemblyPartFromRender(currentPart, context));
    setStatusMessage(`Refreshed ${part.name} from the current Design render; placement preserved`);
  }, [building, currentFilePath, currentRenderMeta, previewCode, selectedAssemblyPart, stlGeometry, updateAssemblyPart]);

  const duplicateSelectedAssemblyPart = useCallback((partId) => {
    const sourcePart = assemblyScene.parts.find((part) => part.id === partId);
    if (!sourcePart) return;
    const nextPart = duplicateAssemblyPart(sourcePart);
    updateAssemblyScene((current) => ({
      ...current,
      parts: [...current.parts, nextPart],
      selectedPartId: nextPart.id,
      selectedPartIds: [nextPart.id],
    }));
    queueAssemblyFitView();
    setStatusMessage(`Duplicated ${sourcePart.name}`);
  }, [assemblyScene.parts, queueAssemblyFitView, updateAssemblyScene]);

  const deleteAssemblyPart = useCallback((partId) => {
    const sourcePart = assemblyScene.parts.find((part) => part.id === partId);
    if (!sourcePart) return;
    if (sourcePart.locked) {
      setStatusMessage(`Unlock ${sourcePart.name} before deleting it`);
      return;
    }
    updateAssemblyScene((current) => {
      const nextParts = current.parts.filter((part) => part.id !== partId);
      const nextSelection = normalizeAssemblySelection({ ...current, parts: nextParts });
      return {
        ...current,
        parts: nextParts,
        selectedPartId: nextSelection.selectedPartId || nextParts[0]?.id || null,
        selectedPartIds: nextSelection.selectedPartIds.length > 0
          ? nextSelection.selectedPartIds
          : (nextParts[0]?.id ? [nextParts[0].id] : []),
      };
    });
    setAssemblyMeasurement((current) => clearMeasurementDraft(current));
    if (assemblyScene.parts.length === 1) setMode('design');
    setStatusMessage(`Removed ${sourcePart.name} from Assembly Mode`);
  }, [assemblyScene.parts, updateAssemblyScene]);

  const toggleAssemblyPartVisibility = useCallback((partId) => {
    updateAssemblyPart(partId, (part) => ({ ...part, visible: part.visible === false }));
  }, [updateAssemblyPart]);

  const toggleAssemblyPartLock = useCallback((partId) => {
    const existing = latestAssemblySceneRef.current.parts.find((part) => part.id === partId);
    const unlockingStale = Boolean(existing?.locked && existing.status === 'stale');
    updateAssemblyPart(partId, (part) => ({ ...part, locked: !part.locked }));
    if (unlockingStale && assemblyAutoRebuild) {
      setTimeout(() => rebuildAssemblyPartRef.current?.(partId, { quiet: true }), 0);
    }
  }, [assemblyAutoRebuild, updateAssemblyPart]);

  const dropSelectedAssemblyPartToFloor = useCallback(() => {
    if (!selectedAssemblyPart) return;
    if (selectedAssemblyPart.locked) {
      setStatusMessage(`Unlock ${selectedAssemblyPart.name} before moving it`);
      return;
    }
    updateAssemblyPart(selectedAssemblyPart.id, (part) => ({
      ...part,
      transform: createFloorAlignedTransform(part),
    }));
    setStatusMessage(`Dropped ${selectedAssemblyPart.name} to the floor`);
  }, [selectedAssemblyPart, updateAssemblyPart]);

  const centerSelectedAssemblyPart = useCallback(() => {
    if (!selectedAssemblyPart) return;
    if (selectedAssemblyPart.locked) {
      setStatusMessage(`Unlock ${selectedAssemblyPart.name} before moving it`);
      return;
    }
    updateAssemblyPart(selectedAssemblyPart.id, (part) => ({
      ...part,
      transform: createCenteredTransform(part),
    }));
    setStatusMessage(`Centered ${selectedAssemblyPart.name}`);
  }, [selectedAssemblyPart, updateAssemblyPart]);

  const handleAssemblyPositionInput = useCallback((axisIndex, value) => {
    if (!selectedAssemblyPart || selectedAssemblyPart.locked || Number.isNaN(value)) return;
    const nextPosition = [...selectedAssemblyPart.transform.position];
    nextPosition[axisIndex] = value;
    updateAssemblyPartTransform(selectedAssemblyPart.id, { position: nextPosition });
  }, [selectedAssemblyPart, updateAssemblyPartTransform]);

  const handleAssemblyRotationInput = useCallback((axisIndex, value) => {
    if (!selectedAssemblyPart || selectedAssemblyPart.locked || Number.isNaN(value)) return;
    const nextRotation = [...selectedAssemblyPart.transform.rotation];
    nextRotation[axisIndex] = value;
    updateAssemblyPartTransform(selectedAssemblyPart.id, { rotation: nextRotation });
  }, [selectedAssemblyPart, updateAssemblyPartTransform]);

  const handleAssemblyScaleInput = useCallback((axisIndex, value) => {
    if (!selectedAssemblyPart || selectedAssemblyPart.locked || !Number.isFinite(value) || value === 0) return;
    const nextScale = [...selectedAssemblyPart.transform.scale];
    nextScale[axisIndex] = value;
    updateAssemblyPartTransform(selectedAssemblyPart.id, { scale: nextScale });
  }, [selectedAssemblyPart, updateAssemblyPartTransform]);

  const handleImportAssemblyPart = useCallback(async (kind) => {
    try {
      const payload = await forgeAPI.importAssemblyPart({ kind });
      if (!payload) return;
      if (payload.error) {
        setResult({ objects: [], logs: [], errors: [payload.error], warnings: [], variables: {} });
        setActiveTab('errors');
        setStatusMessage(`Assembly import failed: ${payload.error}`);
        return;
      }

      const geometry = createAssemblyGeometryFromStlBytes(new Uint8Array(payload.stl));
      addAssemblyPart({
        name: payload.name.replace(/\.(stl|scad)$/i, ''),
        source: payload.source,
        build: payload.build || null,
        geometry,
      });
      setStatusMessage(`Imported ${payload.name} into Assembly Mode`);
    } catch (error) {
      setResult({ objects: [], logs: [], errors: [error.message], warnings: [], variables: {} });
      setActiveTab('errors');
      setStatusMessage(`Assembly import failed: ${error.message}`);
    }
  }, [addAssemblyPart, forgeAPI]);

  const handleSaveAssemblyScene = useCallback(async () => {
    const hasParts = assemblyScene.parts.length > 0 || (assemblyScene.unbuiltParts?.length || 0) > 0;
    if (!hasParts) {
      setStatusMessage('Add at least one part before saving an Assembly scene');
      return false;
    }

    try {
      const baseName = assemblyScenePath?.split(/[\\/]/).pop()?.replace(/(\.forge3dscene\.json|\.forge3d|\.json)$/i, '')
        || currentFileName.replace(/\.scad$/i, '') || 'assembly';
      const saved = await forgeAPI.saveAssemblyProject({
        ...buildAssemblyProject(assemblyScene, assemblyMeasurement),
        filePath: assemblyScenePath,
        suggestedName: `${baseName}.forge3d`,
      });
      if (!saved) return false;
      if (saved.error) {
        setStatusMessage(`Assembly save failed: ${saved.error}`);
        return false;
      }
      const nextScenePath = saved.filePath || null;
      const nextSignature = computeAssemblyDirtySignature(assemblyScene, assemblyMeasurement);
      if (typeof latestAssemblyScenePathRef === 'object' && latestAssemblyScenePathRef) {
        latestAssemblyScenePathRef.current = nextScenePath;
      }
      if (typeof latestSavedAssemblySignatureRef === 'object' && latestSavedAssemblySignatureRef) {
        latestSavedAssemblySignatureRef.current = nextSignature;
      }
      setAssemblyScenePath(nextScenePath);
      if (typeof setSavedAssemblySignature === 'function') {
        setSavedAssemblySignature(nextSignature);
      }
      if (typeof setPendingAssemblyExternalSnapshot === 'function') setPendingAssemblyExternalSnapshot(null);
      if (typeof setShowAssemblyExternalDiff === 'function') setShowAssemblyExternalDiff(false);
      const savedMessage = saved.nonPortable?.length
        ? `Saved ${saved.name}; ${saved.nonPortable.length} source path${saved.nonPortable.length === 1 ? ' is' : 's are'} on another drive, so the project won't move cleanly`
        : `Saved ${saved.name}`;
      setStatusMessage(savedMessage);
      setResult((current) => ({ ...current, logs: [...(current.logs || []), savedMessage] }));
      return true;
    } catch (error) {
      setStatusMessage(`Assembly save failed: ${error.message}`);
      return false;
    }
  }, [assemblyMeasurement, assemblyScene, assemblyScenePath, currentFileName, forgeAPI]);

  const handleOpenAssemblyScene = useCallback(async () => {
    try {
      if (isAssemblyDirty && forgeAPI.confirmAssemblyDiscard) {
        const projectName = assemblyScenePath?.split(/[\\/]/).pop() || 'current assembly';
        const decision = await forgeAPI.confirmAssemblyDiscard({ projectName });
        if (decision === 'cancel') return;
        if (decision === 'save') {
          const savedOk = await handleSaveAssemblyScene();
          if (!savedOk) return;
        }
      }
      const payload = await forgeAPI.openAssemblyScene();
      if (!payload) return;
      if (payload.error) {
        setStatusMessage(`Assembly open failed: ${payload.error}`);
        return;
      }
      const notes = [];
      let nextScene;
      let nextMeasurement = DEFAULT_ASSEMBLY_MEASUREMENT;
      if (payload.type === 'project') {
        const opened = openAssemblyProject({
          doc: payload.doc,
          meshes: payload.meshes,
          partStatuses: payload.partStatuses || {},
        });
        nextScene = opened.scene;
        const rawMeasurement = opened.measurement || DEFAULT_ASSEMBLY_MEASUREMENT;
        nextMeasurement = typeof seedMeasurementPartSnapshots === 'function'
          ? { ...rawMeasurement, history: seedMeasurementPartSnapshots(rawMeasurement.history, nextScene.parts) }
          : rawMeasurement;
        if (opened.unavailable.length) notes.push(`${opened.unavailable.length} part${opened.unavailable.length === 1 ? ' has' : 's have'} no cached mesh yet and ${opened.unavailable.length === 1 ? 'stays' : 'stay'} in the file: ${opened.unavailable.join(', ')}`);
        if (payload.missingSources?.length) notes.push(`missing source: ${payload.missingSources.join(', ')}`);
      } else {
        nextScene = deserializeAssemblyScene(JSON.parse(payload.content));
        notes.push('version 1 scene; Save writes a .forge3d project beside it');
      }
      if (assemblyProjectSessionRef?.current !== undefined) assemblyProjectSessionRef.current += 1;
      partBuildTokensRef?.current?.clear?.();
      if (typeof setRebuildingPartIds === 'function') setRebuildingPartIds({});
      if (typeof setLastBooleanFailure === 'function') setLastBooleanFailure(null);
      if (typeof setPendingAssemblyExternalSnapshot === 'function') setPendingAssemblyExternalSnapshot(null);
      if (typeof setShowAssemblyExternalDiff === 'function') setShowAssemblyExternalDiff(false);
      const nextScenePath = payload.filePath || null;
      const nextSignature = computeAssemblyDirtySignature(nextScene, nextMeasurement);
      if (typeof latestAssemblySceneRef === 'object' && latestAssemblySceneRef) {
        latestAssemblySceneRef.current = nextScene;
      }
      if (typeof latestAssemblyMeasurementRef === 'object' && latestAssemblyMeasurementRef) {
        latestAssemblyMeasurementRef.current = nextMeasurement;
      }
      if (typeof latestAssemblyScenePathRef === 'object' && latestAssemblyScenePathRef) {
        latestAssemblyScenePathRef.current = nextScenePath;
      }
      if (typeof latestSavedAssemblySignatureRef === 'object' && latestSavedAssemblySignatureRef) {
        latestSavedAssemblySignatureRef.current = nextSignature;
      }
      replaceAssemblySceneWithoutHistory(nextScene);
      setAssemblyMeasurement(nextMeasurement);
      setAssemblyScenePath(nextScenePath);
      if (typeof setSavedAssemblySignature === 'function') {
        setSavedAssemblySignature(nextSignature);
      }
      setMode('assembly');
      setSidebarTab('assembly');
      setSidebarOpen(true);
      queueAssemblyFitView();
      const openedMessage = `Opened ${payload.name || 'assembly'}${notes.length ? ` (${notes.join('; ')})` : ''}`;
      setStatusMessage(openedMessage);
      // The status line is hidden once the Console has output, so log it there too.
      if (notes.length) setResult((current) => ({ ...current, logs: [...(current.logs || []), openedMessage] }));
      if (payload.type === 'project' && assemblyAutoRebuild && rebuildStaleAssemblyPartsRef?.current) {
        rebuildStaleAssemblyPartsRef.current(nextScene);
      }
    } catch (error) {
      setStatusMessage(`Assembly open failed: ${error.message}`);
    }
  }, [assemblyAutoRebuild, assemblyScenePath, forgeAPI, handleSaveAssemblyScene, isAssemblyDirty, queueAssemblyFitView, replaceAssemblySceneWithoutHistory]);

  const cancelActiveBoolean = useCallback(() => {
    const activeRequestId = activeBooleanRequestIdRef.current;
    activeBooleanRequestIdRef.current = null;
    if (activeRequestId && typeof forgeAPI.cancelAssemblyBoolean === 'function') {
      forgeAPI.cancelAssemblyBoolean(activeRequestId).catch(() => {});
    }
  }, [forgeAPI]);

  const runAssemblyBooleanOperation = useCallback(async (operation, operands, { name, extraMetadata } = {}) => {
    if (typeof forgeAPI.runAssemblyBoolean !== 'function') {
      throw new Error('Native assembly boolean adapter is unavailable in this environment.');
    }
    const intent = createAssemblyBooleanIntent({ operation, operands });
    cancelActiveBoolean();
    const requestId = `assembly-boolean-${++booleanRequestIdRef.current}`;
    activeBooleanRequestIdRef.current = requestId;
    setAssemblyBooleanState({ running: true, operation });
    if (typeof setLastBooleanFailure === 'function') setLastBooleanFailure(null);

    try {
      const response = await forgeAPI.runAssemblyBoolean({ requestId, ...intent });
      if (activeBooleanRequestIdRef.current !== requestId) {
        const staleError = new Error(`Boolean ${operation} was cancelled.`);
        staleError.cancelled = true;
        throw staleError;
      }
      if (!response?.ok) {
        const booleanError = createBooleanError(response, operation, { operands });
        if (typeof setLastBooleanFailure === 'function' && !booleanError.cancelled) {
          setLastBooleanFailure(booleanError.failureRecord || null);
        }
        throw booleanError;
      }
      const derivedPart = createDerivedBooleanPart({ intent, result: response, name, extraMetadata });
      return {
        derivedPart,
        warnings: Array.isArray(response.warnings) ? response.warnings : [],
      };
    } finally {
      if (activeBooleanRequestIdRef.current === requestId) {
        activeBooleanRequestIdRef.current = null;
        setAssemblyBooleanState({ running: false, operation: null });
      }
    }
  }, [cancelActiveBoolean, forgeAPI]);

  const handleRunBooleanOperation = useCallback(async (operation) => {
    const primaryPart = selectedAssemblyPart;
    const operandPart = assemblyScene.parts.find((part) => part.id === booleanOperandId);
    if (!primaryPart || !operandPart) {
      setStatusMessage('Select a part and a boolean operand first');
      return;
    }
    if (booleanBusy) {
      setStatusMessage('A boolean operation is already running');
      return;
    }

    try {
      setStatusMessage(`Running ${operation} for ${primaryPart.name} and ${operandPart.name}...`);
      const { derivedPart, warnings } = await runAssemblyBooleanOperation(operation, [primaryPart, operandPart]);
      const currentParts = latestAssemblySceneRef.current.parts;
      if (
        currentParts.find((part) => part.id === primaryPart.id) !== primaryPart
        || currentParts.find((part) => part.id === operandPart.id) !== operandPart
      ) {
        throw new Error('An operand changed during the boolean operation. Run it again.');
      }

      updateAssemblyScene((current) => {
        if (
          current.parts.find((part) => part.id === primaryPart.id) !== primaryPart
          || current.parts.find((part) => part.id === operandPart.id) !== operandPart
        ) {
          return current;
        }
        return applyAssemblyBooleanResult(current, {
          derivedPart,
          operandIds: [primaryPart.id, operandPart.id],
        });
      });
      if (warnings.length > 0) {
        setResult((current) => ({ ...current, warnings: [...(current.warnings || []), ...warnings] }));
      }
      setStatusMessage(`${operation} created ${derivedPart.name}`);
      queueAssemblyFitView();
    } catch (error) {
      setResult((current) => ({
        ...current,
        errors: [error.message],
        warnings: error.warnings?.length ? error.warnings : (current.warnings || []),
      }));
      setActiveTab('errors');
      setStatusMessage(`Boolean ${operation} failed: ${error.message}`);
    }
  }, [assemblyScene.parts, booleanBusy, booleanOperandId, queueAssemblyFitView, runAssemblyBooleanOperation, selectedAssemblyPart, updateAssemblyScene]);

  const rebuildAssemblyPart = useCallback(async (partId, { sceneOverride = null, quiet = false } = {}) => {
    const activeScene = sceneOverride || latestAssemblySceneRef.current;
    const builtPart = activeScene.parts.find((entry) => entry.id === partId);
    const unbuiltEntry = !builtPart ? (activeScene.unbuiltParts || []).find((entry) => entry.id === partId) : null;
    if (!builtPart && !unbuiltEntry) return { skipped: true, reason: 'missing-part' };

    if (builtPart) {
      const reason = getAssemblyPartRebuildBlockReason(builtPart);
      if (reason) {
        if (!quiet) setStatusMessage(reason);
        return { skipped: true, reason };
      }
    } else if (unbuiltEntry.locked || unbuiltEntry.source?.frozen) {
      if (!quiet) setStatusMessage(unbuiltEntry.locked ? `Unlock ${unbuiltEntry.name || unbuiltEntry.id} before building it` : `${unbuiltEntry.name || unbuiltEntry.id} is frozen`);
      return { skipped: true, reason: 'locked-or-frozen' };
    }

    const sessionId = assemblyProjectSessionRef.current;
    const token = (partBuildTokensRef.current.get(partId) || 0) + 1;
    partBuildTokensRef.current.set(partId, token);
    setRebuildingPartIds((current) => ({ ...current, [partId]: true }));

    const projectPart = builtPart
      ? { id: builtPart.id, name: builtPart.name, source: partSourceToProject(builtPart) }
      : { id: unbuiltEntry.id, name: unbuiltEntry.name || unbuiltEntry.id, source: unbuiltEntry.source };

    try {
      const response = await forgeAPI.buildAssemblyPart({
        part: projectPart,
        projectPath: latestAssemblyScenePathRef.current,
      });

      if (assemblyProjectSessionRef.current !== sessionId || partBuildTokensRef.current.get(partId) !== token) {
        return { skipped: true, reason: 'stale-build' };
      }

      if (!response?.ok) {
        const nextStatus = response?.status === 'missing' ? 'missing' : 'failed';
        const errorDetail = response?.error || `Failed to rebuild ${projectPart.name}`;
        updateAssemblyScene((current) => ({
          ...current,
          parts: current.parts.map((entry) => (
            entry.id === partId ? { ...entry, status: nextStatus, statusDetail: errorDetail } : entry
          )),
          unbuiltParts: (current.unbuiltParts || []).map((entry) => (
            entry.id === partId ? { ...entry, status: nextStatus, statusDetail: errorDetail } : entry
          )),
        }), { recordHistory: false });
        const errorPrefix = `${projectPart.name}: `;
        setResult((current) => ({
          ...current,
          errors: [
            ...(current.errors || []).filter((entry) => typeof entry !== 'string' || !entry.startsWith(errorPrefix)),
            `${errorPrefix}${errorDetail}`,
          ],
        }));
        if (!quiet) {
          setActiveTab('errors');
          setStatusMessage(`Rebuild failed for ${projectPart.name}: ${errorDetail}`);
        }
        return { ok: false, status: nextStatus, error: errorDetail };
      }

      const currentSnapshot = latestAssemblySceneRef.current;
      const existingBeforeUpdate = currentSnapshot.parts.find((entry) => entry.id === partId);
      const pendingBeforeUpdate = !existingBeforeUpdate
        ? (currentSnapshot.unbuiltParts || []).find((entry) => entry.id === partId)
        : null;
      const applied = Boolean(
        (existingBeforeUpdate && !existingBeforeUpdate.locked)
        || (pendingBeforeUpdate && !pendingBeforeUpdate.locked),
      );
      updateAssemblyScene((current) => {
        const existing = current.parts.find((entry) => entry.id === partId);
        if (existing) {
          if (existing.locked) return current;
          const updatedParts = current.parts.map((entry) => {
            if (entry.id === partId) return applyAssemblyPartBuildResult(entry, response);
            if (entry.source?.kind === 'derived' && entry.metadata?.derivedFrom?.includes(partId)) {
              return { ...entry, status: 'stale', statusDetail: `Operand "${existing.name}" updated` };
            }
            return entry;
          });
          return { ...current, parts: updatedParts };
        }
        const pending = (current.unbuiltParts || []).find((entry) => entry.id === partId);
        if (!pending || pending.locked) return current;
        const { source, metadata } = projectSourceToPart(pending.source);
        const bytes = response.stl instanceof Uint8Array ? response.stl : new Uint8Array(response.stl);
        const promoted = createAssemblyPart({
          id: pending.id,
          name: pending.name || pending.id,
          source,
          metadata,
          build: response.build || null,
          status: 'current',
          statusDetail: null,
          geometry: createAssemblyGeometryFromStlBytes(bytes),
          transform: scadTransformToViewport(pending.transform),
          visible: pending.visible !== false,
          locked: pending.locked === true,
        });
        return {
          ...current,
          parts: [...current.parts, promoted],
          unbuiltParts: (current.unbuiltParts || []).filter((entry) => entry.id !== partId),
          selectedPartId: current.selectedPartId || promoted.id,
        };
      }, { recordHistory: false });

      if (applied) {
        const errorPrefix = `${projectPart.name}: `;
        setResult((current) => {
          const prevErrors = current.errors || [];
          const nextErrors = prevErrors.filter((entry) => typeof entry !== 'string' || !entry.startsWith(errorPrefix));
          return nextErrors.length === prevErrors.length ? current : { ...current, errors: nextErrors };
        });
        if (!quiet) {
          setStatusMessage(`Rebuilt ${projectPart.name}; placement preserved`);
        }
      }
      return { ok: applied };
    } catch (error) {
      if (assemblyProjectSessionRef.current !== sessionId || partBuildTokensRef.current.get(partId) !== token) {
        return { skipped: true, reason: 'stale-build' };
      }
      const message = error.message || String(error);
      updateAssemblyScene((current) => ({
        ...current,
        parts: current.parts.map((entry) => (
          entry.id === partId ? { ...entry, status: 'failed', statusDetail: message } : entry
        )),
      }), { recordHistory: false });
      setResult((current) => ({ ...current, errors: [...(current.errors || []), `${projectPart.name}: ${message}`] }));
      if (!quiet) setStatusMessage(`Rebuild failed for ${projectPart.name}: ${message}`);
      return { ok: false, error: message };
    } finally {
      if (partBuildTokensRef.current.get(partId) === token) {
        setRebuildingPartIds((current) => {
          if (!current[partId]) return current;
          const next = { ...current };
          delete next[partId];
          return next;
        });
      }
    }
  }, [forgeAPI, updateAssemblyScene]);

  const rebuildStaleAssemblyParts = useCallback(async (sceneOverride = null) => {
    const activeScene = sceneOverride || latestAssemblySceneRef.current;
    const targets = [
      ...activeScene.parts.filter((part) => !part.locked && part.status === 'stale' && !getAssemblyPartRebuildBlockReason(part)),
      ...(activeScene.unbuiltParts || []).filter((entry) => !entry.locked && entry.status === 'stale' && !entry.source?.frozen && ['scad', 'stl', 'inline-scad'].includes(entry.source?.kind)),
    ];
    for (const target of targets) {
      await rebuildAssemblyPart(target.id, { sceneOverride: target === targets[0] ? activeScene : null, quiet: true });
    }
  }, [rebuildAssemblyPart]);

  const rebuildStaleAssemblyPartsRef = useRef(rebuildStaleAssemblyParts);
  rebuildStaleAssemblyPartsRef.current = rebuildStaleAssemblyParts;
  const rebuildAssemblyPartRef = useRef(rebuildAssemblyPart);
  rebuildAssemblyPartRef.current = rebuildAssemblyPart;

  const locateAssemblyPartSource = useCallback(async (partId) => {
    const activeScene = latestAssemblySceneRef.current;
    const builtPart = activeScene.parts.find((entry) => entry.id === partId);
    const unbuiltEntry = !builtPart ? (activeScene.unbuiltParts || []).find((entry) => entry.id === partId) : null;
    const target = builtPart || unbuiltEntry;
    if (!target) return;
    if (target.locked) {
      setStatusMessage(`Unlock ${target.name || target.id} before relinking its source`);
      return;
    }
    const kind = builtPart ? builtPart.source?.kind : unbuiltEntry.source?.kind;
    const currentPath = builtPart ? builtPart.source?.filePath : unbuiltEntry.source?.path;
    const chosen = await forgeAPI.locateAssemblyPartSource?.({
      kind,
      currentPath,
      projectPath: latestAssemblyScenePathRef.current,
    });
    if (!chosen?.filePath) return;

    const relinkScene = (current) => ({
      ...current,
      parts: current.parts.map((entry) => (
        entry.id === partId
          ? {
            ...entry,
            source: { ...entry.source, filePath: chosen.filePath },
            status: 'stale',
            statusDetail: `Relinked to ${chosen.name}`,
          }
          : entry
      )),
      unbuiltParts: (current.unbuiltParts || []).map((entry) => (
        entry.id === partId
          ? {
            ...entry,
            source: { ...entry.source, path: chosen.filePath },
            status: 'stale',
            statusDetail: `Relinked to ${chosen.name}`,
          }
          : entry
      )),
    });
    const relinkedScene = relinkScene(activeScene);
    latestAssemblySceneRef.current = relinkedScene;
    updateAssemblyScene(relinkScene);
    setStatusMessage(`Relinked ${target.name || target.id} to ${chosen.name}`);
    await rebuildAssemblyPart(partId, { sceneOverride: relinkedScene });
  }, [forgeAPI, rebuildAssemblyPart, updateAssemblyScene]);

  const handleUpdateAssemblyPartParams = useCallback((partId, nextParams) => {
    const part = latestAssemblySceneRef.current.parts.find((entry) => entry.id === partId);
    if (!part || part.locked) return;
    const normalized = normalizeSourceParams(nextParams);
    updateAssemblyPart(partId, (current) => {
      const nextSource = { ...current.source };
      if (normalized) nextSource.params = normalized;
      else delete nextSource.params;
      return { ...current, source: nextSource, status: 'stale', statusDetail: 'Parameters changed' };
    });
    if (assemblyAutoRebuild) {
      setTimeout(() => rebuildAssemblyPart(partId, { quiet: true }), 0);
    }
  }, [assemblyAutoRebuild, rebuildAssemblyPart, updateAssemblyPart]);

  const handleUpdateAssemblyPartProfile = useCallback((partId, nextProfile) => {
    const part = latestAssemblySceneRef.current.parts.find((entry) => entry.id === partId);
    if (!part || part.locked) return;
    const normalized = normalizeSourceProfile(nextProfile);
    updateAssemblyPart(partId, (current) => {
      const nextSource = { ...current.source };
      if (normalized) nextSource.profile = normalized;
      else delete nextSource.profile;
      return { ...current, source: nextSource, status: 'stale', statusDetail: 'Render profile changed' };
    });
    if (assemblyAutoRebuild) {
      setTimeout(() => rebuildAssemblyPart(partId, { quiet: true }), 0);
    }
  }, [assemblyAutoRebuild, rebuildAssemblyPart, updateAssemblyPart]);

  const applyExternalAssemblyProject = useCallback((openedPayload, { reason = 'live-reload' } = {}) => {
    const opened = openAssemblyProject({
      doc: openedPayload.doc,
      meshes: openedPayload.meshes,
      partStatuses: openedPayload.partStatuses || {},
    });
    const nextScene = opened.scene;
    const rawMeasurement = opened.measurement || DEFAULT_ASSEMBLY_MEASUREMENT;
    const nextMeasurement = typeof seedMeasurementPartSnapshots === 'function'
      ? { ...rawMeasurement, history: seedMeasurementPartSnapshots(rawMeasurement.history, nextScene.parts) }
      : rawMeasurement;
    assemblyProjectSessionRef.current += 1;
    partBuildTokensRef.current.clear();
    setRebuildingPartIds({});
    setPendingAssemblyExternalSnapshot(null);
    setShowAssemblyExternalDiff(false);
    const nextSignature = computeAssemblyDirtySignature(nextScene, nextMeasurement);
    latestAssemblySceneRef.current = nextScene;
    latestAssemblyMeasurementRef.current = nextMeasurement;
    latestSavedAssemblySignatureRef.current = nextSignature;
    replaceAssemblySceneWithoutHistory(nextScene);
    setAssemblyMeasurement(nextMeasurement);
    setSavedAssemblySignature(nextSignature);
    setStatusMessage(
      reason === 'conflict-reload'
        ? `Reloaded ${openedPayload.name || 'assembly'} from disk`
        : `Reloaded ${openedPayload.name || 'assembly'} after external edit`,
    );
    if (assemblyAutoRebuild) {
      rebuildStaleAssemblyPartsRef.current(nextScene);
    }
  }, [assemblyAutoRebuild, replaceAssemblySceneWithoutHistory]);

  const loadAssemblyProjectSnapshot = useCallback(async (filePath) => {
    if (!filePath || !forgeAPI.readAssemblyProject) return { skipped: true, reason: 'unavailable' };
    const response = await forgeAPI.readAssemblyProject(filePath);
    if (!response) return { skipped: true, reason: 'empty' };
    if (response.error) {
      setResult((current) => ({ ...current, errors: [...(current.errors || []), response.error] }));
      setActiveTab('errors');
      setStatusMessage(`Project file invalid: ${response.error}`);
      return { error: response.error };
    }

    const currentScene = latestAssemblySceneRef.current;
    const currentMeasurement = latestAssemblyMeasurementRef.current;
    const localSig = computeAssemblyDirtySignature(currentScene, currentMeasurement);
    const dirty = localSig !== latestSavedAssemblySignatureRef.current;
    const externalSig = computeProjectDocDirtySignature(response.doc);

    if (externalSig === localSig) {
      setPendingAssemblyExternalSnapshot(null);
      setShowAssemblyExternalDiff(false);
      return { reused: true, reason: 'unchanged' };
    }

    if (dirty) {
      const { doc: localDoc } = buildAssemblyProject(currentScene, currentMeasurement);
      const diffSummary = summarizeAssemblyProjectDiff(localDoc, response.doc);
      setPendingAssemblyExternalSnapshot({
        filePath,
        name: response.name || filePath.split(/[\\/]/).pop(),
        opened: response,
        diffSummary,
        localJson: JSON.stringify(localDoc, null, 2),
        externalJson: response.rawText || JSON.stringify(response.doc, null, 2),
      });
      setStatusMessage(`Project changed on disk: ${diffSummary}`);
      return { skipped: true, reason: 'dirty', diffSummary };
    }

    applyExternalAssemblyProject(response, { reason: 'live-reload' });
    return { applied: true };
  }, [applyExternalAssemblyProject, forgeAPI]);

  const loadAssemblyProjectSnapshotRef = useRef(loadAssemblyProjectSnapshot);
  loadAssemblyProjectSnapshotRef.current = loadAssemblyProjectSnapshot;

  const refreshAssemblyPartStatuses = useCallback(async () => {
    if (!forgeAPI.checkAssemblyPartStatuses) return;
    const activeScene = latestAssemblySceneRef.current;
    if (activeScene.parts.length === 0 && (activeScene.unbuiltParts?.length || 0) === 0) return;
    const { doc } = buildAssemblyProject(activeScene, latestAssemblyMeasurementRef.current);
    const presentPartIds = activeScene.parts.map((part) => part.id);
    const response = await forgeAPI.checkAssemblyPartStatuses({
      parts: doc.parts,
      projectPath: latestAssemblyScenePathRef.current,
      presentPartIds,
    });
    const nextStatuses = response?.partStatuses || {};
    const shouldUpdateStatus = (entry, evaluated) => {
      if (!evaluated) return false;
      if (entry.status === evaluated.status && entry.statusDetail === evaluated.reason) return false;
      // Keep failed state unless the file disappeared, became current again, or changed again on disk.
      if (entry.status === 'failed' && evaluated.status === 'stale' && entry.statusDetail) {
        if (!evaluated.changedPaths?.length) return false;
      }
      return true;
    };
    const latestBeforeUpdate = latestAssemblySceneRef.current;
    const newlyStale = [
      ...latestBeforeUpdate.parts,
      ...(latestBeforeUpdate.unbuiltParts || []),
    ]
      .filter((entry) => {
        const evaluated = nextStatuses[entry.id];
        return shouldUpdateStatus(entry, evaluated) && evaluated.status === 'stale' && !entry.locked;
      })
      .map((entry) => entry.id);

    updateAssemblyScene((current) => {
      let changed = false;
      const updateEntry = (entry) => {
        const evaluated = nextStatuses[entry.id];
        if (!shouldUpdateStatus(entry, evaluated)) return entry;
        changed = true;
        return { ...entry, status: evaluated.status, statusDetail: evaluated.reason };
      };
      const parts = current.parts.map(updateEntry);
      const unbuiltParts = (current.unbuiltParts || []).map(updateEntry);
      return changed ? { ...current, parts, unbuiltParts } : current;
    }, { recordHistory: false });

    if (assemblyAutoRebuild && newlyStale.length > 0) {
      for (const partId of newlyStale) {
        await rebuildAssemblyPart(partId, { quiet: true });
      }
    }
  }, [assemblyAutoRebuild, forgeAPI, rebuildAssemblyPart, updateAssemblyScene]);

  const refreshAssemblyPartStatusesRef = useRef(refreshAssemblyPartStatuses);
  refreshAssemblyPartStatusesRef.current = refreshAssemblyPartStatuses;

  const handleSurfacePick = useCallback((pick) => {
    const target = assemblyScene.parts.find((part) => part.id === pick.partId);
    if (!target || target.locked) {
      setHoleError('Unlock the part before placing a hole.');
      return;
    }
    setHolePick(pick);
    setHoleError('');
  }, [assemblyScene.parts]);

  const handleApplyHole = useCallback(async () => {
    if (!holePreview || !holeTarget || holeTarget.locked || booleanBusy) return;
    const target = holeTarget;
    const cutter = createAssemblyPart({
      name: `Hole Ø${holeDiameter} mm`, source: { kind: 'hole', filePath: null },
      geometry: holePreview.geometry, visible: false,
      metadata: { hole: { ...holePick, diameter: holeDiameter }, scad: holePreview.scad },
    });
    try {
      setHoleError('');
      const { derivedPart: derived, warnings } = await runAssemblyBooleanOperation('subtract', [target, cutter], {
        name: `${target.name} · Ø${holeDiameter} hole`,
        extraMetadata: { hole: cutter.metadata.hole, scad: holePreview.scad },
      });
      if (latestAssemblySceneRef.current.parts.find((part) => part.id === target.id) !== target) {
        throw new Error('The target changed during the cut. Pick the surface again.');
      }
      updateAssemblyScene((current) => {
        // Never publish a stale result over a part changed during the native run.
        if (current.parts.find((part) => part.id === target.id) !== target) return current;
        return applyAssemblyBooleanResult(current, {
          derivedPart: derived,
          operandIds: [target.id],
          extraParts: [cutter],
        });
      });
      if (warnings.length > 0) {
        setResult((current) => ({ ...current, warnings: [...(current.warnings || []), ...warnings] }));
      }
      setHoleTool(false);
      setHolePick(null);
      setStatusMessage('Hole created. Original part and cutter retained in the scene.');
    } catch (error) {
      const message = error.message || 'Hole could not be cut.';
      setHoleError(message);
      setStatusMessage(message);
    }
  }, [holePreview, holeTarget, holeDiameter, holePick, booleanBusy, runAssemblyBooleanOperation, updateAssemblyScene]);



  useEffect(() => () => {
    cancelActiveBoolean();
  }, [cancelActiveBoolean]);

  const handleSplitSurfacePick = useCallback((pick) => {
    const target = assemblyScene.parts.find((part) => part.id === pick.partId);
    if (!target || target.locked) {
      setModifyError('Unlock the part before splitting it.');
      return;
    }
    updateAssemblyScene((current) => selectSinglePart(current, target.id), { recordHistory: false });
    setSplitState((current) => ({ ...current, mode: 'face', offset: 0, facePick: pick }));
    setModifyError('');
  }, [assemblyScene.parts, updateAssemblyScene]);

  const handleCancelModifyTool = useCallback(() => {
    if (booleanBusy) cancelActiveBoolean();
    setHoleTool(false);
    setHolePick(null);
    setHoleError('');
    setActiveModifyTool(null);
    setModifyError('');
  }, [booleanBusy, cancelActiveBoolean]);

  const handleApplyMultiBoolean = useCallback(async (operation) => {
    const operands = selectedAssemblyParts;
    if (operands.length < 2) {
      setModifyError(`Select at least 2 parts to ${operation === 'union' ? 'merge' : operation}.`);
      return;
    }
    if (booleanBusy) {
      setStatusMessage('A modify operation is already running');
      return;
    }

    const label = operation === 'union' ? 'Merge' : operation[0].toUpperCase() + operation.slice(1);
    try {
      setModifyError('');
      setStatusMessage(`Running ${label.toLowerCase()} on ${operands.length} parts...`);
      const { derivedPart, warnings } = await runAssemblyBooleanOperation(operation, operands);
      const currentParts = latestAssemblySceneRef.current.parts;
      if (operands.some((operand) => currentParts.find((part) => part.id === operand.id) !== operand)) {
        throw new Error('A selected part changed during the operation. Run it again.');
      }

      updateAssemblyScene((current) => {
        if (operands.some((operand) => current.parts.find((part) => part.id === operand.id) !== operand)) {
          return current;
        }
        return applyAssemblyBooleanResult(current, {
          derivedPart,
          operandIds: operands.map((operand) => operand.id),
        });
      });
      if (warnings.length > 0) {
        setResult((current) => ({ ...current, warnings: [...(current.warnings || []), ...warnings] }));
      }
      setActiveModifyTool(null);
      setStatusMessage(`${label} created ${derivedPart.name}`);
      queueAssemblyFitView();
    } catch (error) {
      const message = error.message || `${label} failed.`;
      setModifyError(message);
      setResult((current) => ({
        ...current,
        errors: [message],
        warnings: error.warnings?.length ? error.warnings : (current.warnings || []),
      }));
      setActiveTab('errors');
      setStatusMessage(`${label} failed: ${message}`);
    }
  }, [booleanBusy, queueAssemblyFitView, runAssemblyBooleanOperation, selectedAssemblyParts, updateAssemblyScene]);

  const handleApplySplit = useCallback(async () => {
    if (!splitTarget || splitTarget.locked || booleanBusy) {
      if (splitTarget?.locked) setModifyError(`Unlock ${splitTarget.name} before splitting it.`);
      return;
    }
    if (!splitPreview || !splitPreview.canApply || !splitPreview.geometry) {
      const message = splitPreview?.statusMessage || 'Adjust the cutting plane so it intersects the part.';
      setModifyError(message);
      setStatusMessage(message);
      return;
    }

    const target = splitTarget;
    const keep = splitState.keep || 'both';
    const splitMeta = {
      mode: splitPreview.mode,
      normal: splitPreview.normal,
      origin: splitPreview.origin,
      offset: splitPreview.offset,
      keep,
    };
    const cutter = createAssemblyPart({
      name: `${target.name} · Split Plane`,
      source: { kind: 'split', filePath: null },
      geometry: splitPreview.geometry,
      visible: false,
      metadata: { split: splitMeta, scad: splitPreview.scad },
    });

    try {
      setModifyError('');
      setStatusMessage(`Splitting ${target.name}...`);
      const derivedParts = [];
      const allWarnings = [];

      if (keep === 'both' || keep === 'positive') {
        const pos = await runAssemblyBooleanOperation('intersect', [target, cutter], {
          name: buildSplitHalfName(target.name, 'positive'),
          extraMetadata: { split: { ...splitMeta, side: 'positive' }, scad: splitPreview.scad },
        });
        derivedParts.push(pos.derivedPart);
        allWarnings.push(...pos.warnings);
      }

      if (keep === 'both' || keep === 'negative') {
        const neg = await runAssemblyBooleanOperation('subtract', [target, cutter], {
          name: buildSplitHalfName(target.name, 'negative'),
          extraMetadata: { split: { ...splitMeta, side: 'negative' }, scad: splitPreview.scad },
        });
        derivedParts.push(neg.derivedPart);
        allWarnings.push(...neg.warnings);
      }

      if (latestAssemblySceneRef.current.parts.find((part) => part.id === target.id) !== target) {
        throw new Error('The target part changed during split. Apply again.');
      }

      updateAssemblyScene((current) => {
        if (current.parts.find((part) => part.id === target.id) !== target) return current;
        return applyAssemblySplitResult(current, {
          targetId: target.id,
          cutterPart: cutter,
          derivedParts,
        });
      });

      if (allWarnings.length > 0) {
        setResult((current) => ({ ...current, warnings: [...(current.warnings || []), ...allWarnings] }));
      }
      setActiveModifyTool(null);
      setStatusMessage(
        derivedParts.length === 2
          ? `Split ${target.name} into 2 halves. Original part and cutter retained.`
          : `Split ${target.name} (${keep === 'positive' ? '+' : '−'} side kept). Original part and cutter retained.`,
      );
    } catch (error) {
      const message = error.message || 'Split failed.';
      setModifyError(message);
      setResult((current) => ({
        ...current,
        errors: [message],
        warnings: error.warnings?.length ? error.warnings : (current.warnings || []),
      }));
      setActiveTab('errors');
      setStatusMessage(`Split failed: ${message}`);
    }
  }, [booleanBusy, runAssemblyBooleanOperation, splitPreview, splitState.keep, splitTarget, updateAssemblyScene]);

  const loadFileSnapshot = useCallback(async (filePath, { quiet = false, reason = 'reload' } = {}) => {
    if (!filePath || !forgeAPI.readFileSnapshot) return null;

    const snapshot = await forgeAPI.readFileSnapshot(filePath);
    if (!snapshot?.exists || snapshot.error) {
      if (!quiet) {
        setStatusMessage(`Disk reload failed: ${snapshot?.error || 'file is unavailable'}`);
      }
      return snapshot;
    }

    const hasUnsavedLocalChanges = code !== savedCode;
    if (hasUnsavedLocalChanges) {
      // The disk still holds what was last loaded or saved, so the only
      // difference is the user's own unsaved edit. That is not a conflict.
      if (snapshot.content === savedCode) {
        setPendingExternalSnapshot(null);
        return { reused: true, reason: 'disk-unchanged', snapshot };
      }
      setPendingExternalSnapshot(snapshot);
      setComparisonCode(snapshot.content);
      setShowDiffEditor(true);
      if (!quiet) {
        setStatusMessage(`Disk changed for ${snapshot.name || currentFileName}; review local vs disk before choosing`);
      }
      return { skipped: true, reason: 'dirty', snapshot };
    }

    if (snapshot.content === code && snapshot.content === savedCode) {
      return { reused: true, snapshot };
    }

    queueAutoFitView();
    setComparisonCode(code);
    replaceCodeWithoutHistory(snapshot.content);
    setSavedCode(snapshot.content);
    setPendingExternalSnapshot(null);
    setCurrentFileName(snapshot.name || currentFileName);
    setCurrentFilePath(snapshot.filePath || filePath);
    setShowDiffEditor(false);
    setStatusMessage(
      reason === 'restore'
        ? `Loaded latest disk version of ${snapshot.name || currentFileName}`
        : `Reloaded ${snapshot.name || currentFileName} from disk`,
    );
    return { applied: true, snapshot };
  }, [code, currentFileName, forgeAPI, queueAutoFitView, replaceCodeWithoutHistory, savedCode]);

  // The watch effects read the latest callback through this ref, so typing
  // does not re-arm the file watcher and re-read the file on every keystroke.
  const loadFileSnapshotRef = useRef(loadFileSnapshot);
  loadFileSnapshotRef.current = loadFileSnapshot;

  // ─── Native build (Electron → openscad.com IPC) ──────────────────────
  const runCode = useCallback(async (options = {}) => {
    const targetProfile = getRenderProfileConfig(options.profileId || renderProfile);
    const sourceCode = options.codeOverride ?? previewCode;
    const sourceName = options.sourceName || currentFileName || DEFAULT_FILE_NAME;
    const sourcePath = options.sourcePath ?? currentFilePath ?? null;
    const documentId = designDocumentIdRef.current;
    const id = ++buildIdRef.current;
    const requestId = `render-${Date.now()}-${id}`;
    renderRequestIdRef.current = requestId;
    currentBuildProfileRef.current = targetProfile;
    // `trigger` explains a rebuild the user didn't start, e.g. a library edit.
    renderTriggerRef.current = options.trigger || null;
    renderLogBufferRef.current = options.trigger ? [options.trigger] : [];
    buildStartRef.current = performance.now();
    setBuilding(true);
    setBuildElapsedMs(0);
    setBuildStatusDetail('Preparing render...');
    setStatusMessage(options.trigger
      ? `${options.trigger}: rendering ${sourceName} (${targetProfile.label})...`
      : `Rendering ${sourceName} (${targetProfile.label})...`);
    setResult((current) => ({
      ...current,
      logs: [],
      errors: [],
      warnings: [],
    }));

    clearBuildTimeout();
    const timeoutHandle = setTimeout(() => {
      if (buildIdRef.current !== id) return;
      buildTimeoutRef.current = null;
      if (renderRequestIdRef.current === requestId) renderRequestIdRef.current = null;
      latestRenderedGeometryRef.current = null;
      setBuilding(false);
      setBuildStatusDetail(`Timed out after ${formatBuildElapsed(BUILD_TIMEOUT)}`);
      updateCurrentRenderMeta({ profileId: null, sourceCode: null });
      setResult({
        objects: [],
        logs: [...renderLogBufferRef.current],
        errors: [`Render timed out after ${BUILD_TIMEOUT / 1000}s`],
        warnings: [],
        variables: {},
      });
      setActiveTab('errors');
    }, BUILD_TIMEOUT);
    buildTimeoutRef.current = timeoutHandle;

    try {
      const response = await forgeAPI.renderOpenSCAD(sourceCode, {
        sourceName,
        sourcePath,
        requestId,
        defineOverrides: targetProfile.defineOverrides,
      });
      clearBuildTimeout(timeoutHandle);
      if (buildIdRef.current !== id || renderRequestIdRef.current !== requestId) return; // stale/cancelled/timed-out build
      if (renderRequestIdRef.current === requestId) renderRequestIdRef.current = null;
      setBuilding(false);
      if (designDocumentIdRef.current !== documentId) return false; // document changed while rendering
      const elapsed = Math.round(performance.now() - buildStartRef.current);
      setBuildElapsedMs(elapsed);

      if (response.error) {
        latestRenderedGeometryRef.current = null;
        setStlGeometry(null);
        updateCurrentRenderMeta({ profileId: null, sourceCode: null });
        const diagnostics = buildRenderDiagnostics(response, sourceCode);
        const primaryIssue = diagnostics.errors[0] || diagnostics.warnings[0];
        const lifecycleLogs = [
          ...renderLogBufferRef.current,
          ...buildRenderLifecycleLogEntries(response, { includeStreams: false }),
          ...diagnostics.logs,
        ].filter(Boolean);
        setResult({ objects: [], logs: lifecycleLogs, errors: diagnostics.errors, warnings: diagnostics.warnings, variables: {} });
        setActiveTab('errors');
        setBuildStatusDetail('Render failed');
        setStatusMessage(primaryIssue ? `Render failed: ${primaryIssue.message}` : 'Render failed. See Problems for details.');
        return false;
      } else {
        let triangleCount = 0;
        try {
          triangleCount = loadStlBytes(new Uint8Array(response.stl), elapsed);
          updateCurrentRenderMeta({ profileId: targetProfile.id, sourceCode, filePath: sourcePath, documentId, requestId, build: response.build || null });
          // Kept across failed renders, so fixing a broken library still rebuilds.
          setRenderDependencies({ documentId, paths: Array.isArray(response.dependencies) ? response.dependencies : [] });
        } catch (loadError) {
          latestRenderedGeometryRef.current = null;
          setStlGeometry(null);
          updateCurrentRenderMeta({ profileId: null, sourceCode: null });
          const diagnostics = createRenderStageError('STL ingest', loadError, response, sourceCode);
          const primaryIssue = diagnostics.errors[0] || diagnostics.warnings[0];
          setResult({
            objects: [],
            logs: [...renderLogBufferRef.current, ...buildRenderLifecycleLogEntries(response, { includeStreams: false }), ...diagnostics.logs],
            errors: diagnostics.errors,
            warnings: diagnostics.warnings,
            variables: {},
          });
          setActiveTab('errors');
          setBuildStatusDetail('STL ingest failed');
          setStatusMessage(primaryIssue ? `Render failed: ${primaryIssue.message}` : 'Render failed during STL ingest. See Problems for details.');
          return false;
        }
        const diagnostics = buildRenderDiagnostics(response, sourceCode);
        setResult({
          objects: [],
          logs: [
            ...renderLogBufferRef.current,
            `Rendered ${triangleCount} triangles in ${elapsed}ms`,
            ...buildRenderLifecycleLogEntries(response, { includeStreams: false }),
            ...diagnostics.logs,
          ],
          errors: diagnostics.errors,
          warnings: diagnostics.warnings,
          variables: {},
        });
        setBuildStatusDetail('Render complete');
        setStatusMessage(
          diagnostics.warnings.length > 0
            ? `Render completed with ${diagnostics.warnings.length} warning${diagnostics.warnings.length === 1 ? '' : 's'}`
            : 'Render complete',
        );
        return true;
      }
    } catch (err) {
      clearBuildTimeout(timeoutHandle);
      if (buildIdRef.current !== id || renderRequestIdRef.current !== requestId) return; // stale/cancelled/timed-out build
      if (renderRequestIdRef.current === requestId) renderRequestIdRef.current = null;
      setBuilding(false);
      if (designDocumentIdRef.current !== documentId) return false;
      latestRenderedGeometryRef.current = null;
      setStlGeometry(null);
      updateCurrentRenderMeta({ profileId: null, sourceCode: null });
      const failureResponse = {
        error: err.message || 'OpenSCAD render failed.',
        stdout: err.stdout || '',
        stderr: err.stderr || '',
        command: err.command || null,
        exitCode: Number.isInteger(err.code) ? err.code : null,
        debugSourcePath: err.debugSourcePath || null,
        elapsedMs: err.elapsedMs || null,
      };
      const diagnostics = buildRenderDiagnostics(failureResponse, sourceCode);
      const primaryIssue = diagnostics.errors[0] || diagnostics.warnings[0];
      setResult({
        objects: [],
        logs: [...renderLogBufferRef.current, ...buildRenderLifecycleLogEntries(failureResponse, { includeStreams: false }), ...diagnostics.logs],
        errors: diagnostics.errors,
        warnings: diagnostics.warnings,
        variables: {},
      });
      setActiveTab('errors');
      setBuildStatusDetail(err.message === 'OpenSCAD render cancelled.' ? 'Render cancelled' : 'Render failed');
      setStatusMessage(primaryIssue ? `Render failed: ${primaryIssue.message}` : 'Render failed. See Problems for details.');
      return false;
    }
  }, [BUILD_TIMEOUT, clearBuildTimeout, currentFileName, currentFilePath, forgeAPI, loadStlBytes, previewCode, renderProfile, updateCurrentRenderMeta]);

  const cancelBuild = useCallback(async () => {
    buildIdRef.current += 1;
    clearBuildTimeout();
    const requestId = renderRequestIdRef.current;
    renderRequestIdRef.current = null;
    // Invalidate synchronously; a slow cancellation must not clear a newer render.
    latestRenderedGeometryRef.current = null;
    updateCurrentRenderMeta({ profileId: null, sourceCode: null });
    setBuilding(false);
    setBuildStatusDetail('Render cancelled');
    setStatusMessage('Build cancelled');
    if (requestId) {
      try {
        await forgeAPI.cancelOpenScadRender(requestId);
      } catch (_) {}
    }
  }, [clearBuildTimeout, forgeAPI, updateCurrentRenderMeta]);

  const startResize = useCallback((panel, event) => {
    resizingRef.current = panel;
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      sidebarWidth,
      editorWidth,
      bottomPanelHeight,
    };
    document.body.style.cursor = panel === 'bottom' ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
    event.preventDefault();
  }, [bottomPanelHeight, editorWidth, sidebarWidth]);

  // ─── File operations ──────────────────────────────────────────────────
  const resetWorkspace = useCallback(() => {
    const next = getDefaultWorkspace();
    queueAutoFitView();
    replaceCodeWithoutHistory(next.code);
    setActiveReference(null);
    setSavedCode(next.code);
    setComparisonCode(next.code);
    setPendingExternalSnapshot(null);
    setCurrentFileName(DEFAULT_FILE_NAME);
    setCurrentFilePath(null);
    setAutoRun(next.autoRun);
    setRenderProfile(next.renderProfile || 'quick');
    setSidebarTab(next.activeActivity || 'start');
    setSidebarOpen(true);
    setStartState(next.startState || { search: '', sectionFilter: 'all' });
    setActiveTab(next.workbenchTab || 'console');
    resetAssemblyState();
    setStatusMessage('Started a new workspace');
  }, [queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState]);

  const openFile = useCallback(async () => {
    try {
      const payload = await forgeAPI.openFile();
      if (!payload) return;
      queueAutoFitView();
      replaceCodeWithoutHistory(payload.content);
      setActiveReference(null);
      setSavedCode(payload.content);
      setComparisonCode(payload.content);
      setPendingExternalSnapshot(null);
      setCurrentFileName(payload.name || DEFAULT_FILE_NAME);
      setCurrentFilePath(payload.filePath || null);
      setSidebarOpen((open) => (sidebarTab === 'start' ? false : open));
      resetAssemblyState();
      setStatusMessage(`Opened ${payload.name || DEFAULT_FILE_NAME}`);
      // Refresh recent files list
      forgeAPI.getRecentFiles().then(setRecentFiles).catch(() => {});
    } catch (error) {
      setStatusMessage(`Open failed: ${error.message}`);
    }
  }, [forgeAPI, queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState, sidebarTab]);

  const openFilePath = useCallback(async (filePath) => {
    try {
      const payload = await forgeAPI.openFilePath(filePath);
      if (!payload || payload.error) {
        setStatusMessage(`Failed to open: ${payload?.error || 'unknown error'}`);
        return;
      }
      queueAutoFitView();
      replaceCodeWithoutHistory(payload.content);
      setActiveReference(null);
      setSavedCode(payload.content);
      setComparisonCode(payload.content);
      setPendingExternalSnapshot(null);
      setCurrentFileName(payload.name || DEFAULT_FILE_NAME);
      setCurrentFilePath(payload.filePath || null);
      setSidebarOpen((open) => (sidebarTab === 'start' ? false : open));
      resetAssemblyState();
      setStatusMessage(`Opened ${payload.name || DEFAULT_FILE_NAME}`);
      forgeAPI.getRecentFiles().then(setRecentFiles).catch(() => {});
    } catch (error) {
      setStatusMessage(`Open failed: ${error.message}`);
    }
  }, [forgeAPI, queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState, sidebarTab]);

  const saveFile = useCallback(async () => {
    try {
      const suggestedName = currentFileName?.endsWith('.scad') ? currentFileName : `${currentFileName || 'model'}.scad`;
      const saved = await forgeAPI.saveFile({ content: code, filePath: currentFilePath, suggestedName });
      if (!saved) return;
      setCurrentFileName(saved.name || suggestedName);
      setCurrentFilePath(saved.filePath || null);
      setSavedCode(code);
      setComparisonCode(code);
      setPendingExternalSnapshot(null);
      if (saved.filePath) {
        const updatedRecent = await forgeAPI.addRecentFile?.(saved.filePath);
        if (Array.isArray(updatedRecent)) setRecentFiles(updatedRecent);
      }
      setStatusMessage(`Saved ${saved.name || suggestedName}`);
    } catch (error) {
      setStatusMessage(`Save failed: ${error.message}`);
    }
  }, [code, currentFileName, currentFilePath, forgeAPI]);

  // Automatic renders wait for launch mode, even when launch-context IPC is slow.
  // MCP and release screenshots own their explicit render lifecycle instead.
  useEffect(() => {
    let cancelled = false;
    forgeAPI.getLaunchContext().then((context) => {
      if (cancelled) return;
      const explicitRender = context?.mcp?.enabled || context?.releaseScreenshot?.enabled;
      if (explicitRender) setAutoRun(false);
      setAutoRunAllowed(context?.mcp?.enabled === false && !explicitRender);
    }).catch(() => {}); // Unknown launch mode fails closed; manual rendering still works.
    return () => { cancelled = true; };
  }, [forgeAPI]);

  useEffect(() => {
    if (!autoRunAllowed || !autoRun) return;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!code.trim()) return;
      runCode();
    }, 400);
    return () => clearTimeout(timerRef.current);
  }, [autoRunAllowed, autoRun, code, runCode]);

  useEffect(() => () => clearBuildTimeout(), [clearBuildTimeout]);

  const runCodeRef = useRef(runCode);
  runCodeRef.current = runCode;

  useEffect(() => {
    if (releaseScreenshotStartedRef.current) return;
    releaseScreenshotStartedRef.current = true;

    async function runReleaseScreenshotFlow() {
      const launchContext = await forgeAPI.getLaunchContext?.();
      const screenshotConfig = launchContext?.releaseScreenshot;
      if (!screenshotConfig?.enabled) return;

      try {
        if (!screenshotConfig.scadPath) {
          throw new Error('FORGE3D_RELEASE_SCREENSHOT_SCAD is required.');
        }

        const snapshot = await forgeAPI.readFileSnapshot(screenshotConfig.scadPath);
        if (!snapshot?.exists || snapshot.error) {
          throw new Error(snapshot?.error || `Unable to read ${screenshotConfig.scadPath}`);
        }

        const fileName = snapshot.name || DEFAULT_FILE_NAME;
        setAutoRun(false);
        setMode('design');
        setSidebarOpen(false);
        setActiveTab('console');
        resetAssemblyState();
        queueAutoFitView();
        replaceCodeWithoutHistory(snapshot.content);
        setSavedCode(snapshot.content);
        setComparisonCode(snapshot.content);
        setCurrentFileName(fileName);
        setCurrentFilePath(snapshot.filePath);
        setStatusMessage(`Preparing release screenshot for ${fileName}`);

        await new Promise((resolve) => window.setTimeout(resolve, 250));
        const ok = await runCodeRef.current({
          profileId: 'final',
          codeOverride: snapshot.content,
          sourceName: fileName,
          sourcePath: snapshot.filePath,
        });
        if (!ok) {
          throw new Error(`OpenSCAD render failed for ${fileName}.`);
        }
        await Promise.race([
          new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))),
          new Promise((resolve) => window.setTimeout(resolve, 160)),
        ]);
        await new Promise((resolve) => window.setTimeout(resolve, 500));

        await forgeAPI.notifyReleaseScreenshotReady?.({ ok: true });
      } catch (err) {
        await forgeAPI.notifyReleaseScreenshotReady?.({ ok: false, error: err.message });
      }
    }

    runReleaseScreenshotFlow();
  }, [forgeAPI, queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState]);

  useEffect(() => {
    if (!building) {
      setBuildElapsedMs(0);
      return;
    }

    setBuildElapsedMs(Math.max(0, Math.round(performance.now() - buildStartRef.current)));
    const intervalId = window.setInterval(() => {
      setBuildElapsedMs(Math.max(0, Math.round(performance.now() - buildStartRef.current)));
    }, 500);

    return () => window.clearInterval(intervalId);
  }, [building]);

  useEffect(() => forgeAPI.onOpenScadProgress((payload) => {
    if (!payload || payload.requestId !== renderRequestIdRef.current) return;

    if (Number.isFinite(payload.elapsedMs)) {
      setBuildElapsedMs(payload.elapsedMs);
    }

    if (payload.phase === 'started') {
      const introLogs = [
        `OpenSCAD started for ${currentFileName || DEFAULT_FILE_NAME} (${currentBuildProfileRef.current.label})`,
        payload.launchMode ? `OpenSCAD launch mode: ${payload.launchMode}` : null,
        payload.launchWarning ? `OpenSCAD launch warning: ${payload.launchWarning}` : null,
        payload.command ? `OpenSCAD command: ${payload.command}` : null,
        payload.defineOverrides?.length ? `Render overrides: ${payload.defineOverrides.join(', ')}` : null,
        payload.inputPath ? `Debug source: ${payload.inputPath}` : null,
        payload.cwd ? `Relative paths resolve from: ${payload.cwd}` : null,
      ].filter(Boolean);
      setBuildStatusDetail('Launching OpenSCAD...');
      replaceRenderLogs(renderTriggerRef.current ? [renderTriggerRef.current, ...introLogs] : introLogs);
      return;
    }

    if (payload.phase === 'stdout' || payload.phase === 'stderr') {
      const prefix = payload.phase === 'stderr' ? 'stderr' : 'stdout';
      const text = String(payload.text || '').trim();
      if (!text) return;
      setBuildStatusDetail(`OpenSCAD running... ${formatBuildElapsed(payload.elapsedMs || 0)}`);
      replaceRenderLogs([...renderLogBufferRef.current, `${prefix}:\n${text}`]);
      return;
    }

    if (payload.phase === 'finished') {
      setBuildStatusDetail(`OpenSCAD finished in ${formatBuildElapsed(payload.elapsedMs || 0)}`);
      return;
    }

    if (payload.phase === 'timed_out') {
      setBuildStatusDetail(`OpenSCAD timed out after ${formatBuildElapsed(payload.elapsedMs || 0)}`);
      return;
    }

    if (payload.phase === 'cancelled') {
      setBuildStatusDetail(`OpenSCAD cancelled after ${formatBuildElapsed(payload.elapsedMs || 0)}`);
      return;
    }

    if (payload.phase === 'exited') {
      setBuildStatusDetail(`OpenSCAD exited after ${formatBuildElapsed(payload.elapsedMs || 0)}`);
    }
  }), [currentFileName, forgeAPI, replaceRenderLogs]);

  useEffect(() => {
    if (!stlGeometry || !shouldAutoFitViewRef.current) return;
    shouldAutoFitViewRef.current = false;
    setFitViewSignal((value) => value + 1);
  }, [stlGeometry]);

  // ─── Persist workspace ────────────────────────────────────────────────
  useEffect(() => {
    saveWorkspace({
      code,
      lastSavedCode: savedCode,
      comparisonCode,
      viewSettings,
      autoRun,
      assemblyAutoRebuild,
      activeActivity: sidebarTab,
      workbenchTab: activeTab,
      currentFileName,
      currentFilePath,
      theme,
      startState,
      renderProfile,
      panelLayout: {
        sidebarOpen,
        sidebarWidth,
        editorWidth,
        bottomPanelHeight,
      },
    });
  }, [activeTab, assemblyAutoRebuild, autoRun, bottomPanelHeight, code, comparisonCode, currentFileName, currentFilePath, editorWidth, renderProfile, savedCode, sidebarOpen, sidebarTab, sidebarWidth, startState, theme, viewSettings]);

  // ─── Load recent files & workspace on mount ──────────────────────────
  useEffect(() => {
    forgeAPI.getRecentFiles().then(setRecentFiles).catch(() => {});
    forgeAPI.getWorkspaceFolder().then(folder => {
      if (folder) {
        setWorkspaceFolder(folder);
        forgeAPI.listWorkspaceFiles().then(setWorkspaceFiles).catch(() => {});
      }
    }).catch(() => {});

    forgeAPI.getZoomFactor?.().then((value) => {
      if (Number.isFinite(value)) setZoomFactor(value);
    }).catch(() => {});

    const removeZoomListener = forgeAPI.onZoomChanged?.((value) => {
      if (Number.isFinite(value)) setZoomFactor(value);
    });

    return () => {
      removeZoomListener?.();
    };
  }, [forgeAPI]);

  useEffect(() => {
    if (!currentFilePath) {
      Promise.resolve(forgeAPI.unwatchFile?.()).catch(() => {});
      return undefined;
    }

    Promise.resolve(forgeAPI.watchFile?.(currentFilePath)).catch(() => {});
    loadFileSnapshotRef.current(currentFilePath, { quiet: true, reason: 'restore' }).catch(() => {});

    return () => {
      Promise.resolve(forgeAPI.unwatchFile?.()).catch(() => {});
    };
  }, [currentFilePath, forgeAPI]);

  useEffect(() => {
    const removeFileChangedListener = forgeAPI.onFileChanged?.((payload) => {
      if (!payload?.filePath || payload.filePath !== currentFilePath) return;
      if (payload.exists === false) {
        setStatusMessage(`File removed on disk: ${currentFileName}`);
        return;
      }
      loadFileSnapshotRef.current(payload.filePath).catch(() => {});
    });

    return () => {
      removeFileChangedListener?.();
    };
  }, [currentFileName, currentFilePath, forgeAPI]);

  // Watch every file the last render of this document read (include, use,
  // import, surface). An edit to any of them, often by an agent, rebuilds.
  const watchedDependencyPaths = renderDependencies.documentId === designDocumentIdRef.current
    ? renderDependencies.paths
    : [];
  const watchedDependencyKey = watchedDependencyPaths.join('\n');
  useEffect(() => {
    if (!forgeAPI.watchDependencies) return undefined;
    const paths = watchedDependencyKey ? watchedDependencyKey.split('\n') : [];
    Promise.resolve(forgeAPI.watchDependencies(paths)).catch(() => {});
    return undefined;
  }, [forgeAPI, watchedDependencyKey]);

  const dependencyRebuildRef = useRef(null);
  dependencyRebuildRef.current = { autoRun, autoRunAllowed, runCode, code };
  useEffect(() => {
    const removeListener = forgeAPI.onDependencyChanged?.((payload) => {
      if (!payload?.filePath) return;
      const name = payload.filePath.split(/[\\/]/).pop();
      const trigger = payload.exists === false ? `${name} was removed` : `${name} changed on disk`;
      const latest = dependencyRebuildRef.current;
      if (latest.autoRun && latest.autoRunAllowed && latest.code.trim()) {
        latest.runCode({ trigger });
      } else {
        setStatusMessage(`${trigger}; Build to update the model`);
      }
    });
    return () => removeListener?.();
  }, [forgeAPI]);

  // Watch the active .forge3d project file so edits by an agent show up live.
  const watchedAssemblyProjectPath = assemblyScenePath && assemblyScenePath.toLowerCase().endsWith('.forge3d')
    ? assemblyScenePath
    : null;
  useEffect(() => {
    if (!watchedAssemblyProjectPath) {
      Promise.resolve(forgeAPI.unwatchAssemblyProject?.()).catch(() => {});
      return undefined;
    }
    Promise.resolve(forgeAPI.watchAssemblyProject?.(watchedAssemblyProjectPath)).catch(() => {});
    return () => {
      Promise.resolve(forgeAPI.unwatchAssemblyProject?.()).catch(() => {});
    };
  }, [forgeAPI, watchedAssemblyProjectPath]);

  useEffect(() => {
    const removeListener = forgeAPI.onAssemblyProjectChanged?.((payload) => {
      if (!payload?.filePath || payload.filePath !== latestAssemblyScenePathRef.current) return;
      if (payload.exists === false) {
        setStatusMessage(`Project file removed on disk: ${payload.filePath.split(/[\\/]/).pop()}`);
        return;
      }
      loadAssemblyProjectSnapshotRef.current(payload.filePath).catch(() => {});
    });
    return () => removeListener?.();
  }, [forgeAPI]);

  // Watch every source and dependency file referenced by Assembly parts.
  const watchedAssemblySourceKey = useMemo(
    () => collectAssemblyWatchPaths(assemblyScene).join('\n'),
    [assemblyScene],
  );
  useEffect(() => {
    if (!forgeAPI.watchAssemblySources) return undefined;
    const paths = watchedAssemblySourceKey ? watchedAssemblySourceKey.split('\n') : [];
    Promise.resolve(forgeAPI.watchAssemblySources(paths)).catch(() => {});
    return undefined;
  }, [forgeAPI, watchedAssemblySourceKey]);

  useEffect(() => {
    const removeListener = forgeAPI.onAssemblySourceChanged?.((payload) => {
      if (!payload?.filePath) return;
      refreshAssemblyPartStatusesRef.current().catch(() => {});
    });
    return () => removeListener?.();
  }, [forgeAPI]);

  // ─── Parse @param annotations on code change ─────────────────────────
  useEffect(() => {
    try {
      const params = parseParams(code);
      setParsedParams(params);
    } catch (_) {
      setParsedParams([]);
    }
  }, [code]);

  // ─── Global keyboard shortcuts ────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mode === 'assembly') {
        if (event.key === 'Escape' && (holeTool || activeModifyTool) && !booleanBusy) {
          event.preventDefault();
          handleCancelModifyTool();
          return;
        }
        if (event.key === 'Delete' && selectedAssemblyPart) {
          event.preventDefault();
          deleteAssemblyPart(selectedAssemblyPart.id);
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'd' && selectedAssemblyPart) {
          event.preventDefault();
          duplicateSelectedAssemblyPart(selectedAssemblyPart.id);
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) redoAssemblyScene(); else undoAssemblyScene();
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          redoAssemblyScene();
          return;
        }
      } else {
        if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) redoCode(); else undoCode();
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          editorRef.current?.openFind?.();
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'h') {
          event.preventDefault();
          editorRef.current?.openReplace?.();
          return;
        }
        if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          redoCode();
          return;
        }
      }
      if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); saveFile(); }
      if (mod && event.key.toLowerCase() === 'o') { event.preventDefault(); openFile(); }
      if (mod && event.key.toLowerCase() === 'n') { event.preventDefault(); resetWorkspace(); }
      if (event.key === 'F5' || (event.shiftKey && event.key === 'Enter')) { event.preventDefault(); runCode(); }
    };

    const removeMenu = forgeAPI.onMenuAction((action) => {
      if (action === 'new-file') resetWorkspace();
      if (action === 'open-file') openFile();
      if (action === 'save-file') saveFile();
      // Handle open-recent:<path> from Electron menu
      if (action.startsWith('open-recent:')) {
        const fp = action.slice('open-recent:'.length);
        openFilePath(fp);
      }
    });

    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener('keydown', onKeyDown); removeMenu?.(); };
  }, [activeModifyTool, booleanBusy, deleteAssemblyPart, duplicateSelectedAssemblyPart, handleCancelModifyTool, holeTool, mode, openFile, openFilePath, redoAssemblyScene, redoCode, resetWorkspace, runCode, saveFile, selectedAssemblyPart, undoAssemblyScene, undoCode]);

  useEffect(() => {
    if (!hasComparisonDiff && showDiffEditor) {
      setShowDiffEditor(false);
    }
  }, [hasComparisonDiff, showDiffEditor]);

  // ─── Panel resize mouse handlers ──────────────────────────────────────
  useEffect(() => {
    const getContentWidth = () => contentRef.current?.clientWidth || window.innerWidth;
    const getAppHeight = () => appRef.current?.clientHeight || window.innerHeight;

    const onMouseMove = (e) => {
      if (!resizingRef.current) return;

      const contentWidth = getContentWidth();
      const appHeight = getAppHeight();
      const sidebarFootprint = ACTIVITY_RAIL_WIDTH + (sidebarOpen ? dragStartRef.current.sidebarWidth + 6 : 0);

      if (resizingRef.current === 'bottom') {
        const delta = dragStartRef.current.y - e.clientY;
        const maxBottomHeight = Math.max(MIN_BOTTOM_PANEL_HEIGHT, Math.min(520, appHeight - 220));
        const nextHeight = clampBottomPanelHeight(dragStartRef.current.bottomPanelHeight + delta, maxBottomHeight);
        if (nextHeight === COLLAPSED_BOTTOM_PANEL_HEIGHT && dragStartRef.current.bottomPanelHeight > COLLAPSED_BOTTOM_PANEL_HEIGHT) {
          lastExpandedBottomHeightRef.current = dragStartRef.current.bottomPanelHeight;
        }
        setBottomPanelHeight(nextHeight);
      } else if (resizingRef.current === 'editor') {
        const delta = e.clientX - dragStartRef.current.x;
        const maxEditorWidth = Math.max(
          MIN_EDITOR_WIDTH,
          contentWidth - sidebarFootprint - 6 - MIN_VIEWPORT_WIDTH,
        );
        setEditorWidth(Math.max(MIN_EDITOR_WIDTH, Math.min(maxEditorWidth, dragStartRef.current.editorWidth + delta)));
      } else if (resizingRef.current === 'sidebar') {
        const delta = e.clientX - dragStartRef.current.x;
        const maxSidebarWidth = Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, contentWidth - ACTIVITY_RAIL_WIDTH - 6 - 6 - MIN_EDITOR_WIDTH - MIN_VIEWPORT_WIDTH),
        );
        setSidebarWidth(Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxSidebarWidth, dragStartRef.current.sidebarWidth + delta)));
      }
    };
    const onMouseUp = () => {
      resizingRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => { window.removeEventListener('mousemove', onMouseMove); window.removeEventListener('mouseup', onMouseUp); };
  }, [ACTIVITY_RAIL_WIDTH, MAX_SIDEBAR_WIDTH, MIN_BOTTOM_PANEL_HEIGHT, MIN_EDITOR_WIDTH, MIN_SIDEBAR_WIDTH, MIN_VIEWPORT_WIDTH, sidebarOpen]);

  useEffect(() => {
    const clampLayout = () => {
      const contentWidth = contentRef.current?.clientWidth || window.innerWidth;
      const appHeight = appRef.current?.clientHeight || window.innerHeight;
      const openSidebarFootprint = ACTIVITY_RAIL_WIDTH + (sidebarOpen ? sidebarWidth + 6 : 0);
      const maxEditorWidth = Math.max(
        MIN_EDITOR_WIDTH,
        contentWidth - openSidebarFootprint - 6 - MIN_VIEWPORT_WIDTH,
      );
      const maxSidebarWidth = Math.max(
        MIN_SIDEBAR_WIDTH,
        Math.min(MAX_SIDEBAR_WIDTH, contentWidth - ACTIVITY_RAIL_WIDTH - 6 - 6 - MIN_EDITOR_WIDTH - MIN_VIEWPORT_WIDTH),
      );
      const maxBottomHeight = Math.max(MIN_BOTTOM_PANEL_HEIGHT, Math.min(520, appHeight - 220));

      setEditorWidth((current) => Math.max(MIN_EDITOR_WIDTH, Math.min(maxEditorWidth, current)));
      setSidebarWidth((current) => Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxSidebarWidth, current)));
      setBottomPanelHeight((current) => clampBottomPanelHeight(current, maxBottomHeight));
    };

    clampLayout();
    window.addEventListener('resize', clampLayout);
    return () => window.removeEventListener('resize', clampLayout);
  }, [ACTIVITY_RAIL_WIDTH, MAX_SIDEBAR_WIDTH, MIN_BOTTOM_PANEL_HEIGHT, MIN_EDITOR_WIDTH, MIN_SIDEBAR_WIDTH, MIN_VIEWPORT_WIDTH, sidebarOpen, sidebarWidth]);

  // ─── Three.js scene ───────────────────────────────────────────────────
  const sliceViewOpen = slicePanelOpen && mode === 'design';
  const slicer = useSlicer({
    forgeAPI,
    stlGeometry,
    renderRequestId: currentRenderMeta.requestId,
    fileName: currentFileName,
    filePath: currentFilePath,
    open: sliceViewOpen,
    onStatus: setStatusMessage,
  });
  // Opening or closing the print view changes what has to fit: the bed comes and goes.
  const sliceViewFitRef = useRef(false);
  useEffect(() => {
    if (!sliceViewFitRef.current) { sliceViewFitRef.current = true; return; }
    setFitViewSignal((value) => value + 1);
  }, [sliceViewOpen, slicer.profile.printerId]);

  const scene = useThreeRenderer({
    canvasRef,
    mode,
    viewSettings,
    resetViewSignal,
    fitViewSignal,
    theme,
    stlGeometry,
    assemblyScene,
    selectedPartId: normalizedSelection.selectedPartId,
    selectedPartIds,
    measurement: assemblyMeasurement,
    activeModifyTool: effectiveModifyTool,
    surfacePickActive: holeTool || (activeModifyTool === 'split' && splitState.mode === 'face'),
    holeTool,
    holePreview,
    splitPreview,
    designPrintBed: slicer.bed,
    viewInsetRight: sliceViewOpen ? SLICE_PANEL_WIDTH + 28 : 0,
    slicePreview: slicer.preview,
    onSurfacePick: activeModifyTool === 'split' ? handleSplitSurfacePick : handleSurfacePick,
    onAssemblyMeasurementPick: handleAssemblyMeasurementPick,
    onSelectAssemblyPart: selectAssemblyPart,
    onUpdateAssemblyPartTransform: updateAssemblyPartTransform,
  });

  // ─── LSP diagnostics (Problems tab) ───────────────────────────────────
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
    }
  }, [theme]);

  const { status: lspStatus } = useLSP(code, currentFilePath, setLspDiagnostics);
  const allErrors = [...result.errors, ...lspDiagnostics.errors];
  const allWarnings = [...result.warnings, ...lspDiagnostics.warnings];

  // ─── Drag-and-drop ────────────────────────────────────────────────────
  const handleDragOver = useCallback((e) => {
    const hasFile = Array.from(e.dataTransfer.types).includes('Files');
    if (hasFile) { e.preventDefault(); setIsDraggingFile(true); }
  }, []);
  const handleDragLeave = useCallback((e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setIsDraggingFile(false);
  }, []);
  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = Array.from(e.dataTransfer.files).find(f => f.name.endsWith('.scad') || f.name.endsWith('.txt'));
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = ev.target.result;
      queueAutoFitView();
      replaceCodeWithoutHistory(content);
      setActiveReference(null);
      setSavedCode(content);
      setComparisonCode(content);
      setPendingExternalSnapshot(null);
      setCurrentFileName(file.name);
      setCurrentFilePath(file.path || null);
      resetAssemblyState();
      setStatusMessage(`Opened: ${file.name}`);
    };
    reader.readAsText(file);
  }, [queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState]);

  const handleExportSTL = useCallback(async () => {
    if (!scene) return;
    const baseName = mode === 'assembly'
      ? (assemblyScenePath?.split(/[\\/]/).pop()?.replace(/(\.forge3dscene\.json|\.forge3d)$/i, '') || currentFileName.replace(/\.scad$/i, '') || 'assembly')
      : currentFileName.replace(/\.scad$/i, '');
    try {
      const content = exportSceneToSTL(scene);
      const saved = await forgeAPI.saveStlFile({ content, suggestedName: `${baseName}.stl`, sourcePath: (mode === 'assembly' ? assemblyScenePath : currentFilePath) || null });
      if (!saved) return;
      setStatusMessage(mode === 'assembly'
        ? `Exported combined assembly STL as ${saved.name || `${baseName}.stl`}`
        : `Exported ${saved.name || `${baseName}.stl`}`);
    } catch (error) {
      setStatusMessage(`STL export failed: ${error.message}`);
    }
  }, [assemblyScenePath, currentFileName, currentFilePath, forgeAPI, mode, scene]);

  const selectedVisibleAssemblyParts = useMemo(
    () => selectedAssemblyParts.filter((part) => part.visible !== false),
    [selectedAssemblyParts],
  );

  const handleExportSelectedSTL = useCallback(async () => {
    if (mode !== 'assembly' || selectedVisibleAssemblyParts.length === 0) {
      setStatusMessage('Select a visible part before exporting selected STL');
      return;
    }
    const primary = selectedVisibleAssemblyParts[0];
    const baseName = selectedVisibleAssemblyParts.length === 1
      ? sanitizeExportFileName(primary.name, 'part')
      : `${sanitizeExportFileName(primary.name, 'selection')}-selected`;
    const sourcePath = assemblyScenePath || primary.source?.filePath || currentFilePath || null;
    try {
      const content = exportAssemblyPartsToSTL(selectedVisibleAssemblyParts);
      const saved = await forgeAPI.saveStlFile({ content, suggestedName: `${baseName}.stl`, sourcePath });
      if (!saved) return;
      setStatusMessage(
        selectedVisibleAssemblyParts.length === 1
          ? `Exported selected part STL as ${saved.name || `${baseName}.stl`}`
          : `Exported ${selectedVisibleAssemblyParts.length} selected parts STL as ${saved.name || `${baseName}.stl`}`,
      );
    } catch (error) {
      setStatusMessage(`STL export failed: ${error.message}`);
    }
  }, [assemblyScenePath, currentFilePath, forgeAPI, mode, selectedVisibleAssemblyParts]);

  const handleCopyBooleanError = useCallback(async (failure) => {
    if (!failure?.copyText) return;
    try {
      await forgeAPI.writeClipboardText?.(failure.copyText);
      setStatusMessage('Copied boolean error details to clipboard');
    } catch (error) {
      setStatusMessage(`Copy failed: ${error.message}`);
    }
  }, [forgeAPI]);

  const handleOpenBooleanWrapper = useCallback(async (wrapperPath) => {
    if (!wrapperPath || typeof forgeAPI.openBooleanWrapper !== 'function') return;
    try {
      const res = await forgeAPI.openBooleanWrapper(wrapperPath);
      if (res?.ok) {
        setStatusMessage(`Opened boolean wrapper: ${res.filePath || wrapperPath}`);
      } else {
        setStatusMessage(res?.error || 'Could not open boolean wrapper');
      }
    } catch (error) {
      setStatusMessage(`Could not open boolean wrapper: ${error.message}`);
    }
  }, [forgeAPI]);

  const handleExportGcode = useCallback(async (settings) => {
    if (!scene) throw new Error('Build the model before exporting G-code.');
    const baseName = mode === 'assembly'
      ? (assemblyScenePath?.split(/[\\/]/).pop()?.replace(/(\.forge3dscene\.json|\.forge3d)$/i, '') || currentFileName.replace(/\.scad$/i, '') || 'assembly')
      : currentFileName.replace(/\.scad$/i, '');
    // Reuse the STL export path so G-code sees exactly the geometry an STL would.
    const { vertices } = parseSTL(exportSceneToSTL(scene));
    const { gcode, summary, warnings } = generateGrblGcode(vertices, settings, { title: baseName });
    const saved = await forgeAPI.saveGcodeFile({ content: gcode, suggestedName: `${baseName}.gcode`, sourcePath: (mode === 'assembly' ? assemblyScenePath : currentFilePath) || null });
    if (!saved) return { warnings, error: 'Export cancelled.' };
    setStatusMessage(`Exported G-code ${saved.name || `${baseName}.gcode`} (about ${Math.max(1, Math.round(summary.estimatedMinutes))} min)`);
    return { summary, warnings, savedName: saved.name || `${baseName}.gcode` };
  }, [assemblyScenePath, currentFileName, currentFilePath, forgeAPI, mode, scene]);

  const toggleBottomPanel = () => {
    if (bottomPanelCollapsed) {
      expandBottomPanel();
    } else {
      lastExpandedBottomHeightRef.current = bottomPanelHeight;
      setBottomPanelHeight(COLLAPSED_BOTTOM_PANEL_HEIGHT);
    }
  };

  const handleBottomTabChange = (nextTab) => {
    if (nextTab === activeTab) toggleBottomPanel();
    else {
      setActiveTab(nextTab);
      if (bottomPanelCollapsed) expandBottomPanel();
    }
  };

  const jumpToLine = useCallback((lineNum) => {
    editorRef.current?.jumpToLine(lineNum);
  }, []);

  const handleSidebarTabChange = useCallback((nextTab) => {
    if (sidebarTab === nextTab) {
      setSidebarOpen((open) => !open);
    } else {
      setSidebarTab(nextTab);
      setSidebarOpen(true);
    }

    if (nextTab === 'workspace' && workspaceFolder) {
      forgeAPI.listWorkspaceFiles().then(setWorkspaceFiles).catch(() => {});
    }
  }, [forgeAPI, sidebarTab, workspaceFolder]);

  const handleChooseWorkspaceFolder = useCallback(async () => {
    const folder = await forgeAPI.setWorkspaceFolder();
    if (!folder) return;
    setWorkspaceFolder(folder);
    const files = await forgeAPI.listWorkspaceFiles();
    setWorkspaceFiles(files || []);
  }, [forgeAPI]);

  const enterAssemblyMode = useCallback(async () => {
    if (assemblyScene.parts.length > 0) {
      setMode('assembly');
      setSidebarTab('assembly');
      setSidebarOpen(true);
      setStatusMessage('Assembly Mode ready');
      return;
    }

    if (!hasCurrentRenderableGeometry) {
      setStatusMessage('Build the current design before entering Assembly Mode');
      return;
    }

    if (!hasCurrentFinalRender) {
      if (renderProfile !== 'final') {
        setRenderProfile('final');
      }
      setStatusMessage('Assembly Mode requires a Final render. Running Final render now...');
      const success = await runCode({ profileId: 'final' });
      if (!success) {
        setStatusMessage('Assembly Mode requires a successful Final render before continuing');
        return;
      }
    }

    const part = addCurrentRenderToAssembly({ centerOnAdd: true, switchMode: true });
    if (part) {
      setSidebarTab('assembly');
      setSidebarOpen(true);
      setStatusMessage(`Entered Assembly Mode with ${part.name}`);
    }
  }, [addCurrentRenderToAssembly, assemblyScene.parts.length, hasCurrentFinalRender, hasCurrentRenderableGeometry, renderProfile, runCode]);

  const returnToDesignMode = useCallback(() => {
    setMode('design');
    setSidebarTab((current) => (current === 'assembly' ? 'workspace' : current));
    setStatusMessage('Returned to Design Mode');
  }, []);

  const handleOpenModifyTool = useCallback(async (tool) => {
    setAssemblyMeasurement((current) => clearMeasurementDraft(current));
    setModifyError('');
    setHoleError('');

    if (mode !== 'assembly') {
      if ((tool === 'merge' || tool === 'subtract' || tool === 'intersect') && assemblyScene.parts.length < 2) {
        setStatusMessage('Add at least 2 parts in Assembly first');
        return;
      }
      pendingModifyToolRef.current = tool;
      await enterAssemblyMode();
      return;
    }

    if (effectiveModifyTool === tool) {
      handleCancelModifyTool();
      return;
    }

    if (tool === 'hole') {
      setActiveModifyTool(null);
      setHolePick(null);
      setHoleTool(true);
      return;
    }

    if (tool === 'split') {
      if (!selectedAssemblyPart) {
        setStatusMessage('Select a part to split');
        return;
      }
      if (selectedAssemblyPart.locked) {
        setStatusMessage(`Unlock ${selectedAssemblyPart.name} before splitting it`);
        return;
      }
      setHoleTool(false);
      setHolePick(null);
      setSplitState({ mode: 'x', offset: 0, keep: 'both', facePick: null });
      setActiveModifyTool('split');
      return;
    }

    if (assemblyScene.parts.length < 2) {
      setStatusMessage('Add at least 2 parts in Assembly first');
      return;
    }
    setHoleTool(false);
    setHolePick(null);
    setActiveModifyTool(tool);
  }, [assemblyScene.parts.length, effectiveModifyTool, enterAssemblyMode, handleCancelModifyTool, mode, selectedAssemblyPart]);

  const handleInsertStartItem = useCallback((item, explicitMode) => {
    if (!item) return;

    if (item.primaryAction === 'openExternal' && item.externalUrl) {
      Promise.resolve(forgeAPI.openExternalUrl?.(item.externalUrl)).catch(() => {});
      setStatusMessage(`Opened ${item.name}`);
      return;
    }

    if (!item.code) return;

    if (item.primaryAction === 'openExample' || explicitMode === 'replace') {
      const nextCode = `${item.code.trimEnd()}\n`;
      queueAutoFitView();
      replaceCodeWithoutHistory(nextCode);
      setSavedCode(nextCode);
      setComparisonCode(nextCode);
      setPendingExternalSnapshot(null);
      setCurrentFileName(`${item.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'example'}.scad`);
      setCurrentFilePath(null);
      setActiveReference(null);
      resetAssemblyState();
      setStatusMessage(`Opened ${item.name}`);
      return;
    }

    if (item.primaryAction === 'insert') {
      const inserted = editorRef.current?.insertText?.(item.code, { selectInserted: true });
      if (inserted) {
        setStatusMessage(`Inserted ${item.name}`);
        return;
      }

      applyCodeChange(`${code.replace(/\s+$/, '')}\n\n${item.code.trim()}\n`);
      setStatusMessage(`Added ${item.name}`);
      return;
    }

    const mode = explicitMode || 'append';
    const insertion = prepareTemplateInsertion({ name: item.name, code: item.code }, code, mode);
    if (!insertion) return;

    if (insertion.insertText) {
      const inserted = editorRef.current?.insertText?.(insertion.insertText, { selectInserted: true });
      if (inserted) {
        setStatusMessage(buildMergedInsertionStatus(item.name, mode, insertion.stats));
        return;
      }

      if (insertion.fallbackNextCode) {
        applyCodeChange(insertion.fallbackNextCode);
        setStatusMessage(buildMergedInsertionStatus(item.name, mode, insertion.stats));
      }
      return;
    }

    if (insertion.nextCode) {
      applyCodeChange(insertion.nextCode);
      setStatusMessage(buildMergedInsertionStatus(item.name, mode, insertion.stats));
    }
  }, [applyCodeChange, code, forgeAPI, queueAutoFitView, replaceCodeWithoutHistory, resetAssemblyState]);

  const handleBuildCurrentDesign = useCallback(() => {
    setStatusMessage('Rendering the latest design from Assembly...');
    runCode();
  }, [runCode]);

  const handleParamChange = useCallback((param, value) => {
    const nextCode = applyParamChange(code, param, value);
    applyCodeChange(nextCode);
    if (mode === 'assembly' && !autoRun) {
      setStatusMessage(`Updated ${param.label || param.name}. Render the latest design to refresh current render parts.`);
    }
  }, [applyCodeChange, autoRun, code, mode]);

  const handleResetParam = useCallback((param) => {
    const originalParams = parseParams(savedCode);
    const original = originalParams.find((candidate) => candidate.id === param.id)
      || originalParams.find((candidate) => candidate.name === param.name && candidate.section === param.section);
    const resetValue = original?.value ?? param.defaultValue;
    if (resetValue === undefined) return;
    const nextCode = applyParamChange(code, param, resetValue);
    applyCodeChange(nextCode);
    if (mode === 'assembly' && !autoRun) {
      setStatusMessage(`Reset ${param.label || param.name}. Render the latest design to refresh current render parts.`);
    }
  }, [applyCodeChange, autoRun, code, mode, savedCode]);

  const handleJumpToParam = useCallback((param) => {
    const targetLine = param?.assignmentLine || param?.line;
    if (!targetLine) return;
    editorRef.current?.jumpToLine(targetLine);
    setStatusMessage(`Jumped to ${param.name}`);
  }, []);

  const handleClearRecentFiles = useCallback(() => {
    forgeAPI.clearRecentFiles().then(() => setRecentFiles([]));
  }, [forgeAPI]);

  const handleCaptureRender = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) {
      setStatusMessage('Render capture is not ready yet');
      return;
    }

    try {
      const saved = await forgeAPI.saveViewportCapture({
        dataUrl: canvas.toDataURL('image/png'),
        preferredDir: projectWorkingDirectory,
      });

      if (!saved) return;
      if (saved.error) {
        setStatusMessage(`Capture failed: ${saved.error}`);
        return;
      }

      setStatusMessage(`Render captured: ${saved.name}`);
    } catch (error) {
      setStatusMessage(`Capture failed: ${error.message}`);
    }
  }, [forgeAPI, projectWorkingDirectory]);

  const handleInsertDocExample = useCallback((example) => {
    if (!example) return;
    const inserted = editorRef.current?.insertText?.(example, { selectInserted: true });
    if (!inserted) {
      applyCodeChange((current) => `${current.replace(/\s+$/, '')}\n\n${example.trim()}\n`);
    }
    setStatusMessage('Inserted OpenSCAD docs example');
  }, [applyCodeChange]);

  const handleOpenExternalDoc = useCallback((url) => {
    if (!url) return;
    Promise.resolve(forgeAPI.openExternalUrl?.(url)).catch(() => {});
  }, [forgeAPI]);

  const handleReloadFromDiskConflict = useCallback(() => {
    if (!pendingExternalSnapshot?.content) return;
    const localCode = code;
    queueAutoFitView();
    replaceCodeWithoutHistory(pendingExternalSnapshot.content);
    setSavedCode(pendingExternalSnapshot.content);
    setComparisonCode(localCode);
    setCurrentFileName(pendingExternalSnapshot.name || currentFileName);
    setCurrentFilePath(pendingExternalSnapshot.filePath || currentFilePath);
    setPendingExternalSnapshot(null);
    setShowDiffEditor(true);
    setStatusMessage(`Reloaded ${pendingExternalSnapshot.name || currentFileName} from disk`);
  }, [code, currentFileName, currentFilePath, pendingExternalSnapshot, queueAutoFitView, replaceCodeWithoutHistory]);

  const handleKeepLocalChanges = useCallback(() => {
    if (!pendingExternalSnapshot) return;
    setComparisonCode(pendingExternalSnapshot.content);
    setPendingExternalSnapshot(null);
    setShowDiffEditor(true);
    setStatusMessage('Keeping local edits for now');
  }, [pendingExternalSnapshot]);

  const askAI = useCallback(() => {
    const errorText = allErrors.map((entry) => `- ${formatDiagnosticForPrompt(entry).replace(/\n/g, '\n  ')}`).join('\n');
    const warnText = allWarnings.map((entry) => `- ${formatDiagnosticForPrompt(entry).replace(/\n/g, '\n  ')}`).join('\n');
    const prompt = `I'm writing OpenSCAD code in Forge3D and getting errors. Please help me fix the issue.\n\n## My Code (${currentFileName})\n\`\`\`openscad\n${code}\n\`\`\`\n\n## Errors\n${errorText || 'None'}\n\n## Warnings\n${warnText || 'None'}\n\nPlease explain what's wrong and show me the corrected code.`;
    navigator.clipboard.writeText(prompt).then(
      () => setStatusMessage('AI debug prompt copied to clipboard'),
      () => setStatusMessage('Failed to copy to clipboard')
    );
  }, [code, allErrors, allWarnings, currentFileName]);

  useMcpModelBridge({
    forgeAPI, document: currentDesignDocument, fileName: currentFileName, dirty: isDirty,
    mode, result, geometryRef: latestRenderedGeometryRef, renderMetaRef: latestRenderMetaRef,
    renderRequestIdRef, canvasRef, applyCodeChange, runCode, setStatusMessage,
    assemblyScene, updateAssemblyScene, assemblyBooleanBusy: booleanBusy,
    showMode: (nextMode) => {
      setMode(nextMode);
      setSidebarOpen(true);
      setSidebarTab(nextMode === 'assembly' ? 'assembly' : 'params');
      setFitViewSignal((value) => value + 1);
    },
    fitAssembly: queueAssemblyFitView,
    disableAutoRun: () => { setAutoRun(false); clearTimeout(timerRef.current); },
    showParameters: () => { setSidebarOpen(true); setSidebarTab('params'); },
    prepareRender: (profile) => {
      setAutoRun(false);
      clearTimeout(timerRef.current);
      setRenderProfile(profile);
      queueAutoFitView();
    },
  });

  // ─── RENDER ──────────────────────────────────────────────────────────
  return (
    <div
      ref={appRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column', background: colors.bg, color: colors.text, fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif", overflow: 'hidden', position: 'relative' }}
    >
      {isDraggingFile && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 9999, background: `${colors.accent}22`, border: `3px dashed ${colors.accent}`, borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', backdropFilter: 'blur(4px)' }}>
          <div style={{ background: `${colors.bgPanel}ee`, borderRadius: '12px', padding: '24px 40px', textAlign: 'center', border: `1px solid ${colors.accent}` }}>
            <div style={{ fontSize: '36px', marginBottom: '8px' }}>📂</div>
            <div style={{ fontSize: '18px', fontWeight: 700, color: colors.accent }}>Drop .scad file to open</div>
          </div>
        </div>
      )}

      <GcodeExportDialog
        colors={colors}
        open={gcodeDialogOpen}
        onClose={() => setGcodeDialogOpen(false)}
        onExport={handleExportGcode}
      />

      {/* ── Toolbar ── */}
      <ExportDialog
        colors={colors}
        mode={mode}
        open={exportDialogOpen}
        onClose={() => setExportDialogOpen(false)}
        onExportStl={handleExportSTL}
        onExportSelectedStl={handleExportSelectedSTL}
        onExportCncGcode={() => setGcodeDialogOpen(true)}
        onPrint={() => setSlicePanelOpen(true)}
        selectedVisibleCount={selectedVisibleAssemblyParts.length}
        selectedPrimaryName={selectedVisibleAssemblyParts[0]?.name || ''}
      />
      {sliceViewOpen && (
        <SlicePanel
          colors={colors}
          hasModel={!!stlGeometry}
          isQuickRender={currentRenderMeta.profileId === 'quick'}
          onClose={() => setSlicePanelOpen(false)}
          onOpenUrl={handleOpenExternalDoc}
          slicerState={slicer}
        />
      )}
      <ForgeToolbar
        autoRun={autoRun}
        assemblyActionLabel={!hasCurrentRenderableGeometry
          ? 'Assembly Mode'
          : hasCurrentFinalRender || mode === 'assembly'
            ? 'Assembly Mode'
            : 'Final Render for Assembly'}
        building={building}
        canEnterAssembly={canEnterAssembly}
        canRedo={canRedo}
        canUndo={canUndo}
        colors={colors}
        currentFileName={currentFileName}
        isDirty={isDirty}
        mode={mode}
        onAutoRunChange={setAutoRun}
        onCancelBuild={cancelBuild}
        onClosePrint={() => setSlicePanelOpen(false)}
        onEnterAssemblyMode={enterAssemblyMode}
        onExport={() => setExportDialogOpen(true)}
        onNewFile={resetWorkspace}
        onOpenFile={openFile}
        onOpenPrint={() => setSlicePanelOpen(true)}
        onRedo={mode === 'assembly' ? redoAssemblyScene : redoCode}
        onRenderProfileChange={setRenderProfile}
        onReturnToDesignMode={returnToDesignMode}
        onRunCode={runCode}
        onSaveFile={saveFile}
        onThemeToggle={() => setTheme(t => t === 'dark' ? 'light' : 'dark')}
        onUndo={mode === 'assembly' ? undoAssemblyScene : undoCode}
        renderProfile={renderProfile}
        sliceViewOpen={sliceViewOpen}
        theme={theme}
      />

      {/* ── Body ── */}
      <div ref={contentRef} style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        <div style={{ width: ACTIVITY_RAIL_WIDTH, minWidth: ACTIVITY_RAIL_WIDTH, background: colors.bgDark, borderRight: `1px solid ${colors.border}`, display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '10px 0 8px', gap: '8px', flexShrink: 0 }}>
          {(mode === 'assembly'
            ? [{ id: 'assembly', label: 'Assembly', icon: Icons.Cube }]
            : [
                { id: 'start', label: 'Start', icon: Icons.Spark },
                { id: 'workspace', label: 'Workspace', icon: Icons.Folder },
                { id: 'params', label: 'Params', icon: Icons.Sliders },
              ]).map(({ id, icon: Icon, label }) => {
            const active = sidebarTab === id && sidebarOpen;
            return (
              <button
                key={id}
                onClick={() => handleSidebarTabChange(id)}
                title={label}
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  border: `1px solid ${active ? colors.accent : 'transparent'}`,
                  background: active ? `${colors.accent}22` : 'transparent',
                  color: active ? colors.accent : colors.textMuted,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                }}
              >
                {active && <span style={{ position: 'absolute', left: '-11px', top: '8px', bottom: '8px', width: '3px', borderRadius: '999px', background: colors.accent }} />}
                <Icon />
              </button>
            );
          })}

          <div style={{ flex: 1 }} />

          <button
            onClick={() => setSidebarOpen((open) => !open)}
            title={sidebarOpen ? 'Collapse sidebar panel' : 'Expand sidebar panel'}
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              border: `1px solid ${colors.border}`,
              background: colors.bgDarker,
              color: colors.textMuted,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span style={{ display: 'inline-flex', transform: sidebarOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.15s ease' }}>
              <Icons.ChevRight />
            </span>
          </button>
        </div>

        {sidebarOpen && (
          <div style={{ width: sidebarWidth, minWidth: MIN_SIDEBAR_WIDTH, background: colors.bgDark, borderRight: `1px solid ${colors.border}`, display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
            <div style={{ borderBottom: `1px solid ${colors.border}`, padding: '10px 12px 8px' }}>
              <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.6px', color: colors.textMuted }}>
                {mode === 'assembly'
                  ? 'Assembly'
                  : sidebarTab === 'start'
                    ? 'Start'
                    : sidebarTab === 'workspace'
                      ? 'Workspace'
                      : 'Params'}
              </div>
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: '10px' }}>
              {mode === 'assembly' ? (
                <AssemblySidebar
                  autoRebuild={assemblyAutoRebuild}
                  canAddCurrentRender={Boolean(stlGeometry)}
                  colors={colors}
                  isDirty={isAssemblyDirty}
                  onAddCurrentRender={() => addCurrentRenderToAssembly({ switchMode: true })}
                  onDeletePart={deleteAssemblyPart}
                  onDuplicatePart={duplicateSelectedAssemblyPart}
                  onImportScad={() => handleImportAssemblyPart('scad')}
                  onImportStl={() => handleImportAssemblyPart('stl')}
                  onLocatePart={locateAssemblyPartSource}
                  onOpenScene={handleOpenAssemblyScene}
                  onRebuildPart={(partId) => rebuildAssemblyPart(partId)}
                  onRebuildStale={() => rebuildStaleAssemblyParts()}
                  onSaveScene={handleSaveAssemblyScene}
                  onSelectPart={selectAssemblyPart}
                  onSetPrimaryPart={setPrimaryAssemblyPart}
                  onToggleAutoRebuild={(enabled) => {
                    setAssemblyAutoRebuild(enabled);
                    if (enabled) rebuildStaleAssemblyParts();
                  }}
                  onToggleLock={toggleAssemblyPartLock}
                  onToggleVisibility={toggleAssemblyPartVisibility}
                  parts={assemblyScene.parts}
                  rebuildingPartIds={rebuildingPartIds}
                  selectedPartId={normalizedSelection.selectedPartId}
                  selectedPartIds={selectedPartIds}
                  multiSelectActive={activeModifyTool === 'merge' || activeModifyTool === 'subtract' || activeModifyTool === 'intersect'}
                  staleCount={staleAssemblyPartCount}
                  unbuiltParts={assemblyScene.unbuiltParts || []}
                />
              ) : sidebarTab === 'start' && (
                <StartSidebar
                  colors={colors}
                  onInsertItem={handleInsertStartItem}
                  onOpenExternal={handleOpenExternalDoc}
                  onStateChange={updateStartState}
                  startState={startState}
                />
              )}
              {mode !== 'assembly' && sidebarTab === 'workspace' && (
                <WorkspaceSidebar
                  colors={colors}
                  currentFileName={currentFileName}
                  currentFilePath={currentFilePath}
                  onChooseWorkspaceFolder={handleChooseWorkspaceFolder}
                  onClearRecentFiles={handleClearRecentFiles}
                  onNewFile={resetWorkspace}
                  onOpenFile={openFile}
                  onOpenRecentFile={openFilePath}
                  onOpenWorkspaceFile={openFilePath}
                  recentFiles={recentFiles}
                  workspaceFiles={workspaceFiles}
                  workspaceFolder={workspaceFolder}
                />
              )}
              {mode !== 'assembly' && sidebarTab === 'params' && (
                <ParamsSidebar
                  colors={colors}
                  onJumpToParam={handleJumpToParam}
                  onParamChange={handleParamChange}
                  onResetParam={handleResetParam}
                  parsedParams={parsedParams}
                />
              )}
            </div>
          </div>
        )}

        {sidebarOpen && (
          <div
            onMouseDown={(e) => startResize('sidebar', e)}
            onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            title="Resize sidebar"
            style={{ width: '6px', cursor: 'col-resize', background: 'transparent', borderRight: `1px solid ${colors.border}`, flexShrink: 0, position: 'relative' }}
            onMouseEnter={e => { e.currentTarget.style.background = `${colors.accent}33`; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
          >
            <div style={{ position: 'absolute', top: '50%', left: '1px', right: '1px', height: '34px', transform: 'translateY(-50%)', borderRadius: '999px', background: `${colors.borderHover}66` }} />
          </div>
        )}

        {/* Editor panel */}
        <div style={{ width: editorWidth, minWidth: MIN_EDITOR_WIDTH, display: 'flex', flexDirection: 'column', flexShrink: 0, position: 'relative' }}>
          <div style={{ height: '32px', minHeight: '32px', background: colors.bgDarker, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', padding: '0 10px', gap: '8px' }}>
            {mode === 'assembly' ? (
              <>
                <span style={{ display: 'inline-flex', flexShrink: 0 }}><Icons.Cube /></span>
                <span style={{ fontSize: '12px', color: colors.textMuted, fontWeight: 700, whiteSpace: 'nowrap' }}>Inspector</span>
              </>
            ) : (
              <>
                <Icons.File /><span title={currentFileName} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '12px', color: colors.textMuted, fontWeight: 700 }}>{currentFileName}{isDirty ? ' *' : ''}</span>
                <button
                  onClick={() => setShowDiffEditor((value) => !value)}
                  disabled={!hasComparisonDiff}
                  title={hasComparisonDiff ? 'Compare current code with the current comparison base' : 'Diff becomes available once the file changes locally or on disk'}
                  style={{
                    background: showDiffEditor ? `${colors.accent}22` : 'transparent',
                    border: `1px solid ${showDiffEditor ? colors.accent : colors.border}`,
                    borderRadius: '999px',
                    color: !hasComparisonDiff ? colors.textFaint : showDiffEditor ? colors.accent : colors.textMuted,
                    cursor: !hasComparisonDiff ? 'not-allowed' : 'pointer',
                    padding: '3px 8px',
                    fontSize: '11px',
                    fontWeight: 700,
                  }}
                >Diff</button>
              </>
            )}
          </div>
          <div style={{ flex: 1, background: colors.bgDarker, overflow: 'hidden', position: 'relative' }}>
            {mode !== 'assembly' && pendingExternalSnapshot && (
              <div style={{ position: 'absolute', top: '10px', left: '10px', right: '10px', zIndex: 15, background: colors.bgPanel, border: `1px solid ${colors.warn}`, boxShadow: colors.viewportHudShadow, borderRadius: '10px', padding: '10px 12px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ color: colors.textSoft, fontSize: '12px', fontWeight: 700 }}>
                  Disk changed: {pendingExternalSnapshot.name || currentFileName}
                </div>
                <div style={{ color: colors.textMuted, fontSize: '11px', flex: 1, minWidth: '180px' }}>
                  The saved file changed outside Forge3D while you also have unsaved local edits.
                </div>
                <button onClick={() => setShowDiffEditor(true)} style={{ background: colors.bgDarker, border: `1px solid ${colors.border}`, borderRadius: '9px', color: colors.textSoft, cursor: 'pointer', padding: '7px 10px', fontSize: '11px', fontWeight: 700 }}>
                  Open Diff
                </button>
                <button onClick={handleKeepLocalChanges} style={{ background: colors.bgDarker, border: `1px solid ${colors.border}`, borderRadius: '9px', color: colors.textSoft, cursor: 'pointer', padding: '7px 10px', fontSize: '11px', fontWeight: 700 }}>
                  Keep Local
                </button>
                <button onClick={handleReloadFromDiskConflict} style={{ background: `${colors.warn}22`, border: `1px solid ${colors.warn}`, borderRadius: '9px', color: colors.warn, cursor: 'pointer', padding: '7px 10px', fontSize: '11px', fontWeight: 700 }}>
                  Reload From Disk
                </button>
              </div>
            )}
            {mode === 'assembly' && pendingAssemblyExternalSnapshot && (
              <div style={{ position: 'absolute', top: '10px', left: '10px', right: '10px', zIndex: 15, background: colors.bgPanel, border: `1px solid ${colors.warn}`, boxShadow: colors.viewportHudShadow, borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <div style={{ color: colors.textSoft, fontSize: '12px', fontWeight: 700 }}>
                    Project changed: {pendingAssemblyExternalSnapshot.name}
                  </div>
                  <div style={{ color: colors.textMuted, fontSize: '11px', flex: 1, minWidth: '160px' }}>
                    {pendingAssemblyExternalSnapshot.diffSummary}
                  </div>
                  <button onClick={() => setShowAssemblyExternalDiff((value) => !value)} style={{ background: colors.bgDarker, border: `1px solid ${colors.border}`, borderRadius: '9px', color: colors.textSoft, cursor: 'pointer', padding: '6px 10px', fontSize: '11px', fontWeight: 700 }}>
                    {showAssemblyExternalDiff ? 'Hide Diff' : 'Show Diff'}
                  </button>
                  <button onClick={() => { setPendingAssemblyExternalSnapshot(null); setShowAssemblyExternalDiff(false); setStatusMessage('Kept local Assembly changes'); }} style={{ background: colors.bgDarker, border: `1px solid ${colors.border}`, borderRadius: '9px', color: colors.textSoft, cursor: 'pointer', padding: '6px 10px', fontSize: '11px', fontWeight: 700 }}>
                    Keep Local
                  </button>
                  <button onClick={() => applyExternalAssemblyProject(pendingAssemblyExternalSnapshot.opened, { reason: 'conflict-reload' })} style={{ background: `${colors.warn}22`, border: `1px solid ${colors.warn}`, borderRadius: '9px', color: colors.warn, cursor: 'pointer', padding: '6px 10px', fontSize: '11px', fontWeight: 700 }}>
                    Reload From Disk
                  </button>
                </div>
                {showAssemblyExternalDiff && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', maxHeight: '200px', overflow: 'auto' }}>
                    <pre style={{ margin: 0, padding: '8px', borderRadius: '8px', background: colors.bgDarker, border: `1px solid ${colors.border}`, color: colors.textMuted, fontSize: '10px', overflow: 'auto' }}>
                      {`Local:\n${pendingAssemblyExternalSnapshot.localJson}`}
                    </pre>
                    <pre style={{ margin: 0, padding: '8px', borderRadius: '8px', background: colors.bgDarker, border: `1px solid ${colors.border}`, color: colors.textSoft, fontSize: '10px', overflow: 'auto' }}>
                      {`Disk:\n${pendingAssemblyExternalSnapshot.externalJson}`}
                    </pre>
                  </div>
                )}
              </div>
            )}
            {mode === 'assembly' ? (
              <AssemblyInspector
                assemblyParts={assemblyScene.parts}
                booleanBusy={booleanBusy}
                booleanBusyLabel={assemblyBooleanState.operation ? `${assemblyBooleanState.operation}...` : 'Working...'}
                booleanOperandId={booleanOperandId}
                booleanOperandOptions={booleanOperandOptions}
                building={building}
                canRefreshCurrentRender={canRefreshCurrentRender}
                refreshCurrentRenderBlockReason={refreshCurrentRenderBlockReason}
                colors={colors}
                measurement={assemblyMeasurement}
                metrics={selectedAssemblyMetrics}
                onBooleanOperandChange={setBooleanOperandId}
                onBooleanRun={(operation) => (
                  selectedAssemblyParts.length >= 2
                    ? handleApplyMultiBoolean(operation)
                    : handleRunBooleanOperation(operation)
                )}
                onBuildCurrentDesign={handleBuildCurrentDesign}
                onCenterSelected={centerSelectedAssemblyPart}
                onClearMeasurementHistory={handleClearMeasurementHistory}
                onDropToFloor={dropSelectedAssemblyPartToFloor}
                onLocatePart={locateAssemblyPartSource}
                onMeasurementPrimaryAction={handleMeasurementPrimaryAction}
                onParamChange={handleParamChange}
                onPositionChange={handleAssemblyPositionInput}
                onRebuildPart={(partId) => rebuildAssemblyPart(partId)}
                onRefreshCurrentRender={refreshSelectedCurrentRenderPart}
                onRemoveFromSelection={removeAssemblyPartFromSelection}
                onResetParam={handleResetParam}
                onRotationChange={handleAssemblyRotationInput}
                onScaleChange={handleAssemblyScaleInput}
                onSetPrimaryPart={setPrimaryAssemblyPart}
                onToggleSnap={(enabled) => updateAssemblyScene((current) => ({ ...current, snap: { ...current.snap, enabled } }), { recordHistory: false })}
                onUpdatePartParams={handleUpdateAssemblyPartParams}
                onUpdatePartProfile={handleUpdateAssemblyPartProfile}
                parsedParams={parsedParams}
                part={selectedAssemblyPart}
                rebuildingPart={Boolean(selectedAssemblyPart && rebuildingPartIds[selectedAssemblyPart.id])}
                selectedParts={selectedAssemblyParts}
                snap={assemblyScene.snap}
              />
            ) : (
              <CodeEditor
                ref={editorRef}
                code={code}
                comparisonCode={comparisonCode}
                diagnostics={lspDiagnostics.markers}
                onBuild={runCode}
                onChange={applyCodeChange}
                onOpenReference={setActiveReference}
                onRedo={redoCode}
                onUndo={undoCode}
                showDiff={showDiffEditor && hasComparisonDiff}
                theme={theme}
              />
            )}
            {mode !== 'assembly' && activeReference && (
              <DocsDrawer
                colors={colors}
                onClose={() => setActiveReference(null)}
                onInsertExample={handleInsertDocExample}
                onJumpToLine={jumpToLine}
                onOpenExternal={handleOpenExternalDoc}
                reference={activeReference}
              />
            )}
          </div>

          {/* Bottom panel drag handle */}
          <div
            onMouseDown={(e) => startResize('bottom', e)}
            onDoubleClick={toggleBottomPanel}
            title="Resize bottom panel"
            style={{ height: '8px', cursor: 'row-resize', background: 'transparent', borderTop: `1px solid ${colors.border}`, flexShrink: 0, transition: 'background 0.15s', position: 'relative' }}
            onMouseEnter={e => { e.currentTarget.style.background = `${colors.accent}33`; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
          >
            <div style={{ position: 'absolute', left: '50%', top: '1px', width: '56px', height: '4px', transform: 'translateX(-50%)', borderRadius: '999px', background: `${colors.borderHover}88` }} />
          </div>
          <div style={{ height: bottomPanelHeight, minHeight: MIN_BOTTOM_PANEL_HEIGHT, flexShrink: 0, overflow: 'hidden' }}>
            <BottomPane
              activeTab={activeTab}
              allErrors={allErrors}
              allWarnings={allWarnings}
              askAI={askAI}
              booleanFailure={lastBooleanFailure}
              collapsed={bottomPanelCollapsed}
              colors={colors}
              jumpToLine={jumpToLine}
              lspStatus={lspStatus}
              onActiveTabChange={handleBottomTabChange}
              onCopyBooleanError={handleCopyBooleanError}
              onOpenBooleanWrapper={handleOpenBooleanWrapper}
              result={result}
              statusMessage={statusMessage}
            />
          </div>
        </div>

        {/* Horizontal drag handle */}
        <div
          onMouseDown={(e) => startResize('editor', e)}
          onDoubleClick={() => setEditorWidth(DEFAULT_EDITOR_WIDTH)}
          title="Resize editor"
          style={{ width: '6px', cursor: 'col-resize', background: 'transparent', borderLeft: `1px solid ${colors.border}`, flexShrink: 0, transition: 'background 0.15s', position: 'relative' }}
          onMouseEnter={e => { e.currentTarget.style.background = `${colors.accent}33`; }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
        >
          <div style={{ position: 'absolute', top: '50%', left: '1px', right: '1px', height: '40px', transform: 'translateY(-50%)', borderRadius: '999px', background: `${colors.borderHover}66` }} />
        </div>
        {/* 3D viewport */}
        <ViewportPane
          activeModifyTool={effectiveModifyTool}
          assemblyPartCount={assemblyScene.parts.length}
          buildElapsedMs={buildElapsedMs}
          buildStatusText={buildStatusDetail}
          building={building}
          canvasRef={canvasRef}
          colors={colors}
          minViewportWidth={MIN_VIEWPORT_WIDTH}
          mode={mode}
          onCaptureRender={handleCaptureRender}
          measurement={assemblyMeasurement}
          onToggleMeasure={handleMeasurementPrimaryAction}
          canMeasure={mode === 'assembly' ? assemblyScene.parts.some((part) => part.visible !== false) : !!stlGeometry}
          holeTool={holeTool}
          holePick={holePick}
          holeDiameter={holeDiameter}
          onHoleDiameterChange={setHoleDiameter}
          holePreview={holePreview}
          holeError={holeError}
          holeBusy={booleanBusy}
          modifyError={modifyError}
          onApplyHole={handleApplyHole}
          onApplyMerge={() => handleApplyMultiBoolean('union')}
          onApplySplit={handleApplySplit}
          onApplySubtract={() => handleApplyMultiBoolean('subtract')}
          onApplyIntersect={() => handleApplyMultiBoolean('intersect')}
          onCancelModify={handleCancelModifyTool}
          onOpenModifyTool={handleOpenModifyTool}
          onSwapPrimary={swapPrimaryAssemblyPart}
          selectedPart={selectedAssemblyPart}
          selectedParts={selectedAssemblyParts}
          splitState={splitState}
          splitPreview={splitPreview}
          onSplitStateChange={(patch) => {
            setModifyError('');
            setSplitState((current) => ({ ...current, ...patch }));
          }}
          onResetView={() => setResetViewSignal(v => v + 1)}
          setViewSettings={setViewSettings}
          viewSettings={viewSettings}
        />
      </div>

      {/* ── Status bar ── */}
      <StatusBar
        allErrors={allErrors}
        buildElapsedMs={buildElapsedMs}
        buildStatusText={buildStatusDetail}
        building={building}
        code={code}
        colors={colors}
        currentFileName={currentFileName}
        currentFilePath={currentFilePath}
        isDirty={isDirty}
        mode={mode}
        theme={theme}
        zoomFactor={zoomFactor}
      />
    </div>
  );
}
