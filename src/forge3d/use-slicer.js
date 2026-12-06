import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defaultSettingsFor, normalizePrintProfile, printBedFor } from './print-profile.js';

const STORAGE_KEY = 'forge3d.printProfile.v1';
const IDLE = Object.freeze({ status: 'idle', progress: null, result: null, error: null, stale: false });

function loadStoredProfile() {
  try {
    return normalizePrintProfile(JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}'));
  } catch (_) {
    return normalizePrintProfile();
  }
}

function storeProfile(profile) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ printerId: profile.printerId, settings: profile.settings }));
  } catch (_) { /* optional */ }
}

/**
 * State for the 3D print panel: the print profile, the installed slicer, the
 * running slice and its result. Slicing itself happens in the main process.
 */
export function useSlicer({ forgeAPI, stlGeometry, renderRequestId, fileName, filePath, open, onStatus }) {
  const [profile, setProfile] = useState(loadStoredProfile);
  const [slicer, setSlicer] = useState(null);
  const [slice, setSlice] = useState(IDLE);
  const [layer, setLayer] = useState(1);
  const [showModel, setShowModel] = useState(false);
  const [savedName, setSavedName] = useState(null);
  const runRef = useRef(0);

  const detect = useCallback(async (refresh = false) => {
    if (!forgeAPI.detectSlicer) return;
    try {
      setSlicer(await forgeAPI.detectSlicer({ refresh }));
    } catch (error) {
      setSlicer({ found: false, message: error.message });
    }
  }, [forgeAPI]);

  useEffect(() => { if (open && !slicer) detect(); }, [detect, open, slicer]);

  useEffect(() => forgeAPI.onSliceProgress?.((progress) => {
    setSlice((current) => (current.status === 'slicing' ? { ...current, progress } : current));
  }), [forgeAPI]);

  // A new build makes the layers on screen describe a different model.
  useEffect(() => {
    runRef.current += 1;
    forgeAPI.cancelSlice?.();
    setSavedName(null);
    setSlice((current) => (current.status === 'idle' ? current : { ...IDLE, stale: Boolean(current.result) || current.status === 'slicing' }));
  }, [forgeAPI, stlGeometry]);

  const updateSettings = useCallback((patch) => {
    setProfile((current) => {
      const next = normalizePrintProfile({ printerId: current.printerId, settings: { ...current.settings, ...patch } });
      storeProfile(next);
      return next;
    });
  }, []);

  const selectPrinter = useCallback((printerId) => {
    const next = normalizePrintProfile({ printerId, settings: defaultSettingsFor(printerId) });
    storeProfile(next);
    setProfile(next);
    setSlice((current) => (current.result ? { ...IDLE, stale: true } : current));
  }, []);

  const runSlice = useCallback(async () => {
    if (!stlGeometry) return;
    const run = runRef.current + 1;
    runRef.current = run;
    setSavedName(null);
    setSlice({ ...IDLE, status: 'slicing' });
    let response;
    try {
      response = await forgeAPI.sliceModel({ requestId: renderRequestId || null, profile });
    } catch (error) {
      response = { error: error.message };
    }
    if (runRef.current !== run) return;
    if (response?.ok) {
      setSlice({ ...IDLE, status: 'done', result: response });
      setLayer(response.stats.layerCount || 1);
      onStatus?.(`Sliced ${fileName}: ${response.stats.layerCount} layers${response.stats.printTime ? `, about ${response.stats.printTime}` : ''}`);
    } else if (response?.cancelled) {
      setSlice(IDLE);
      onStatus?.('Slicing cancelled');
    } else {
      setSlice({ ...IDLE, status: 'error', error: response?.error || 'Slicing failed.' });
      if (response?.notFound) detect(true);
      onStatus?.(`Slicing failed: ${(response?.error || 'unknown error').split('\n')[0]}`);
    }
  }, [detect, fileName, forgeAPI, onStatus, profile, renderRequestId, stlGeometry]);

  const cancel = useCallback(() => { forgeAPI.cancelSlice?.(); }, [forgeAPI]);

  const saveGcode = useCallback(async () => {
    try {
      const saved = await forgeAPI.saveSlicedGcode({ suggestedName: `${fileName.replace(/\.scad$/i, '')}.gcode`, sourcePath: filePath || null });
      if (!saved) return;
      setSavedName(saved.name);
      onStatus?.(`Saved print G-code as ${saved.name}`);
    } catch (error) {
      onStatus?.(`Saving G-code failed: ${error.message}`);
    }
  }, [fileName, filePath, forgeAPI, onStatus]);

  const openInSlicer = useCallback(async () => {
    const response = await forgeAPI.openInSlicer({ requestId: renderRequestId || null }).catch((error) => ({ error: error.message }));
    onStatus?.(response?.ok ? `Opened ${fileName.replace(/\.scad$/i, '')}.stl in PrusaSlicer` : `Could not open PrusaSlicer: ${(response?.error || 'unknown error').split('\n')[0]}`);
  }, [fileName, forgeAPI, onStatus, renderRequestId]);

  const bed = useMemo(() => printBedFor(profile), [profile]);
  const toolpath = slice.result?.toolpath || null;
  const preview = useMemo(
    () => (open && toolpath ? { toolpath, bedCenter: slice.result.bedCenter, layer, showModel } : null),
    [layer, open, showModel, slice.result, toolpath],
  );

  return {
    bed: open ? bed : null,
    cancel,
    detect,
    layer,
    openInSlicer,
    preview,
    profile,
    revealSaved: () => forgeAPI.revealSavedGcode?.(),
    runSlice,
    saveGcode,
    savedName,
    selectPrinter,
    setLayer,
    setShowModel,
    showModel,
    slice,
    slicer,
    updateSettings,
  };
}
