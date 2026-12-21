import { createAssemblyGeometryFromDesignGeometry, createAssemblyGeometryFromStlBytes } from './assembly.js';

// Paths are deliberately compared exactly: an ambiguous source must never replace
// an existing part. Unsaved documents need a session identity, not a shared null path.
export function isAssemblyRenderSourceCurrent(source, document) {
  if (source?.kind !== 'active-render' || !document) return false;
  if (source.filePath) return source.filePath === document.filePath;
  return Boolean(source.documentId && source.documentId === document.documentId);
}

export function isCurrentDesignRender({ geometry, renderMeta, document, building = false }) {
  return Boolean(geometry && !building && document?.documentId
    && renderMeta?.documentId === document.documentId
    && (renderMeta?.filePath || null) === (document.filePath || null)
    && renderMeta?.sourceCode === document.sourceCode);
}

export function getAssemblyRefreshBlockReason(part, context) {
  if (!part || part.source?.kind !== 'active-render') return 'Select a current-render Assembly part to refresh';
  if (part.locked) return `Unlock ${part.name} before refreshing it`;
  if (!isAssemblyRenderSourceCurrent(part.source, context.document)) {
    return 'Open the original source design before refreshing this Assembly part';
  }
  if (context.building) return 'Wait for the current design build to finish before refreshing';
  if (!isCurrentDesignRender(context)) return 'Build the current design before refreshing this Assembly part';
  return null;
}

export function refreshAssemblyPartFromRender(part, context) {
  if (getAssemblyRefreshBlockReason(part, context)) return part;
  const nextSource = !part.source.filePath && context.document.filePath
    ? { ...part.source, filePath: context.document.filePath }
    : part.source;
  const nextBuild = context.renderMeta?.build
    ? { ...context.renderMeta.build }
    : part.build;
  return {
    ...part,
    geometry: createAssemblyGeometryFromDesignGeometry(context.geometry),
    // Once an unsaved design has been saved and rebuilt, retain its durable source
    // so this refreshed snapshot remains refreshable after a scene/app reload.
    source: nextSource,
    ...(nextBuild ? { build: nextBuild } : {}),
    status: 'current',
    statusDetail: null,
    // Preserve placement exactly. Drop to Floor and Center remain explicit actions.
    transform: part.transform,
  };
}

// Check whether a part can be rebuilt directly from its recorded source on disk
// or inline SCAD code (covers scad-file, stl-file, active-render with path/code,
// and mcp-openscad; enforces lock and frozen guards per #17 and ADR 0001).
export function getAssemblyPartRebuildBlockReason(part) {
  if (!part) return 'Select an Assembly part to rebuild';
  if (part.locked) return `Unlock ${part.name} before rebuilding it`;
  if (part.source?.frozen) return `${part.name} is frozen and cannot be rebuilt`;
  const kind = part.source?.kind;
  if (kind === 'scad-file' || kind === 'stl-file') {
    return part.source?.filePath ? null : `${part.name} has no source path; use Locate… to relink it`;
  }
  if (kind === 'active-render') {
    return (part.source?.filePath || typeof part.source?.code === 'string')
      ? null
      : `${part.name} has no saved file or inline source code to rebuild`;
  }
  if (kind === 'mcp-openscad') {
    return typeof part.source?.code === 'string' ? null : `${part.name} has no inline source code to rebuild`;
  }
  return `${part.name} cannot be rebuilt from a source file`;
}

// Apply a successful main-process part build result without changing placement,
// visibility, lock state, or metadata.
export function applyAssemblyPartBuildResult(part, result) {
  if (!part || !result?.ok || !result?.stl) return part;
  if (part.locked) return part;
  const bytes = result.stl instanceof Uint8Array ? result.stl : new Uint8Array(result.stl);
  return {
    ...part,
    geometry: createAssemblyGeometryFromStlBytes(bytes),
    build: result.build ? { ...result.build } : part.build,
    status: 'current',
    statusDetail: null,
    transform: part.transform,
    visible: part.visible,
    locked: part.locked,
    metadata: part.metadata,
  };
}
