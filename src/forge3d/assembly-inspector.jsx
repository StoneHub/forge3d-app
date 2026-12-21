import { useState } from 'react';
import ParamsSidebar from './params-sidebar.jsx';
import { getMeasurementStaleReason } from './measurement.js';

function NumberField({ colors, disabled = false, label, value, onChange, step = 1 }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
      <span style={{ fontSize: '10px', color: colors.textMuted, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.4px' }}>
        {label}
      </span>
      <input
        disabled={disabled}
        type="number"
        step={step}
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{
          width: '100%',
          borderRadius: '8px',
          border: `1px solid ${colors.border}`,
          background: colors.bgDarker,
          color: disabled ? colors.textFaint : colors.textSoft,
          padding: '8px 10px',
          fontSize: '12px',
          fontWeight: 700,
          outline: 'none',
          boxSizing: 'border-box',
          cursor: disabled ? 'not-allowed' : 'text',
          opacity: disabled ? 0.65 : 1,
        }}
      />
    </label>
  );
}

function MetricRow({ colors, label, value }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '12px' }}>
      <span style={{ color: colors.textMuted, fontWeight: 700 }}>{label}</span>
      <span style={{ color: colors.textSoft, fontWeight: 800, textAlign: 'right' }}>{value}</span>
    </div>
  );
}

function PanelButton({
  colors,
  disabled = false,
  emphasis = 'default',
  label,
  onClick,
}) {
  const borderColor = emphasis === 'accent'
    ? (disabled ? colors.border : colors.accent)
    : emphasis === 'danger'
      ? `${colors.error}44`
      : colors.border;
  const background = emphasis === 'accent'
    ? (disabled ? colors.bgPanel : `${colors.accent}14`)
    : emphasis === 'danger'
      ? `${colors.error}14`
      : colors.bgPanel;
  const color = emphasis === 'accent'
    ? (disabled ? colors.textFaint : colors.accent)
    : emphasis === 'danger'
      ? colors.error
      : (disabled ? colors.textFaint : colors.textSoft);

  return (
    <button
      disabled={disabled}
      onClick={onClick}
      style={{
        borderRadius: '10px',
        border: `1px solid ${borderColor}`,
        background,
        color,
        padding: '10px 12px',
        fontSize: '12px',
        fontWeight: 800,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.7 : 1,
      }}
    >
      {label}
    </button>
  );
}

function formatMeasurementStatus(measurement) {
  const points = measurement?.points || [];
  if (measurement?.enabled) {
    if (points.length === 0) return 'Click the first point in the viewport.';
    if (points.length === 1) return 'Click the second point to log the measurement.';
    if (points.length === 2) return 'Click to start another measurement.';
  }
  if (measurement?.history?.length) {
    return `Last logged ${measurement.history[0].distance.toFixed(2)} mm.`;
  }
  return 'Use Pick Points to start a session measurement.';
}

function formatMeasurementPoint(point) {
  const position = point?.position || [0, 0, 0];
  return `${position[0].toFixed(1)}, ${position[1].toFixed(1)}, ${position[2].toFixed(1)} mm`;
}

function parseParamInputValue(raw) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return trimmed;
}

function formatParamValue(value) {
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value ?? '');
}

function PartStatusPill({ colors, rebuilding, status }) {
  const effective = rebuilding ? 'building' : (status || 'current');
  const styleMap = {
    current: { label: 'Current', color: colors.textMuted, bg: `${colors.border}55` },
    stale: { label: 'Stale', color: colors.warn, bg: `${colors.warn}18` },
    missing: { label: 'Missing', color: colors.error, bg: `${colors.error}18` },
    failed: { label: 'Failed', color: colors.error, bg: `${colors.error}18` },
    building: { label: 'Building…', color: colors.accent, bg: `${colors.accent}18` },
  };
  const pill = styleMap[effective] || styleMap.current;
  return (
    <span style={{
      fontSize: '10px',
      fontWeight: 800,
      textTransform: 'uppercase',
      letterSpacing: '0.4px',
      color: pill.color,
      background: pill.bg,
      borderRadius: '999px',
      padding: '2px 8px',
    }}>
      {pill.label}
    </span>
  );
}

