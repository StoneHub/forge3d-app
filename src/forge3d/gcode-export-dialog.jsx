import { useEffect, useState } from 'react';
import { DEFAULT_GCODE_SETTINGS } from './gcode-export.js';

const STORAGE_KEY = 'forge3d.gcodeSettings.v1';

const NUMBER_FIELDS = [
  ['toolDiameterMm', 'Tool diameter', 'mm', 0.001],
  ['stepDownMm', 'Step-down', 'mm', 0.1],
  ['stepOverPercent', 'Stepover', '% of tool', 1],
  ['feedRateMmMin', 'Feed rate', 'mm/min', 10],
  ['plungeRateMmMin', 'Plunge rate', 'mm/min', 10],
  ['spindleRpm', 'Spindle speed (S)', 'rpm', 100],
  ['safeZMm', 'Safe Z', 'mm above stock', 0.5],
  ['throughOvercutMm', 'Cut-through overcut', 'mm', 0.1],
  ['tabsPerLoop', 'Tabs per cut', 'count', 1],
  ['tabWidthMm', 'Tab width', 'mm', 0.5],
  ['tabHeightMm', 'Tab height', 'mm', 0.1],
];

export function loadGcodeSettings() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    return { ...DEFAULT_GCODE_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
  } catch (_) {
    return { ...DEFAULT_GCODE_SETTINGS };
  }
}

function storeGcodeSettings(settings) {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (_) { /* optional */ }
}

export default function GcodeExportDialog({ colors, open, onClose, onExport }) {
  const [settings, setSettings] = useState(loadGcodeSettings);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => { if (open) setResult(null); }, [open]);
  if (!open) return null;

  const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));
  const inputStyle = {
    width: '96px', background: colors.bgDarker, border: `1px solid ${colors.border}`, color: colors.textSoft,
    borderRadius: '6px', padding: '4px 6px', fontSize: '12px',
  };
  const labelStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', fontSize: '12px', color: colors.text };
  const buttonStyle = (primary) => ({
    background: primary ? colors.accent : 'none', color: primary ? '#111' : colors.textSoft,
    border: `1px solid ${primary ? colors.accent : colors.border}`, borderRadius: '6px', padding: '6px 14px',
    fontSize: '12px', fontWeight: 700, cursor: busy ? 'wait' : 'pointer',
  });

  const runExport = async () => {
    const numeric = { ...settings };
    for (const [key] of NUMBER_FIELDS) numeric[key] = Number(settings[key]);
    storeGcodeSettings(numeric);
    setBusy(true);
    try {
      setResult(await onExport(numeric));
    } catch (error) {
      setResult({ error: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div style={{ width: '440px', maxHeight: '86vh', overflowY: 'auto', background: colors.bgPanel, border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '16px 18px', boxShadow: colors.viewportAppearanceShadow, display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ fontSize: '14px', fontWeight: 700, color: colors.textSoft }}>Export GRBL G-code</div>
        <div style={{ fontSize: '11px', color: colors.textMuted, lineHeight: 1.45 }}>
          For 2.5D parts: flat floors and vertical walls. Z0 is the top of the stock, which must be as thick as the model.
          Pockets and rabbets are cleared first, then cut-outs are cut through with holding tabs.
        </div>
        {NUMBER_FIELDS.map(([key, label, unit, step]) => (
          <label key={key} style={labelStyle}>
            <span>{label} <span style={{ color: colors.textFaint }}>({unit})</span></span>
            <input type="number" step={step} value={settings[key]} onChange={(event) => update(key, event.target.value)} style={inputStyle} />
          </label>
        ))}
        <label style={labelStyle}>
          <span>Direction</span>
          <select value={settings.direction} onChange={(event) => update('direction', event.target.value)} style={{ ...inputStyle, width: '130px' }}>
            <option value="conventional">Conventional</option>
            <option value="climb">Climb</option>
          </select>
        </label>
        <label style={labelStyle}>
          <span>X0 Y0</span>
          <select value={settings.origin} onChange={(event) => update('origin', event.target.value)} style={{ ...inputStyle, width: '130px' }}>
            <option value="bottom-left">Front-left corner</option>
            <option value="center">Centre of part</option>
            <option value="model">Model origin</option>
          </select>
        </label>
        <label style={labelStyle}>
          <span>Tabs on inside cut-outs</span>
          <input type="checkbox" checked={settings.tabsOnInnerCuts} onChange={(event) => update('tabsOnInnerCuts', event.target.checked)} />
        </label>
        <label style={labelStyle}>
          <span>Cut from the back (flip)</span>
          <input type="checkbox" checked={settings.flip} onChange={(event) => update('flip', event.target.checked)} />
        </label>
        {result?.error && (
          <div style={{ fontSize: '12px', color: colors.error, background: `${colors.error}14`, border: `1px solid ${colors.error}55`, borderRadius: '8px', padding: '8px 10px' }}>{result.error}</div>
        )}
        {result?.summary && (
          <div style={{ fontSize: '12px', color: colors.text, background: `${colors.success}14`, border: `1px solid ${colors.success}55`, borderRadius: '8px', padding: '8px 10px', lineHeight: 1.5 }}>
            <div style={{ fontWeight: 700 }}>Saved {result.savedName}</div>
            <div>Stock thickness {result.summary.thicknessMm.toFixed(2)} mm, part {result.summary.partSizeMm.map((value) => value.toFixed(1)).join(' x ')} mm</div>
            <div>Cutter travel X {result.summary.toolTravelMm.x.map((value) => value.toFixed(1)).join(' to ')}, Y {result.summary.toolTravelMm.y.map((value) => value.toFixed(1)).join(' to ')}</div>
            <div>{Object.entries(result.summary.operations).map(([kind, op]) => `${kind}: ${op.passes} passes to ${op.deepestMm.toFixed(2)} mm`).join('; ')}</div>
            <div>About {Math.max(1, Math.round(result.summary.estimatedMinutes))} min</div>
          </div>
        )}
        {result?.warnings?.map((warning) => (
          <div key={warning} style={{ fontSize: '12px', color: colors.text, background: `${colors.warn}18`, border: `1px solid ${colors.warn}55`, borderRadius: '8px', padding: '8px 10px' }}>{warning}</div>
        ))}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginTop: '4px' }}>
          <button type="button" style={buttonStyle(false)} onClick={() => setSettings({ ...DEFAULT_GCODE_SETTINGS })} disabled={busy}>Defaults</button>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="button" style={buttonStyle(false)} onClick={onClose} disabled={busy}>Close</button>
            <button type="button" style={buttonStyle(true)} onClick={runExport} disabled={busy}>{busy ? 'Exporting…' : 'Export G-code'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
