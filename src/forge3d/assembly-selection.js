// Multi-selection with an explicit primary/reference part for Assembly Mode.
// `selectedPartId` remains the primary/reference part for backward compatibility;
// `selectedPartIds` is the ordered selection list with primary always first.

export function normalizeAssemblySelection(scene = {}) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  const validIds = new Set(parts.map((part) => part.id));

  const rawIds = Array.isArray(scene?.selectedPartIds)
    ? scene.selectedPartIds
    : (scene?.selectedPartId ? [scene.selectedPartId] : []);

  const deduped = [];
  const seen = new Set();
  for (const id of rawIds) {
    if (typeof id === 'string' && validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
  }

  let primaryId = typeof scene?.selectedPartId === 'string' && validIds.has(scene.selectedPartId)
    ? scene.selectedPartId
    : null;

  if (primaryId) {
    if (!seen.has(primaryId)) {
      deduped.unshift(primaryId);
    } else if (deduped[0] !== primaryId) {
      const idx = deduped.indexOf(primaryId);
      deduped.splice(idx, 1);
      deduped.unshift(primaryId);
    }
  } else {
    primaryId = deduped[0] || null;
  }

  return {
    selectedPartId: primaryId,
    selectedPartIds: deduped,
  };
}

export function getSelectedPartIds(scene = {}) {
  return normalizeAssemblySelection(scene).selectedPartIds;
}

export function getOrderedSelectedParts(scene = {}) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  const partMap = new Map(parts.map((part) => [part.id, part]));
  const { selectedPartIds } = normalizeAssemblySelection(scene);
  return selectedPartIds.map((id) => partMap.get(id)).filter(Boolean);
}

export function selectSinglePart(scene = {}, partId) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  if (!partId || !parts.some((part) => part.id === partId)) {
    return {
      ...scene,
      selectedPartId: null,
      selectedPartIds: [],
    };
  }
  return {
    ...scene,
    selectedPartId: partId,
    selectedPartIds: [partId],
  };
}

export function togglePartInSelection(scene = {}, partId, { allowEmpty = false } = {}) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  if (!partId || !parts.some((part) => part.id === partId)) return scene;

  const { selectedPartId, selectedPartIds } = normalizeAssemblySelection(scene);
  if (selectedPartIds.includes(partId)) {
    const remaining = selectedPartIds.filter((id) => id !== partId);
    if (remaining.length === 0 && !allowEmpty) {
      return {
        ...scene,
        selectedPartId: partId,
        selectedPartIds: [partId],
      };
    }
    return {
      ...scene,
      selectedPartId: remaining[0] || null,
      selectedPartIds: remaining,
    };
  }

  const nextIds = [...selectedPartIds, partId];
  return {
    ...scene,
    selectedPartId: selectedPartId || partId,
    selectedPartIds: nextIds,
  };
}

export function selectPartRange(scene = {}, targetPartId) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  const targetIndex = parts.findIndex((part) => part.id === targetPartId);
  if (targetIndex < 0) return scene;

  const { selectedPartId, selectedPartIds } = normalizeAssemblySelection(scene);
  const anchorIndex = selectedPartId ? parts.findIndex((part) => part.id === selectedPartId) : -1;
  if (anchorIndex < 0) {
    return selectSinglePart(scene, targetPartId);
  }

  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  const rangeIds = parts.slice(start, end + 1).map((part) => part.id);
  const nextIds = [selectedPartId];
  const seen = new Set(nextIds);
  for (const id of [...selectedPartIds, ...rangeIds]) {
    if (!seen.has(id)) {
      seen.add(id);
      nextIds.push(id);
    }
  }
  return {
    ...scene,
    selectedPartId,
    selectedPartIds: nextIds,
  };
}

export function setPrimarySelectedPart(scene = {}, partId) {
  const parts = Array.isArray(scene?.parts) ? scene.parts : [];
  if (!partId || !parts.some((part) => part.id === partId)) return scene;

  const { selectedPartIds } = normalizeAssemblySelection(scene);
  const others = selectedPartIds.filter((id) => id !== partId);
  return {
    ...scene,
    selectedPartId: partId,
    selectedPartIds: [partId, ...others],
  };
}

export function removePartFromSelection(scene = {}, partId) {
  const { selectedPartIds } = normalizeAssemblySelection(scene);
  const remaining = selectedPartIds.filter((id) => id !== partId);
  return {
    ...scene,
    selectedPartId: remaining[0] || null,
    selectedPartIds: remaining,
  };
}

export function swapPrimaryWithSecondary(scene = {}) {
  const { selectedPartIds } = normalizeAssemblySelection(scene);
  if (selectedPartIds.length < 2) return scene;
  const [first, second, ...rest] = selectedPartIds;
  return {
    ...scene,
    selectedPartId: second,
    selectedPartIds: [second, first, ...rest],
  };
}