export default function AssemblyInspector({
  assemblyParts = [],
  booleanBusy = false,
  booleanBusyLabel = 'Working...',
  booleanOperandId,
  booleanOperandOptions,
  building,
  canRefreshCurrentRender,
  refreshCurrentRenderBlockReason,
  colors,
  measurement,
  metrics,
  onBooleanOperandChange,
  onBooleanRun,
  onBuildCurrentDesign,
  onCenterSelected,
  onClearMeasurementHistory,
  onDropToFloor,
  onLocatePart,
  onMeasurementPrimaryAction,
  onParamChange,
  onRebuildPart,
  onRefreshCurrentRender,
  onResetParam,
  onRotationChange,
  onScaleChange,
  onToggleSnap,
  onUpdatePartParams,
  onUpdatePartProfile,
  onPositionChange,
  onRemoveFromSelection,
  onSetPrimaryPart,
  parsedParams,
  part,
  rebuildingPart = false,
  selectedParts = [],
  snap,
}) {
  const [newParamName, setNewParamName] = useState('');
  const [newParamValue, setNewParamValue] = useState('');

  if (!part) {
    return (
      <div style={{ height: '100%', background: colors.bgDarker, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', color: colors.textMuted, fontSize: '13px', textAlign: 'center', lineHeight: 1.6 }}>
        Select a part to inspect.
      </div>
    );
  }

  const position = part.transform?.position || [0, 0, 0];
  const rotation = part.transform?.rotation || [0, 0, 0];
  const scale = part.transform?.scale || [1, 1, 1];
  const partLocked = part.locked === true;
  const measurementPoints = measurement?.points || [];
  const measurementHistory = measurement?.history || [];
  const measurementActionLabel = measurement?.enabled || measurementPoints.length > 0 ? 'Clear Picks' : 'Pick Points';
  const measurementDistance = Number.isFinite(measurement?.distance)
    ? `${measurement.distance.toFixed(2)} mm`
    : measurementHistory.length > 0
      ? `${measurementHistory[0].distance.toFixed(2)} mm`
      : 'No logged measurement yet';
  const sourceLabel = part.source?.kind === 'active-render'
    ? (part.source?.filePath || 'Current design render snapshot')
    : part.source?.filePath || part.source?.kind || 'Imported mesh';
  const isFileBacked = part.source?.kind === 'scad-file'
    || part.source?.kind === 'stl-file'
    || (part.source?.kind === 'active-render' && Boolean(part.source?.filePath));
  const supportsScadOptions = part.source?.kind === 'scad-file'
    || part.source?.kind === 'active-render'
    || part.source?.kind === 'mcp-openscad';
  const canRebuildFromSource = !part.source?.frozen && (
    isFileBacked
    || (part.source?.kind === 'active-render' && typeof part.source?.code === 'string')
    || (part.source?.kind === 'mcp-openscad' && typeof part.source?.code === 'string')
  );
  const partParams = part.source?.params || {};
  const partParamEntries = Object.entries(partParams);

  const handleAddPartParam = () => {
    const key = newParamName.trim();
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) || !onUpdatePartParams) return;
    onUpdatePartParams(part.id, { ...partParams, [key]: parseParamInputValue(newParamValue) });
    setNewParamName('');
    setNewParamValue('');
  };

  return (
    <div style={{ height: '100%', background: colors.bgDarker, overflow: 'auto', padding: '14px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {selectedParts.length > 1 && (
        <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', background: colors.bgPanel, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: colors.textSoft }}>{selectedParts.length} parts selected</span>
            <span style={{ fontSize: '11px', color: colors.textMuted, fontWeight: 700 }}>Primary: {part.name}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {selectedParts.map((candidate, index) => {
              const isPrimary = index === 0 || candidate.id === part.id;
              return (
                <div
                  key={candidate.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '6px 8px',
                    borderRadius: '8px',
                    background: colors.bgDarker,
                    border: `1px solid ${isPrimary ? `${colors.accent}66` : colors.border}`,
                  }}
                >
                  <span style={{ fontSize: '11px', fontWeight: 700, color: colors.textSoft, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {candidate.name}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                    {isPrimary ? (
                      <span style={{ fontSize: '10px', fontWeight: 800, color: colors.accentFg || '#120e0c', background: colors.accent, borderRadius: '999px', padding: '2px 7px' }}>
                        Primary
                      </span>
                    ) : (
                      onSetPrimaryPart && (
                        <button
                          type="button"
                          onClick={() => onSetPrimaryPart(candidate.id)}
                          style={{ border: 'none', background: 'transparent', color: colors.accent, fontSize: '11px', fontWeight: 700, cursor: 'pointer', padding: '2px 4px' }}
                        >
                          Make primary
                        </button>
                      )
                    )}
                    {onRemoveFromSelection && (
                      <button
                        type="button"
                        title={`Deselect ${candidate.name}`}
                        onClick={() => onRemoveFromSelection(candidate.id)}
                        style={{ border: `1px solid ${colors.border}`, background: colors.bgPanel, color: colors.textMuted, borderRadius: '6px', fontSize: '11px', cursor: 'pointer', padding: '1px 6px' }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div title={sourceLabel} style={{ fontSize: '18px', color: colors.textSoft, fontWeight: 800, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{part.name}</div>
        <div style={{ fontSize: '11px', color: colors.textMuted, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <PartStatusPill colors={colors} rebuilding={rebuildingPart} status={part.status} />
          {partLocked && <span style={{ color: colors.warn, fontWeight: 800 }}>Locked</span>}
        </div>
        {part.statusDetail && part.status !== 'current' && (
          <div style={{ fontSize: '11px', color: part.status === 'failed' || part.status === 'missing' ? colors.error : colors.warn, overflowWrap: 'anywhere' }}>
            {part.statusDetail}
          </div>
        )}
      </div>

      {part.metadata?.scad && (
        <details style={{ color: colors.textMuted, fontSize: '12px' }}>
          <summary style={{ cursor: 'pointer' }}>OpenSCAD cutter</summary>
          <textarea aria-label="Saved OpenSCAD cutter" readOnly value={part.metadata.scad} style={{ width: '100%', height: '160px', boxSizing: 'border-box', marginTop: '8px', background: colors.bgDarker, color: colors.textSoft, border: `1px solid ${colors.border}`, fontFamily: 'monospace', fontSize: '11px' }} />
        </details>
      )}

      {(canRebuildFromSource || isFileBacked) && (
        <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Source</span>
          <div style={{ fontSize: '11px', color: colors.textMuted, overflowWrap: 'anywhere' }}>{sourceLabel}</div>
          <div style={{ display: 'grid', gridTemplateColumns: isFileBacked && onLocatePart ? '1fr 1fr' : '1fr', gap: '8px' }}>
            {canRebuildFromSource && onRebuildPart && (
              <PanelButton
                colors={colors}
                disabled={partLocked || rebuildingPart}
                emphasis="accent"
                label={rebuildingPart ? 'Building…' : 'Rebuild Part'}
                onClick={() => onRebuildPart(part.id)}
              />
            )}
            {isFileBacked && onLocatePart && (
              <PanelButton
                colors={colors}
                disabled={partLocked}
                emphasis={part.status === 'missing' ? 'accent' : 'default'}
                label="Locate…"
                onClick={() => onLocatePart(part.id)}
              />
            )}
          </div>
          {supportsScadOptions && onUpdatePartProfile && (
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '11px', color: colors.textMuted, fontWeight: 700 }}>
              <span>Profile</span>
              <select
                disabled={partLocked}
                value={part.source?.profile || 'final'}
                onChange={(event) => onUpdatePartProfile(part.id, event.target.value)}
                style={{
                  borderRadius: '8px',
                  border: `1px solid ${colors.border}`,
                  background: colors.bgDarker,
                  color: colors.textSoft,
                  padding: '5px 8px',
                  fontSize: '11px',
                  fontWeight: 700,
                }}
              >
                <option value="final">Final</option>
                <option value="quick">Quick</option>
              </select>
            </label>
          )}
          {supportsScadOptions && onUpdatePartParams && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '10px', color: colors.textMuted, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                Parameters (-D)
              </span>
              {partParamEntries.map(([key, value]) => (
                <div key={key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: '6px', alignItems: 'center' }}>
                  <span style={{ fontSize: '11px', color: colors.textSoft, fontWeight: 700, overflowWrap: 'anywhere' }}>{key}</span>
                  <input
                    disabled={partLocked}
                    defaultValue={formatParamValue(value)}
                    key={`${part.id}-${key}-${formatParamValue(value)}`}
                    onBlur={(event) => {
                      const nextValue = parseParamInputValue(event.target.value);
                      if (formatParamValue(nextValue) !== formatParamValue(value)) {
                        onUpdatePartParams(part.id, { ...partParams, [key]: nextValue });
                      }
                    }}
                    style={{
                      width: '100%',
                      borderRadius: '6px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgDarker,
                      color: colors.textSoft,
                      padding: '4px 6px',
                      fontSize: '11px',
                      boxSizing: 'border-box',
                    }}
                  />
                  <button
                    disabled={partLocked}
                    onClick={() => {
                      const next = { ...partParams };
                      delete next[key];
                      onUpdatePartParams(part.id, next);
                    }}
                    title={`Remove ${key}`}
                    style={{
                      borderRadius: '6px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgPanel,
                      color: colors.textMuted,
                      cursor: partLocked ? 'not-allowed' : 'pointer',
                      padding: '4px 7px',
                      fontSize: '11px',
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
              {!partLocked && (
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: '6px' }}>
                  <input
                    placeholder="name"
                    value={newParamName}
                    onChange={(event) => setNewParamName(event.target.value)}
                    style={{
                      width: '100%',
                      borderRadius: '6px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgDarker,
                      color: colors.textSoft,
                      padding: '4px 6px',
                      fontSize: '11px',
                      boxSizing: 'border-box',
                    }}
                  />
                  <input
                    placeholder="value"
                    value={newParamValue}
                    onChange={(event) => setNewParamValue(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') handleAddPartParam(); }}
                    style={{
                      width: '100%',
                      borderRadius: '6px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgDarker,
                      color: colors.textSoft,
                      padding: '4px 6px',
                      fontSize: '11px',
                      boxSizing: 'border-box',
                    }}
                  />
                  <button
                    onClick={handleAddPartParam}
                    style={{
                      borderRadius: '6px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgPanel,
                      color: colors.textSoft,
                      cursor: 'pointer',
                      padding: '4px 8px',
                      fontSize: '11px',
                      fontWeight: 700,
                    }}
                  >
                    Add
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Transform</span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: colors.textMuted, fontWeight: 700 }}>
            <input type="checkbox" checked={snap.enabled !== false} onChange={(event) => onToggleSnap(event.target.checked)} style={{ accentColor: colors.accent }} />
            Snap 1mm / 15°
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          <NumberField colors={colors} disabled={partLocked} label="X" onChange={(value) => onPositionChange(0, value)} step={snap.translateStepMm || 1} value={position[0]} />
          <NumberField colors={colors} disabled={partLocked} label="Y" onChange={(value) => onPositionChange(1, value)} step={snap.translateStepMm || 1} value={position[1]} />
          <NumberField colors={colors} disabled={partLocked} label="Z" onChange={(value) => onPositionChange(2, value)} step={snap.translateStepMm || 1} value={position[2]} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          <NumberField colors={colors} disabled={partLocked} label="Rot X" onChange={(value) => onRotationChange(0, value)} step={snap.rotateStepDeg || 15} value={rotation[0]} />
          <NumberField colors={colors} disabled={partLocked} label="Rot Y" onChange={(value) => onRotationChange(1, value)} step={snap.rotateStepDeg || 15} value={rotation[1]} />
          <NumberField colors={colors} disabled={partLocked} label="Rot Z" onChange={(value) => onRotationChange(2, value)} step={snap.rotateStepDeg || 15} value={rotation[2]} />
        </div>

        {onScaleChange && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
            <NumberField colors={colors} disabled={partLocked} label="Scale X" onChange={(value) => onScaleChange(0, value)} step={0.1} value={scale[0]} />
            <NumberField colors={colors} disabled={partLocked} label="Scale Y" onChange={(value) => onScaleChange(1, value)} step={0.1} value={scale[1]} />
            <NumberField colors={colors} disabled={partLocked} label="Scale Z" onChange={(value) => onScaleChange(2, value)} step={0.1} value={scale[2]} />
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <PanelButton colors={colors} disabled={partLocked} label="Drop to Floor" onClick={onDropToFloor} />
          <PanelButton colors={colors} disabled={partLocked} label="Center Selected" onClick={onCenterSelected} />
        </div>
      </div>

      <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Measurements</span>
        <MetricRow colors={colors} label="Width" value={`${metrics?.size?.x ?? 0} mm`} />
        <MetricRow colors={colors} label="Height" value={`${metrics?.size?.y ?? 0} mm`} />
        <MetricRow colors={colors} label="Depth" value={`${metrics?.size?.z ?? 0} mm`} />
        <MetricRow colors={colors} label="Floor Distance" value={`${metrics?.floorDistance ?? 0} mm`} />
      </div>

      <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Measure Tool</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <PanelButton colors={colors} emphasis="accent" label={measurementActionLabel} onClick={onMeasurementPrimaryAction} />
            {measurementHistory.length > 0 && (
              <PanelButton colors={colors} label="Clear Log" onClick={onClearMeasurementHistory} />
            )}
          </div>
        </div>
        {(measurement?.enabled || measurementPoints.length > 0) && (
          <div style={{ fontSize: '11px', color: colors.textMuted }}>{formatMeasurementStatus(measurement)}</div>
        )}
        {(measurement?.distance != null || measurementHistory.length > 0) && (
          <MetricRow colors={colors} label="Distance" value={measurementDistance} />
        )}
        {measurementHistory.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <span style={{ fontSize: '11px', color: colors.textMuted, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              Session Log
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '190px', overflow: 'auto', paddingRight: '4px' }}>
              {measurementHistory.map((entry, index) => {
                const staleReason = getMeasurementStaleReason(entry, assemblyParts);
                return (
                  <div key={entry.id || `${entry.distance}-${index}`} style={{ border: `1px solid ${staleReason ? `${colors.warn}66` : colors.border}`, background: colors.bgPanel, borderRadius: '10px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ color: colors.textSoft, fontSize: '12px', fontWeight: 800 }}>{entry.distance.toFixed(2)} mm</span>
                        {staleReason && (
                          <span
                            title={staleReason}
                            data-measurement-stale="true"
                            style={{
                              fontSize: '9px',
                              fontWeight: 800,
                              textTransform: 'uppercase',
                              letterSpacing: '0.4px',
                              color: colors.warn,
                              background: `${colors.warn}18`,
                              borderRadius: '999px',
                              padding: '1px 6px',
                            }}
                          >
                            Stale
                          </span>
                        )}
                      </div>
                      <span style={{ color: colors.textMuted, fontSize: '10px', fontWeight: 700 }}>{entry.label || 'Measurement'}</span>
                    </div>
                    {entry.points?.map((point, pointIndex) => (
                      <div key={`${entry.id || index}-${pointIndex}`} style={{ color: colors.textMuted, fontSize: '10px', lineHeight: 1.5 }}>
                        P{pointIndex + 1}: {formatMeasurementPoint(point)}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {part.source?.kind === 'active-render' && (
        <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Current Render Snapshot</span>
          <PanelButton
            colors={colors}
            disabled={!canRefreshCurrentRender}
            emphasis="accent"
            label="Refresh Geometry"
            onClick={onRefreshCurrentRender}
          />
          <span style={{ color: colors.textMuted, fontSize: '11px', lineHeight: 1.5 }}>
            {refreshCurrentRenderBlockReason || 'Updates geometry from this design while keeping position, rotation, and scale.'}
          </span>
        </div>
      )}

      <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>{parsedParams.length ? 'Design Parameters' : 'Design'}</span>
          <PanelButton
            colors={colors}
            disabled={building}
            emphasis="accent"
            label={building ? 'Rendering...' : 'Render Latest Design'}
            onClick={onBuildCurrentDesign}
          />
        </div>
        {parsedParams.length > 0 && (
          <div style={{ maxHeight: '260px', overflow: 'auto', paddingRight: '4px' }}>
            <ParamsSidebar
              colors={colors}
              compact
              onParamChange={onParamChange}
              onResetParam={onResetParam}
              parsedParams={parsedParams}
              showLineMeta={false}
            />
          </div>
        )}
      </div>

      <div style={{ border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textSoft }}>Mesh Booleans</span>
        {selectedParts.length < 2 && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span style={{ fontSize: '10px', color: colors.textMuted, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              Operand
            </span>
            <select
              disabled={booleanBusy || booleanOperandOptions.length === 0}
              onChange={(event) => onBooleanOperandChange(event.target.value || null)}
              value={booleanOperandId || ''}
              style={{
                width: '100%',
                borderRadius: '8px',
                border: `1px solid ${colors.border}`,
                background: colors.bgDarker,
                color: colors.textSoft,
                padding: '8px 10px',
                fontSize: '12px',
                fontWeight: 700,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            >
              {booleanOperandOptions.length === 0 ? (
                <option value="">No other parts available</option>
              ) : (
                booleanOperandOptions.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                ))
              )}
            </select>
          </label>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          {[
            { id: 'union', label: 'Union' },
            { id: 'subtract', label: 'Subtract' },
            { id: 'intersect', label: 'Intersect' },
          ].map(({ id, label }) => (
            <PanelButton
              key={id}
              colors={colors}
              disabled={booleanBusy || (selectedParts.length < 2 && !booleanOperandId)}
              label={booleanBusy ? booleanBusyLabel : label}
              onClick={() => onBooleanRun(id)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
