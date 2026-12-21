function roundSig(value) {
  const rounded = Math.round((Number(value) || 0) * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeVec3Sig(vec, fallback) {
  const source = Array.isArray(vec) && vec.length === 3 ? vec : fallback;
  return source.map(roundSig);
}

// Deterministic transform + geometry revision snapshot for a part, used to
// flag historical logged measurements as stale when a referenced part changes.
export function getAssemblyPartMeasurementSignature(part) {
  if (!part || typeof part !== 'object') return null;
  const transform = part.transform || {};
  const position = normalizeVec3Sig(transform.position, [0, 0, 0]);
  const rotation = normalizeVec3Sig(transform.rotation, [0, 0, 0]);
  const scale = normalizeVec3Sig(transform.scale, [1, 1, 1]);

  let geomSig = null;
  const posAttr = part.geometry?.getAttribute?.('position');
  if (posAttr?.count) {
    if (!part.geometry.boundingBox && typeof part.geometry.computeBoundingBox === 'function') {
      part.geometry.computeBoundingBox();
    }
    const box = part.geometry.boundingBox;
    geomSig = box
      ? [
        posAttr.count,
        roundSig(box.min.x), roundSig(box.min.y), roundSig(box.min.z),
        roundSig(box.max.x), roundSig(box.max.y), roundSig(box.max.z),
      ]
      : [posAttr.count];
  }

  return JSON.stringify({
    t: [position, rotation, scale],
    g: geomSig,
    b: typeof part.build?.lastGood === 'string' ? part.build.lastGood : null,
  });
}

export function cloneMeasurementPoint(point = {}) {
  return {
    position: Array.isArray(point.position) ? [...point.position] : [0, 0, 0],
    partId: point.partId || null,
  };
}

export function cloneMeasurementEntry(entry = {}) {
  const partSnapshots = entry.partSnapshots && typeof entry.partSnapshots === 'object' && !Array.isArray(entry.partSnapshots)
    ? { ...entry.partSnapshots }
    : undefined;
  return {
    id: entry.id || `measurement-${Date.now()}`,
    distance: Number.isFinite(entry.distance) ? entry.distance : 0,
    label: entry.label || 'Measurement',
    createdAt: entry.createdAt || Date.now(),
    points: Array.isArray(entry.points) ? entry.points.map(cloneMeasurementPoint) : [],
    ...(partSnapshots ? { partSnapshots } : {}),
  };
}

export function seedMeasurementPartSnapshots(history = [], parts = []) {
  const partMap = new Map((parts || []).map((part) => [part.id, part]));
  return (history || []).map((entry) => {
    const cloned = cloneMeasurementEntry(entry);
    if (cloned.partSnapshots && Object.keys(cloned.partSnapshots).length > 0) return cloned;
    const snapshots = {};
    for (const point of cloned.points) {
      if (!point?.partId || snapshots[point.partId]) continue;
      const part = partMap.get(point.partId);
      if (part) {
        const sig = getAssemblyPartMeasurementSignature(part);
        if (sig) snapshots[point.partId] = sig;
      }
    }
    return Object.keys(snapshots).length > 0 ? { ...cloned, partSnapshots: snapshots } : cloned;
  });
}

export function getMeasurementStaleReason(entry, parts = []) {
  if (!entry || !Array.isArray(entry.points)) return null;
  const referencedIds = [...new Set(entry.points.map((point) => point?.partId).filter(Boolean))];
  if (referencedIds.length === 0) return null;

  const partMap = new Map((parts || []).map((part) => [part.id, part]));
  for (const partId of referencedIds) {
    const part = partMap.get(partId);
    if (!part) return 'Referenced part was removed';
    const expectedSig = entry.partSnapshots?.[partId];
    if (expectedSig) {
      const currentSig = getAssemblyPartMeasurementSignature(part);
      if (currentSig !== expectedSig) return `Referenced part "${part.name || partId}" changed since measured`;
    }
  }
  return null;
}

export function isMeasurementEntryStale(entry, parts = []) {
  return Boolean(getMeasurementStaleReason(entry, parts));
}

export function cloneMeasurementState(measurement = {}) {
  return {
    enabled: measurement.enabled === true,
    points: Array.isArray(measurement.points) ? measurement.points.map(cloneMeasurementPoint) : [],
    distance: Number.isFinite(measurement.distance) ? measurement.distance : null,
    history: Array.isArray(measurement.history) ? measurement.history.map(cloneMeasurementEntry) : [],
  };
}

export function computeMeasurementDistance(points = []) {
  if (points.length < 2) return null;
  const [start, end] = points;
  return Math.hypot(
    end.position[0] - start.position[0],
    end.position[1] - start.position[1],
    end.position[2] - start.position[2],
  );
}

export function clearMeasurementDraft(measurement = {}, { disable = true } = {}) {
  const current = cloneMeasurementState(measurement);
  return {
    ...current,
    enabled: disable ? false : current.enabled,
    points: [],
    distance: null,
  };
}

export function appendMeasurementPick(measurement = {}, point, resolvePartName, resolvePartSnapshot = null) {
  const current = cloneMeasurementState(measurement);
  const nextPoints = [...(current.points.length === 2 ? [] : current.points), cloneMeasurementPoint(point)];
  const distance = computeMeasurementDistance(nextPoints);

  if (nextPoints.length === 2 && Number.isFinite(distance)) {
    const labels = nextPoints
      .map((candidate) => resolvePartName(candidate.partId))
      .filter(Boolean);
    const partSnapshots = {};
    if (typeof resolvePartSnapshot === 'function') {
      for (const candidate of nextPoints) {
        if (!candidate.partId || partSnapshots[candidate.partId]) continue;
        const sig = resolvePartSnapshot(candidate.partId);
        if (sig) partSnapshots[candidate.partId] = sig;
      }
    }
    const entry = {
      id: `measurement-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      distance,
      label: labels.length === 2 && labels[0] !== labels[1] ? `${labels[0]} -> ${labels[1]}` : (labels[0] || 'Measurement'),
      createdAt: Date.now(),
      points: nextPoints,
      ...(Object.keys(partSnapshots).length > 0 ? { partSnapshots } : {}),
    };
    return {
      entry,
      nextMeasurement: {
        ...current,
        enabled: true,
        points: nextPoints,
        distance,
        history: [entry, ...current.history].slice(0, 10),
      },
    };
  }

  return {
    entry: null,
    nextMeasurement: {
      ...current,
      enabled: true,
      points: nextPoints,
      distance,
    },
  };
}
