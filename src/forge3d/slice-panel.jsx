import { useState } from 'react';
import { ADHESION_OPTIONS, PRINTERS, formatDuration } from './print-profile.js';
import { listFeatureTypes } from './slice-preview.js';

export const SLICE_PANEL_WIDTH = 280;
const SLICER_URL = 'https://www.prusa3d.com/page/prusaslicer_424/';

const NUMBER_FIELDS = [
  ['layerHeightMm', 'Layer height', 'mm', 0.04],
  ['perimeters', 'Walls', '', 1],
  ['infillPercent', 'Infill', '%', 5],
  ['nozzleTempC', 'Nozzle', '°C', 5],
  ['bedTempC', 'Bed', '°C', 5],
  ['printSpeed', 'Speed', 'mm/s', 5],
];

function Stat({ colors, label, value }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: '9.5px', fontWeight: 700, letterSpacing: '0.6px', textTransform: 'uppercase', color: colors.textFaint }}>{label}</div>
      <div style={{ fontSize: '13px', fontWeight: 700, color: colors.textSoft, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  );
}

/** Floating print panel + right-edge vertical layer scrubber over the viewport. */
export default function SlicePanel({ colors, hasModel, isQuickRender, onClose, onOpenUrl, slicerState }) {
  const [settingsCollapsed, setSettingsCollapsed] = useState(false);
  const {
    cancel, detect, layer, openInSlicer, profile, revealSaved, runSlice, saveGcode, savedName,
    selectPrinter, setLayer, setShowModel, showModel, slice, slicer, updateSettings,
  } = slicerState;
  const { settings, printer } = profile;
  const slicing = slice.status === 'slicing';
  const result = slice.result;
  const stats = result?.stats;
  const layerCount = stats?.layerCount || 0;
  const clampedLayer = Math.min(layerCount || 1, Math.max(1, layer));
  const layerZ = result?.toolpath?.layerZ?.[clampedLayer - 1];
  const slicerMissing = slicer && !slicer.found;

  const inputStyle = {
    width: '72px',
    background: colors.bgDarker,
    border: `1px solid ${colors.border}`,
    color: colors.textSoft,
    borderRadius: '6px',
    padding: '4px 6px',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
  };
  const rowStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '12px', color: colors.text };
  const buttonStyle = (primary, disabled) => ({
    background: primary ? colors.accent : colors.bgDarker,
    color: primary ? (colors.accentFg || '#120e0c') : colors.textSoft,
    border: `1px solid ${primary ? colors.accent : colors.border}`,
    borderRadius: '6px',
    padding: '6px 12px',
    fontSize: '12px',
    fontWeight: 700,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
  });
  const noteStyle = { fontSize: '11px', lineHeight: 1.45, color: colors.textMuted };

  const panelRightOffset = result && layerCount > 0 ? '56px' : '14px';

  return (
    <>
      {/* Sleek right-edge vertical layer scrubber once sliced */}
      {result && layerCount > 0 && (
        <div className="f-layer-scrubber" aria-label="Layer scrubber">
          <span style={{ fontSize: '9.5px', fontWeight: 700, color: colors.textFaint, fontVariantNumeric: 'tabular-nums' }}>{layerCount}</span>
          <input
            type="range"
            min={1}
            max={Math.max(1, layerCount)}
            step={1}
            value={clampedLayer}
            onChange={(event) => setLayer(Number(event.target.value))}
            aria-label="Visible layers"
            title={`Layer ${clampedLayer} of ${layerCount}${Number.isFinite(layerZ) ? ` (${layerZ.toFixed(2)} mm)` : ''}`}
          />
          <span style={{ fontSize: '10px', fontWeight: 800, color: colors.accent, fontVariantNumeric: 'tabular-nums' }}>{clampedLayer}</span>
        </div>
      )}

      <div
        data-slice-panel
        style={{
          position: 'fixed',
          top: '94px',
          right: panelRightOffset,
          width: `${SLICE_PANEL_WIDTH}px`,
          boxSizing: 'border-box',
          maxHeight: 'calc(100vh - 140px)',
          overflowY: 'auto',
          zIndex: 40,
          background: colors.surfaceOverlay,
          border: `1px solid ${colors.border}`,
          borderRadius: '11px',
          padding: '12px 14px',
          boxShadow: colors.viewportAppearanceShadow,
          display: 'flex',
          flexDirection: 'column',
          gap: '9px',
          backdropFilter: 'blur(12px)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ fontSize: '13px', fontWeight: 700, color: colors.textSoft }}>3D Print</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {result && (
              <button
                type="button"
                onClick={() => setSettingsCollapsed((v) => !v)}
                style={{
                  background: colors.bgDarker,
                  border: `1px solid ${colors.border}`,
                  borderRadius: '5px',
                  color: colors.textMuted,
                  cursor: 'pointer',
                  fontSize: '10.5px',
                  fontWeight: 700,
                  padding: '2px 7px',
                }}
              >
                {settingsCollapsed ? 'Settings' : 'Compact'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Close and hide the layers"
              style={{ background: 'none', border: 'none', color: colors.textMuted, cursor: 'pointer', fontSize: '16px', lineHeight: 1 }}
            >
              ×
            </button>
          </div>
        </div>

        <div style={noteStyle}>
          {!slicer && 'Looking for PrusaSlicer…'}
          {slicer?.found && `PrusaSlicer${slicer.version ? ` ${slicer.version}` : ''} · ${printer.bedWidthMm}×${printer.bedDepthMm}×${printer.maxHeightMm} mm`}
          {slicerMissing && (
            <>
              <span style={{ color: colors.warn, fontWeight: 700 }}>PrusaSlicer not found. </span>
              Forge3D runs the slicer you install.{' '}
              <button type="button" onClick={() => onOpenUrl?.(SLICER_URL)} style={{ background: 'none', border: 'none', padding: 0, color: colors.accent, cursor: 'pointer', fontSize: '11px', fontWeight: 700 }}>Get PrusaSlicer</button>
              {' · '}
              <button type="button" onClick={() => detect(true)} style={{ background: 'none', border: 'none', padding: 0, color: colors.accent, cursor: 'pointer', fontSize: '11px', fontWeight: 700 }}>Check again</button>
            </>
          )}
        </div>

        {!settingsCollapsed && (
          <>
            <label style={rowStyle}>
              <span>Printer</span>
              <select value={profile.printerId} disabled={slicing} onChange={(event) => selectPrinter(event.target.value)} style={{ ...inputStyle, width: '164px' }}>
                {PRINTERS.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select>
            </label>

            {NUMBER_FIELDS.map(([key, label, unit, step]) => (
              <label key={key} style={rowStyle}>
                <span>{label}{unit ? <span style={{ color: colors.textFaint }}> ({unit})</span> : null}</span>
                <input type="number" step={step} value={settings[key]} disabled={slicing} onChange={(event) => updateSettings({ [key]: event.target.value })} style={inputStyle} />
              </label>
            ))}
            <label style={rowStyle}>
              <span>Bed adhesion</span>
              <select value={settings.adhesion} disabled={slicing} onChange={(event) => updateSettings({ adhesion: event.target.value })} style={inputStyle}>
                {ADHESION_OPTIONS.map((option) => <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>)}
              </select>
            </label>
            <label style={{ ...rowStyle, justifyContent: 'flex-start', cursor: 'pointer' }}>
              <input type="checkbox" checked={settings.supports} disabled={slicing} onChange={(event) => updateSettings({ supports: event.target.checked })} style={{ accentColor: colors.accent }} />
              <span>Supports</span>
            </label>
          </>
        )}

        {isQuickRender && hasModel && (
          <div style={{ ...noteStyle, color: colors.warn }}>Quick render active — switch to Final before printing.</div>
        )}
        {!hasModel && <div style={noteStyle}>Build the model first.</div>}
        {slice.stale && slice.status === 'idle' && <div style={{ ...noteStyle, color: colors.warn }}>Model or printer changed. Slice again.</div>}

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {slicing ? (
            <>
              <button type="button" onClick={cancel} style={buttonStyle(false, false)}>Cancel</button>
              <span style={noteStyle}>{slice.progress ? `${slice.progress.percent}% ${slice.progress.label}` : 'Starting PrusaSlicer…'}</span>
            </>
          ) : (
            <>
              <button type="button" onClick={runSlice} disabled={!hasModel || !slicer?.found} style={buttonStyle(true, !hasModel || !slicer?.found)}>{result ? 'Slice again' : 'Slice'}</button>
              <button type="button" onClick={openInSlicer} disabled={!hasModel || !slicer?.found} title="Open this model in PrusaSlicer" style={buttonStyle(false, !hasModel || !slicer?.found)}>Open in PrusaSlicer</button>
            </>
          )}
        </div>

        {slice.status === 'error' && (
          <div style={{ ...noteStyle, color: colors.error, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{slice.error}</div>
        )}

        {result && (
          <>
            <div style={{ height: '1px', background: colors.border }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '12px' }}>
              <Stat colors={colors} label="Time" value={formatDuration(stats.printTimeSeconds) || stats.printTime || '—'} />
              <Stat colors={colors} label="Filament" value={Number.isFinite(stats.filamentMm) ? `${(stats.filamentMm / 1000).toFixed(2)} m${Number.isFinite(stats.filamentGrams) && stats.filamentGrams > 0 ? ` · ${stats.filamentGrams.toFixed(1)} g` : ''}` : '—'} />
              <Stat colors={colors} label="Layers" value={layerCount} />
            </div>
            {result.warnings?.map((warning) => (
              <div key={warning} style={{ ...noteStyle, color: colors.warn }}>{warning}</div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
              <span>Layer {clampedLayer} / {layerCount}</span>
              {Number.isFinite(layerZ) && <span style={{ color: colors.textFaint }}>{layerZ.toFixed(2)} mm</span>}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
              {listFeatureTypes(result.toolpath).map((feature) => (
                <span key={feature.name} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: colors.textMuted }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: feature.color }} />{feature.name}
                </span>
              ))}
            </div>
            <label style={{ ...rowStyle, justifyContent: 'flex-start', cursor: 'pointer' }}>
              <input type="checkbox" checked={showModel} onChange={(event) => setShowModel(event.target.checked)} style={{ accentColor: colors.accent }} />
              <span>Show solid model</span>
            </label>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="button" onClick={saveGcode} style={buttonStyle(true, false)}>Save G-code</button>
              {savedName && (
                <button type="button" onClick={revealSaved} style={buttonStyle(false, false)}>Show {savedName}</button>
              )}
            </div>
            <div style={noteStyle}>Verify the first layer on your printer before leaving unattended.</div>
          </>
        )}
      </div>
    </>
  );
}
