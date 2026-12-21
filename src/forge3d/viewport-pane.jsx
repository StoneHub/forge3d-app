import { useEffect, useState } from 'react';
import Icons from './icons.jsx';
import {
  BACKGROUND_PRESETS,
  DEFAULT_RENDER_APPEARANCE,
  MATERIAL_SWATCHES,
  RENDER_APPEARANCE_CONTROLS,
  getViewportBackgroundGradient,
  normalizeRenderAppearance,
} from './render-appearance.js';

export default function ViewportPane({
  activeModifyTool = null,
  assemblyPartCount = 0,
  buildElapsedMs = 0,
  buildStatusText = '',
  building = false,
  canvasRef,
  colors,
  minViewportWidth,
  mode = 'design',
  measurement,
  onToggleMeasure,
  canMeasure = false,
  holeTool = false,
  holePick,
  holeDiameter,
  onHoleDiameterChange,
  holePreview,
  holeError,
  holeBusy = false,
  modifyError = '',
  onApplyHole,
  onApplyMerge,
  onApplySplit,
  onApplySubtract,
  onApplyIntersect,
  onCancelModify,
  onOpenModifyTool,
  onSwapPrimary,
  selectedPart = null,
  selectedParts = [],
  splitState = null,
  splitPreview = null,
  onSplitStateChange,
  onCaptureRender,
  onResetView,
  setViewSettings,
  viewSettings,
}) {
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [modifyMenuOpen, setModifyMenuOpen] = useState(false);

  useEffect(() => {
    setModifyMenuOpen(false);
  }, [mode, activeModifyTool]);

  const appearance = normalizeRenderAppearance(viewSettings.appearance);
  const viewportBackground = getViewportBackgroundGradient(colors, appearance.background);
  const effectiveModifyTool = activeModifyTool || (holeTool ? 'hole' : null);
  const surfacePickActive = effectiveModifyTool === 'hole'
    || (effectiveModifyTool === 'split' && splitState?.mode === 'face');

  const buttonStyle = (active) => ({
    background: active ? `${colors.accent}33` : `${colors.bgDarker}cc`,
    border: `1px solid ${active ? colors.accent : colors.border}`,
    color: active ? colors.accent : colors.textMuted,
    padding: '7px 10px',
    minHeight: '32px',
    borderRadius: '5px',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '5px',
    fontSize: '11px',
    fontWeight: 700,
    backdropFilter: 'blur(8px)',
  });

  const primaryActionStyle = (disabled) => ({
    background: disabled ? `${colors.accent}33` : colors.accent,
    border: `1px solid ${disabled ? colors.border : colors.accent}`,
    color: disabled ? colors.textFaint : (colors.accentFg || '#120e0c'),
    padding: '6px 12px',
    minHeight: '30px',
    borderRadius: '6px',
    cursor: disabled ? 'not-allowed' : 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontSize: '11px',
    fontWeight: 800,
    opacity: disabled ? 0.55 : 1,
  });

  const segOptionStyle = (active) => ({
    border: `1px solid ${active ? colors.accent : 'transparent'}`,
    background: active ? colors.accent : 'transparent',
    color: active ? (colors.accentFg || '#120e0c') : colors.textMuted,
    padding: '4px 7px',
    minHeight: '26px',
    borderRadius: '5px',
    fontSize: '11px',
    fontWeight: 800,
    cursor: 'pointer',
  });

  const formatElapsed = (ms) => {
    const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes > 0
      ? `${minutes}m ${String(seconds).padStart(2, '0')}s`
      : `${seconds}s`;
  };
  const updateAppearance = (patch) => {
    setViewSettings((settings) => ({
      ...settings,
      appearance: normalizeRenderAppearance({ ...settings.appearance, ...patch }),
    }));
  };
  const labelStyle = {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '12px',
    color: colors.textMuted,
    fontSize: '11px',
    fontWeight: 800,
  };
  const rangeStyle = {
    width: '100%',
    accentColor: colors.accent,
  };
  const presetButtonStyle = (active) => ({
    border: `1px solid ${active ? colors.accent : colors.border}`,
    background: active ? `${colors.accent}22` : colors.bgDarker,
    color: active ? colors.accent : colors.textMuted,
    borderRadius: '7px',
    padding: '6px 8px',
    fontSize: '11px',
    fontWeight: 800,
    cursor: 'pointer',
  });

  const hasUnlockedTarget = mode === 'assembly'
    ? Boolean(selectedPart && !selectedPart.locked)
    : canMeasure;
  const canRunSingleTarget = mode === 'assembly' ? assemblyPartCount >= 1 : canMeasure;
  const canRunMultiTarget = mode === 'assembly' ? assemblyPartCount >= 2 : assemblyPartCount >= 2;

  const modifyItems = [
    {
      id: 'hole',
      label: 'Hole',
      icon: Icons.Hole,
      disabled: !canRunSingleTarget || building || holeBusy,
      title: !canRunSingleTarget
        ? 'Add or render a part before placing a hole'
        : mode === 'assembly'
          ? 'Cut a round through-hole on a picked surface'
          : 'Open Assembly to place a round through-hole',
    },
    {
      id: 'merge',
      label: 'Merge',
      icon: Icons.Union,
      disabled: !canRunMultiTarget || building || holeBusy,
      title: !canRunMultiTarget
        ? 'Add at least 2 parts in Assembly to merge'
        : 'Combine 2 or more parts into one solid',
    },
    {
      id: 'split',
      label: 'Split',
      icon: Icons.Split,
      disabled: !canRunSingleTarget || (mode === 'assembly' && !hasUnlockedTarget) || building || holeBusy,
      title: !canRunSingleTarget
        ? 'Add or render a part to split'
        : (mode === 'assembly' && selectedPart?.locked)
          ? `Unlock ${selectedPart.name} before splitting`
          : (mode === 'assembly' && !selectedPart)
            ? 'Select a part to split'
            : 'Slice a part with a cutting plane',
    },
    { divider: true },
    {
      id: 'subtract',
      label: 'Subtract',
      icon: Icons.Subtract,
      disabled: !canRunMultiTarget || building || holeBusy,
      title: !canRunMultiTarget
        ? 'Add at least 2 parts in Assembly to subtract'
        : 'Cut secondary parts out of the primary part',
    },
    {
      id: 'intersect',
      label: 'Intersect',
      icon: Icons.Intersect,
      disabled: !canRunMultiTarget || building || holeBusy,
      title: !canRunMultiTarget
        ? 'Add at least 2 parts in Assembly to intersect'
        : 'Keep only the overlapping volume of selected parts',
    },
  ];

  const primaryName = selectedParts[0]?.name || selectedPart?.name || 'None';
  const secondaryCount = Math.max(selectedParts.length - 1, 0);
  const splitRangeMin = splitPreview?.offsetRange?.min ?? -50;
  const splitRangeMax = splitPreview?.offsetRange?.max ?? 50;
  const splitSpan = Math.max(splitRangeMax - splitRangeMin, 1);
  const splitStep = splitSpan <= 20 ? 0.1 : splitSpan <= 200 ? 0.5 : 1;

  return (
    <div style={{ flex: 1, minWidth: minViewportWidth, display: 'flex', flexDirection: 'column', position: 'relative', background: viewportBackground }}>
      <style>{`
        @keyframes forge-loader-rotate {
          0% { transform: rotateX(18deg) rotateY(0deg) rotateZ(0deg) scale(0.96); }
          50% { transform: rotateX(28deg) rotateY(180deg) rotateZ(8deg) scale(1.03); }
          100% { transform: rotateX(18deg) rotateY(360deg) rotateZ(0deg) scale(0.96); }
        }
        @keyframes forge-loader-pulse {
          0%, 100% { opacity: 0.32; transform: scale(0.92); }
          50% { opacity: 0.72; transform: scale(1.08); }
        }
        @keyframes forge-loader-drift {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-8px); }
        }
      `}</style>
      <div style={{ position: 'absolute', top: '10px', left: '10px', right: '10px', zIndex: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', pointerEvents: 'none' }}>
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', pointerEvents: 'auto' }}>
          <button
            title={canMeasure ? 'Measure between two surface points' : 'Render or add a visible part to measure'}
            aria-pressed={!!measurement?.enabled}
            disabled={!canMeasure || building || holeBusy}
            onClick={() => { setModifyMenuOpen(false); setViewMenuOpen(false); onToggleMeasure?.(); }}
            style={buttonStyle(measurement?.enabled)}
          >
            <Icons.Ruler /> Measure
          </button>
          <button
            title={canMeasure ? 'Modify part geometry' : 'Render or add a part to modify'}
            aria-expanded={modifyMenuOpen}
            aria-controls="viewport-modify-options"
            disabled={!canMeasure || building}
            onClick={() => {
              setModifyMenuOpen((open) => !open);
              setViewMenuOpen(false);
              setAppearanceOpen(false);
            }}
            style={buttonStyle(modifyMenuOpen || Boolean(effectiveModifyTool))}
          >
            <Icons.Modify /> Modify ▾
          </button>
          <button
            title="View options"
            aria-expanded={viewMenuOpen}
            aria-controls="viewport-view-options"
            onClick={() => {
              setViewMenuOpen((open) => !open);
              setModifyMenuOpen(false);
              setAppearanceOpen(false);
            }}
            style={buttonStyle(viewMenuOpen)}
          >
            <Icons.Eye /> View ▾
          </button>
        </div>
        {onResetView && (
          <div style={{ display: 'flex', gap: '4px', pointerEvents: 'auto' }}>
            <button type="button" title="Reset and fit camera view" onClick={onResetView} style={buttonStyle(false)}><Icons.ResetView /> Reset View</button>
          </div>
        )}
      </div>

      {modifyMenuOpen && (
        <div
          id="viewport-modify-options"
          role="menu"
          aria-label="Modify tools"
          onKeyDown={(event) => { if (event.key === 'Escape') setModifyMenuOpen(false); }}
          style={{
            position: 'absolute',
            top: '50px',
            left: '96px',
            zIndex: 13,
            width: '164px',
            padding: '6px',
            borderRadius: '9px',
            border: `1px solid ${colors.borderHover || colors.border}`,
            background: colors.surfaceOverlay || colors.bg,
            boxShadow: colors.viewportAppearanceShadow,
            backdropFilter: 'blur(12px)',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          }}
        >
          {modifyItems.map((item, index) => {
            if (item.divider) {
              return <div key={`divider-${index}`} style={{ height: '1px', background: colors.border, margin: '4px 6px' }} />;
            }
            const Icon = item.icon;
            const active = effectiveModifyTool === item.id;
            return (
              <button
                key={item.id}
                role="menuitem"
                type="button"
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  setModifyMenuOpen(false);
                  onOpenModifyTool?.(item.id);
                }}
                style={{
                  border: `1px solid ${active ? `${colors.accent}66` : 'transparent'}`,
                  background: active ? `${colors.accent}22` : 'transparent',
                  color: item.disabled ? colors.textFaint : active ? colors.accent : colors.textSoft,
                  opacity: item.disabled ? 0.5 : 1,
                  borderRadius: '6px',
                  padding: '7px 10px',
                  minHeight: '30px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: item.disabled ? 'not-allowed' : 'pointer',
                  textAlign: 'left',
                }}
              >
                <span style={{ display: 'inline-flex', width: '16px', justifyContent: 'center', flexShrink: 0 }}>
                  <Icon />
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {viewMenuOpen && (
        <div id="viewport-view-options" role="group" aria-label="View options" onKeyDown={(event) => { if (event.key === 'Escape') setViewMenuOpen(false); }} style={{ position: 'absolute', top: '50px', left: '10px', zIndex: 12, width: '220px', padding: '10px', borderRadius: '9px', border: `1px solid ${colors.border}`, background: colors.surfaceOverlay || colors.bg, boxShadow: colors.viewportAppearanceShadow, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
          {[
            { key: 'grid', label: 'Grid' }, { key: 'axes', label: 'Axes' },
            { key: 'wireframe', label: 'Edges' }, { key: 'dimensions', label: 'Dimensions' },
          ].map(({ key, label }) => <button key={key} aria-pressed={!!viewSettings[key]} onClick={() => setViewSettings((settings) => ({ ...settings, [key]: !settings[key] }))} style={buttonStyle(viewSettings[key])}>{label}</button>)}
          <button onClick={() => { setAppearanceOpen(true); setViewMenuOpen(false); }} style={{ ...buttonStyle(false), gridColumn: '1 / -1' }}><Icons.Sliders /> Appearance</button>
          <button onClick={() => { onCaptureRender?.(); setViewMenuOpen(false); }} style={{ ...buttonStyle(false), gridColumn: '1 / -1' }}><Icons.Camera /> Capture render</button>
        </div>
      )}

      {(measurement?.enabled || effectiveModifyTool) && (
        <div style={{ position: 'absolute', bottom: '12px', left: '12px', right: '12px', zIndex: 11, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <div
            data-testid="viewport-operation-panel"
            style={{
              pointerEvents: 'auto',
              maxWidth: '100%',
              background: colors.surfaceOverlay || colors.bg,
              border: `1px solid ${colors.borderHover || colors.border}`,
              borderRadius: '9px',
              boxShadow: colors.viewportHudShadow,
              backdropFilter: 'blur(10px)',
              padding: '8px 12px',
              color: colors.textSoft,
              fontSize: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            {measurement?.enabled ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span role="status" style={{ fontSize: '18px', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{measurement.distance != null ? `${measurement.distance.toFixed(2)} mm` : measurement.points.length === 1 ? 'Pick second point' : 'Pick first point'}</span>
                <button onClick={onToggleMeasure} style={buttonStyle(false)}>Done</button>
              </div>
            ) : effectiveModifyTool === 'hole' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800 }}>Hole</span>
                  <span style={{ color: colors.textMuted }}>{holePick ? 'Through-hole' : 'Pick a surface'}</span>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    Ø
                    <input
                      aria-label="Hole diameter (mm)"
                      type="number"
                      min="0.01"
                      max="10000"
                      step="0.1"
                      disabled={holeBusy}
                      value={holeDiameter}
                      onChange={(event) => onHoleDiameterChange?.(Number(event.target.value))}
                      style={{ width: '65px', color: colors.textSoft, background: colors.bgDarker, border: `1px solid ${colors.border}`, padding: '5px', borderRadius: '5px' }}
                    />
                    mm
                  </label>
                  <button
                    disabled={!holePreview || holeBusy}
                    title={!holePick ? 'Pick a surface on a part first' : 'Apply through-hole'}
                    onClick={onApplyHole}
                    style={primaryActionStyle(!holePreview || holeBusy)}
                  >
                    {holeBusy ? 'Cutting…' : 'Apply'}
                  </button>
                  <button onClick={onCancelModify} style={buttonStyle(false)}>Cancel</button>
                </div>
                {holeError && <span role="alert" style={{ color: colors.error, fontSize: '11px' }}>{holeError}</span>}
                {holePick && !holePreview && <span role="alert" style={{ color: colors.warn, fontSize: '11px' }}>Enter a diameter greater than 0 and at most 10000 mm.</span>}
                {holePreview && (
                  <details>
                    <summary style={{ cursor: 'pointer', fontSize: '11px', color: colors.textMuted }}>OpenSCAD cutter</summary>
                    <textarea aria-label="OpenSCAD cutter" readOnly value={holePreview.scad} style={{ width: '100%', height: '140px', boxSizing: 'border-box', marginTop: '6px', background: colors.bgDarker, color: colors.textSoft, border: `1px solid ${colors.border}`, fontFamily: 'monospace', fontSize: '11px' }} />
                  </details>
                )}
              </>
            ) : effectiveModifyTool === 'merge' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800 }}>Merge</span>
                  <span
                    style={{
                      background: colors.bgDarker,
                      border: `1px solid ${colors.border}`,
                      borderRadius: '6px',
                      padding: '4px 8px',
                      fontSize: '11px',
                      color: colors.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    {selectedParts.length >= 2
                      ? `${selectedParts.length} selected · Primary: ${primaryName}`
                      : `${selectedParts.length} selected · Pick 2+ parts`}
                  </span>
                  <button
                    disabled={selectedParts.length < 2 || holeBusy}
                    title={selectedParts.length < 2 ? 'Select at least 2 parts to merge' : 'Merge selected parts into one solid'}
                    onClick={onApplyMerge}
                    style={primaryActionStyle(selectedParts.length < 2 || holeBusy)}
                  >
                    {holeBusy ? 'Merging…' : 'Apply'}
                  </button>
                  <button onClick={onCancelModify} style={buttonStyle(false)}>Cancel</button>
                </div>
                {modifyError && <span role="alert" style={{ color: colors.error, fontSize: '11px' }}>{modifyError}</span>}
              </>
            ) : effectiveModifyTool === 'split' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800 }}>Split</span>
                  <div role="group" aria-label="Split plane axis" style={{ display: 'inline-flex', gap: '2px', padding: '2px', borderRadius: '6px', background: colors.bgDarker, border: `1px solid ${colors.border}` }}>
                    {[
                      { id: 'x', label: 'X' },
                      { id: 'y', label: 'Y' },
                      { id: 'z', label: 'Z' },
                      { id: 'face', label: 'Face' },
                    ].map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        disabled={holeBusy}
                        aria-pressed={splitState?.mode === id}
                        onClick={() => onSplitStateChange?.({ mode: id, offset: 0, ...(id !== 'face' ? { facePick: null } : {}) })}
                        style={segOptionStyle(splitState?.mode === id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {splitState?.mode === 'face' && !splitState?.facePick ? (
                    <span style={{ color: colors.textMuted, fontSize: '11px', fontWeight: 700 }}>Pick a surface</span>
                  ) : (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <input
                        aria-label="Split offset slider"
                        type="range"
                        disabled={holeBusy || !splitPreview}
                        min={splitRangeMin}
                        max={splitRangeMax}
                        step={splitStep}
                        value={Number.isFinite(splitState?.offset) ? splitState.offset : 0}
                        onChange={(event) => onSplitStateChange?.({ offset: Number(event.target.value) })}
                        style={{ width: '72px', accentColor: colors.accent }}
                      />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', color: colors.textMuted }}>
                        <input
                          aria-label="Split offset (mm)"
                          type="number"
                          step={splitStep}
                          disabled={holeBusy || !splitPreview}
                          value={Number.isFinite(splitState?.offset) ? splitState.offset : 0}
                          onChange={(event) => onSplitStateChange?.({ offset: Number(event.target.value) })}
                          style={{ width: '54px', color: colors.textSoft, background: colors.bgDarker, border: `1px solid ${colors.border}`, padding: '4px 5px', borderRadius: '5px', fontSize: '11px', fontWeight: 700 }}
                        />
                        mm
                      </label>
                    </div>
                  )}
                  <div role="group" aria-label="Keep halves" style={{ display: 'inline-flex', gap: '2px', padding: '2px', borderRadius: '6px', background: colors.bgDarker, border: `1px solid ${colors.border}` }}>
                    {[
                      { id: 'both', label: 'Both' },
                      { id: 'positive', label: '+' },
                      { id: 'negative', label: '−' },
                    ].map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        disabled={holeBusy}
                        aria-pressed={splitState?.keep === id}
                        onClick={() => onSplitStateChange?.({ keep: id })}
                        style={segOptionStyle(splitState?.keep === id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      disabled={!splitPreview?.canApply || holeBusy}
                      title={splitPreview?.statusMessage || (!splitPreview ? 'Pick a surface face first' : 'Split part along plane')}
                      onClick={onApplySplit}
                      style={primaryActionStyle(!splitPreview?.canApply || holeBusy)}
                    >
                      {holeBusy ? 'Splitting…' : 'Apply'}
                    </button>
                    <button onClick={onCancelModify} style={buttonStyle(false)}>Cancel</button>
                  </div>
                </div>
                {splitPreview && !splitPreview.canApply && (
                  <span role="status" style={{ color: colors.warn, fontSize: '11px' }}>{splitPreview.statusMessage}</span>
                )}
                {modifyError && <span role="alert" style={{ color: colors.error, fontSize: '11px' }}>{modifyError}</span>}
                {splitPreview?.scad && (
                  <details>
                    <summary style={{ cursor: 'pointer', fontSize: '11px', color: colors.textMuted }}>OpenSCAD cutter</summary>
                    <textarea aria-label="OpenSCAD split cutter" readOnly value={splitPreview.scad} style={{ width: '100%', height: '140px', boxSizing: 'border-box', marginTop: '6px', background: colors.bgDarker, color: colors.textSoft, border: `1px solid ${colors.border}`, fontFamily: 'monospace', fontSize: '11px' }} />
                  </details>
                )}
              </>
            ) : effectiveModifyTool === 'subtract' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800 }}>Subtract</span>
                  <span
                    style={{
                      background: colors.bgDarker,
                      border: `1px solid ${colors.border}`,
                      borderRadius: '6px',
                      padding: '4px 8px',
                      fontSize: '11px',
                      color: colors.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    {selectedParts.length >= 2
                      ? `Primary: ${primaryName} − ${secondaryCount} ${secondaryCount === 1 ? 'part' : 'parts'}`
                      : `${selectedParts.length} selected · Pick 2+ parts`}
                  </span>
                  {selectedParts.length >= 2 && onSwapPrimary && (
                    <button type="button" disabled={holeBusy} title="Swap primary base part" onClick={onSwapPrimary} style={buttonStyle(false)}>
                      Swap
                    </button>
                  )}
                  <button
                    disabled={selectedParts.length < 2 || holeBusy}
                    title={selectedParts.length < 2 ? 'Select primary base part and at least 1 cutter' : 'Subtract secondary parts from primary'}
                    onClick={onApplySubtract}
                    style={primaryActionStyle(selectedParts.length < 2 || holeBusy)}
                  >
                    {holeBusy ? 'Subtracting…' : 'Apply'}
                  </button>
                  <button onClick={onCancelModify} style={buttonStyle(false)}>Cancel</button>
                </div>
                {modifyError && <span role="alert" style={{ color: colors.error, fontSize: '11px' }}>{modifyError}</span>}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800 }}>Intersect</span>
                  <span
                    style={{
                      background: colors.bgDarker,
                      border: `1px solid ${colors.border}`,
                      borderRadius: '6px',
                      padding: '4px 8px',
                      fontSize: '11px',
                      color: colors.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    {selectedParts.length >= 2
                      ? `${selectedParts.length} selected · Primary: ${primaryName}`
                      : `${selectedParts.length} selected · Pick 2+ parts`}
                  </span>
                  <button
                    disabled={selectedParts.length < 2 || holeBusy}
                    title={selectedParts.length < 2 ? 'Select at least 2 parts to intersect' : 'Intersect selected parts'}
                    onClick={onApplyIntersect}
                    style={primaryActionStyle(selectedParts.length < 2 || holeBusy)}
                  >
                    {holeBusy ? 'Intersecting…' : 'Apply'}
                  </button>
                  <button onClick={onCancelModify} style={buttonStyle(false)}>Cancel</button>
                </div>
                {modifyError && <span role="alert" style={{ color: colors.error, fontSize: '11px' }}>{modifyError}</span>}
              </>
            )}
          </div>
        </div>
      )}

      {appearanceOpen && (
        <div
          style={{
            position: 'absolute',
            top: '50px',
            left: '10px',
            zIndex: 12,
            width: '250px',
            background: colors.surfaceOverlay || `${colors.bg}f2`,
            border: `1px solid ${colors.borderHover}`,
            borderRadius: '8px',
            boxShadow: colors.viewportAppearanceShadow,
            backdropFilter: 'blur(14px)',
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <div style={{ color: colors.textSoft, fontSize: '12px', fontWeight: 900 }}>Render look</div>
            <button
              type="button"
              onClick={() => updateAppearance(DEFAULT_RENDER_APPEARANCE)}
              style={{ border: `1px solid ${colors.border}`, background: colors.bgDarker, color: colors.textMuted, borderRadius: '7px', padding: '5px 7px', fontSize: '10px', fontWeight: 800, cursor: 'pointer' }}
            >
              Reset
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' }}>
            {BACKGROUND_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => updateAppearance({ background: preset.id })}
                style={presetButtonStyle(appearance.background === preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '7px', alignItems: 'center' }}>
            {MATERIAL_SWATCHES.map((swatch) => (
              <button
                key={swatch.id}
                type="button"
                title={swatch.label}
                onClick={() => updateAppearance({ material: swatch.id })}
                style={{
                  width: '28px',
                  height: '28px',
                  borderRadius: '999px',
                  border: `2px solid ${appearance.material === swatch.id ? colors.accent : colors.border}`,
                  background: swatch.color,
                  cursor: 'pointer',
                  boxShadow: appearance.material === swatch.id ? `0 0 0 2px ${colors.accent}22` : 'none',
                }}
              />
            ))}
          </div>

          {RENDER_APPEARANCE_CONTROLS.map((control) => (
            <label key={control.key} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={labelStyle}>
                <span>{control.label}</span>
                <span>{Math.round(appearance[control.key] * 100)}%</span>
              </span>
              <input
                type="range"
                min={control.min}
                max={control.max}
                step={control.step}
                value={appearance[control.key]}
                onChange={(event) => updateAppearance({ [control.key]: Number(event.target.value) })}
                style={rangeStyle}
              />
            </label>
          ))}
        </div>
      )}


      {building && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 9,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            background: colors.viewportBuildingOverlay,
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '220px',
              height: '220px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              animation: 'forge-loader-drift 2.6s ease-in-out infinite',
            }}
          >
            <div
              style={{
                position: 'absolute',
                width: '140px',
                height: '140px',
                borderRadius: '50%',
                background: `radial-gradient(circle, ${colors.accent}3d, transparent 68%)`,
                animation: 'forge-loader-pulse 1.9s ease-in-out infinite',
                filter: 'blur(2px)',
              }}
            />
            <div
              style={{
                position: 'relative',
                width: '108px',
                height: '108px',
                transformStyle: 'preserve-3d',
                animation: 'forge-loader-rotate 2.8s linear infinite',
              }}
            >
              {[
                { transform: 'translateZ(34px)' },
                { transform: 'translateZ(-34px)' },
                { transform: 'rotateY(90deg) translateZ(34px)' },
                { transform: 'rotateY(90deg) translateZ(-34px)' },
                { transform: 'rotateX(90deg) translateZ(34px)' },
                { transform: 'rotateX(90deg) translateZ(-34px)' },
              ].map((face, index) => (
                <div
                  key={index}
                  style={{
                    position: 'absolute',
                    inset: '18px',
                    border: `2px solid ${index % 2 === 0 ? colors.accent : colors.textSoft}`,
                    background: index % 2 === 0 ? `${colors.accent}12` : 'transparent',
                    boxShadow: index % 2 === 0 ? `0 0 18px ${colors.accent}22 inset` : 'none',
                    ...face,
                  }}
                />
              ))}
            </div>
            <div
              style={{
                position: 'absolute',
                bottom: '-8px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '4px',
                textAlign: 'center',
              }}
            >
              <div style={{ color: colors.textSoft, fontSize: '13px', fontWeight: 800, letterSpacing: '0.25px' }}>
                {buildStatusText || 'Forging geometry...'}
              </div>
              <div style={{ color: colors.textMuted, fontSize: '11px', fontWeight: 700 }}>
                {formatElapsed(buildElapsedMs)}
              </div>
            </div>
          </div>
        </div>
      )}

      <canvas
        ref={canvasRef}
        aria-label="3D model viewport"
        title={mode === 'assembly' ? 'Drag the amber handle to move; drag the ring to rotate. Right-drag to pan.' : 'Drag to orbit; right-drag to pan; scroll to zoom.'}
        data-feature="3D viewport"
        style={{ width: '100%', height: '100%', display: 'block', cursor: measurement?.enabled || surfacePickActive ? 'crosshair' : 'auto' }}
      />
    </div>
  );
}
