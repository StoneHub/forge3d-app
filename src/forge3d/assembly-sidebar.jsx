import Icons from './icons.jsx';

function SourceBadge({ colors, source }) {
  const label = source?.kind === 'active-render'
    ? 'Current Render'
    : source?.kind === 'scad-file' || source?.kind === 'scad'
      ? 'SCAD'
      : source?.kind === 'inline-scad' || source?.kind === 'mcp-openscad'
        ? 'Inline SCAD'
        : source?.kind === 'derived'
          ? 'Derived'
          : source?.kind === 'hole'
            ? 'Cutter'
            : source?.kind === 'split' ? 'Split' : 'STL';

  return (
    <span
      style={{
        fontSize: '10px',
        fontWeight: 800,
        textTransform: 'uppercase',
        letterSpacing: '0.4px',
        color: colors.textMuted,
        background: `${colors.border}66`,
        borderRadius: '999px',
        padding: '2px 7px',
      }}
    >
      {label}
    </span>
  );
}

function StatusBadge({ colors, rebuilding = false, status, title }) {
  if (!rebuilding && (!status || status === 'current')) return null;
  const effective = rebuilding ? 'building' : status;
  const palette = effective === 'missing'
    ? { fg: colors.error, bg: `${colors.error}18`, label: 'Missing' }
    : effective === 'failed'
      ? { fg: colors.error, bg: `${colors.error}18`, label: 'Failed' }
      : effective === 'building'
        ? { fg: colors.accent, bg: `${colors.accent}18`, label: 'Building' }
        : { fg: colors.warn, bg: `${colors.warn}18`, label: 'Stale' };

  return (
    <span
      title={title || palette.label}
      style={{
        fontSize: '10px',
        fontWeight: 800,
        textTransform: 'uppercase',
        letterSpacing: '0.4px',
        color: palette.fg,
        background: palette.bg,
        borderRadius: '999px',
        padding: '2px 7px',
      }}
    >
      {palette.label}
    </span>
  );
}

function IconButton({ active = false, colors, disabled = false, icon: Icon, onClick, title }) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      title={title}
      style={{
        width: '28px',
        height: '28px',
        borderRadius: '8px',
        border: `1px solid ${active ? colors.accent : colors.border}`,
        background: active ? `${colors.accent}22` : colors.bgDarker,
        color: disabled ? colors.textFaint : active ? colors.accent : colors.textMuted,
        cursor: disabled ? 'not-allowed' : 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
      }}
    >
      <Icon />
    </button>
  );
}

export default function AssemblySidebar({
  autoRebuild = true,
  canAddCurrentRender,
  colors,
  isDirty = false,
  onAddCurrentRender,
  onDeletePart,
  onDuplicatePart,
  onImportScad,
  onImportStl,
  onLocatePart,
  onOpenScene,
  onRebuildPart,
  onRebuildStale,
  onSaveScene,
  onSelectPart,
  onSetPrimaryPart,
  onToggleAutoRebuild,
  onToggleLock,
  onToggleVisibility,
  parts,
  rebuildingPartIds = {},
  selectedPartId,
  selectedPartIds = [],
  multiSelectActive = false,
  staleCount = 0,
  unbuiltParts = [],
}) {
  const totalCount = parts.length + unbuiltParts.length;
  const effectiveSelectedIds = selectedPartIds.length > 0
    ? selectedPartIds
    : (selectedPartId ? [selectedPartId] : []);
  const selectedSet = new Set(effectiveSelectedIds);
  const selectedCount = effectiveSelectedIds.length;
  const secondaryBorder = colors.textSoft === '#f2f4f8' ? '#4fc3f7' : '#1565c0';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', overflowX: 'hidden' }}>
      <div style={{ display: 'grid', gap: '8px' }}>
        <button
          disabled={!canAddCurrentRender}
          onClick={onAddCurrentRender}
          style={{
            border: `1px solid ${canAddCurrentRender ? colors.accent : colors.border}`,
            background: canAddCurrentRender ? `${colors.accent}16` : colors.bgDarker,
            color: canAddCurrentRender ? colors.accent : colors.textFaint,
            borderRadius: '10px',
            padding: '10px 12px',
            fontSize: '12px',
            fontWeight: 800,
            cursor: canAddCurrentRender ? 'pointer' : 'not-allowed',
            textAlign: 'left',
          }}
        >
          Add Current Render
        </button>
        <button
          onClick={onImportScad}
          style={{
            border: `1px solid ${colors.border}`,
            background: colors.bgPanel,
            color: colors.textSoft,
            borderRadius: '10px',
            padding: '10px 12px',
            fontSize: '12px',
            fontWeight: 800,
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          Add SCAD File
        </button>
        <button
          onClick={onImportStl}
          style={{
            border: `1px solid ${colors.border}`,
            background: colors.bgPanel,
            color: colors.textSoft,
            borderRadius: '10px',
            padding: '10px 12px',
            fontSize: '12px',
            fontWeight: 800,
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          Add STL
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
        <button
          onClick={onOpenScene}
          style={{
            border: `1px solid ${colors.border}`,
            background: colors.bgDarker,
            color: colors.textMuted,
            borderRadius: '10px',
            padding: '8px 10px',
            fontSize: '11px',
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          Open Scene
        </button>
        <button
          onClick={onSaveScene}
          style={{
            border: `1px solid ${isDirty ? colors.accent : colors.border}`,
            background: isDirty ? `${colors.accent}14` : colors.bgDarker,
            color: isDirty ? colors.accent : colors.textMuted,
            borderRadius: '10px',
            padding: '8px 10px',
            fontSize: '11px',
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          {isDirty ? 'Save Scene *' : 'Save Scene'}
        </button>
      </div>

      {onToggleAutoRebuild && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: colors.textMuted, fontWeight: 700, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoRebuild}
              onChange={(event) => onToggleAutoRebuild(event.target.checked)}
              style={{ accentColor: colors.accent }}
            />
            Auto-rebuild
          </label>
          {staleCount > 0 && onRebuildStale && (
            <button
              onClick={onRebuildStale}
              style={{
                border: `1px solid ${colors.warn}`,
                background: `${colors.warn}18`,
                color: colors.warn,
                borderRadius: '8px',
                padding: '4px 8px',
                fontSize: '10px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Rebuild Stale ({staleCount})
            </button>
          )}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
        <span style={{ fontSize: '11px', color: colors.textMuted, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
          Assembly Parts
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {selectedCount > 1 && (
            <span
              data-testid="assembly-selection-count"
              style={{
                fontSize: '10px',
                fontWeight: 800,
                color: colors.accentFg || '#120e0c',
                background: colors.accent,
                borderRadius: '999px',
                padding: '2px 7px',
              }}
            >
              {selectedCount} selected
            </span>
          )}
          <span style={{ fontSize: '11px', color: colors.textMuted, fontWeight: 700 }}>{totalCount}</span>
        </div>
      </div>

      {totalCount === 0 ? (
        <div style={{ border: `1px dashed ${colors.borderHover}`, borderRadius: '12px', padding: '14px', color: colors.textMuted, fontSize: '12px', lineHeight: 1.5 }}>
          Add the current render or import other meshes to build up an assembly scene.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', overflowX: 'hidden' }}>
          {parts.map((part) => {
            const isPrimary = part.id === selectedPartId;
            const isSelected = selectedSet.has(part.id);
            const rebuilding = Boolean(rebuildingPartIds[part.id]);
            return (
              <div
                key={part.id}
                style={{
                  border: `1px solid ${isPrimary ? colors.accent : isSelected ? secondaryBorder : colors.border}`,
                  background: isPrimary ? `${colors.accent}14` : isSelected ? `${secondaryBorder}14` : colors.bgPanel,
                  borderRadius: '12px',
                  padding: '10px',
                }}
              >
                <button
                  onClick={(event) => onSelectPart(part.id, {
                    toggle: Boolean(event.metaKey || event.ctrlKey || multiSelectActive),
                    range: Boolean(event.shiftKey),
                  })}
                  style={{
                    width: '100%',
                    border: 'none',
                    background: 'transparent',
                    color: colors.textSoft,
                    cursor: 'pointer',
                    padding: 0,
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    minWidth: 0,
                  }}
                >
                  <span style={{ fontSize: '12px', fontWeight: 800, whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.35 }}>
                    {part.name}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {selectedCount > 1 && isPrimary && (
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 800,
                          color: colors.accentFg || '#120e0c',
                          background: colors.accent,
                          borderRadius: '999px',
                          padding: '2px 7px',
                        }}
                      >
                        Primary
                      </span>
                    )}
                    <SourceBadge colors={colors} source={part.source} />
                    <StatusBadge colors={colors} rebuilding={rebuilding} status={part.status} title={part.statusDetail} />
                    {part.locked && (
                      <span style={{ fontSize: '10px', color: colors.warn, fontWeight: 800 }}>Locked</span>
                    )}
                  </div>
                </button>
                <div style={{ display: 'flex', gap: '6px', marginTop: '10px', flexWrap: 'wrap' }}>
                  {selectedCount > 1 && isSelected && !isPrimary && onSetPrimaryPart && (
                    <button
                      onClick={() => onSetPrimaryPart(part.id)}
                      style={{
                        flex: '1 1 100%',
                        borderRadius: '8px',
                        border: `1px solid ${secondaryBorder}66`,
                        background: `${secondaryBorder}16`,
                        color: secondaryBorder,
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '4px 8px',
                      }}
                    >
                      Make primary
                    </button>
                  )}
                  <IconButton
                    active={part.visible !== false}
                    colors={colors}
                    icon={Icons.Eye}
                    onClick={() => onToggleVisibility(part.id)}
                    title={part.visible === false ? 'Show part' : 'Hide part'}
                  />
                  <IconButton
                    active={part.locked}
                    colors={colors}
                    icon={part.locked ? Icons.LockClosed : Icons.LockOpen}
                    onClick={() => onToggleLock(part.id)}
                    title={part.locked ? 'Unlock part' : 'Lock part'}
                  />
                  {part.status === 'missing' && onLocatePart && (
                    <button
                      onClick={() => onLocatePart(part.id)}
                      style={{
                        flex: '1 1 86px',
                        borderRadius: '8px',
                        border: `1px solid ${colors.accent}`,
                        background: `${colors.accent}16`,
                        color: colors.accent,
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '0 8px',
                      }}
                    >
                      Locate…
                    </button>
                  )}
                  {(part.status === 'stale' || part.status === 'failed') && !part.locked && !part.source?.frozen && part.source?.kind !== 'derived' && part.source?.kind !== 'hole' && part.source?.kind !== 'split' && onRebuildPart && (
                    <button
                      disabled={rebuilding}
                      onClick={() => onRebuildPart(part.id)}
                      style={{
                        flex: '1 1 86px',
                        borderRadius: '8px',
                        border: `1px solid ${colors.warn}`,
                        background: `${colors.warn}16`,
                        color: rebuilding ? colors.textFaint : colors.warn,
                        cursor: rebuilding ? 'not-allowed' : 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '0 8px',
                      }}
                    >
                      {rebuilding ? 'Building…' : 'Rebuild'}
                    </button>
                  )}
                  <button
                    onClick={() => onDuplicatePart(part.id)}
                    style={{
                      flex: '1 1 86px',
                      borderRadius: '8px',
                      border: `1px solid ${colors.border}`,
                      background: colors.bgDarker,
                      color: colors.textMuted,
                      cursor: 'pointer',
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '0 8px',
                    }}
                  >
                    Duplicate
                  </button>
                  <button
                    disabled={part.locked}
                    onClick={() => onDeletePart(part.id)}
                    title={part.locked ? 'Unlock part before deleting it' : 'Delete part'}
                    style={{
                      flex: '1 1 86px',
                      borderRadius: '8px',
                      border: `1px solid ${colors.error}44`,
                      background: `${colors.error}14`,
                      color: part.locked ? colors.textFaint : colors.error,
                      cursor: part.locked ? 'not-allowed' : 'pointer',
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '0 8px',
                      opacity: part.locked ? 0.7 : 1,
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
          {unbuiltParts.map((entry) => {
            const rebuilding = Boolean(rebuildingPartIds[entry.id]);
            return (
              <div
                key={`unbuilt-${entry.id}`}
                style={{
                  border: `1px dashed ${colors.borderHover}`,
                  background: colors.bgDarker,
                  borderRadius: '12px',
                  padding: '10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <span style={{ fontSize: '12px', fontWeight: 800, color: colors.textMuted, overflowWrap: 'anywhere' }}>
                  {entry.name || entry.id}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <SourceBadge colors={colors} source={entry.source} />
                  <StatusBadge colors={colors} rebuilding={rebuilding} status={entry.status || 'stale'} title={entry.statusDetail} />
                  {entry.locked && <span style={{ fontSize: '10px', color: colors.warn, fontWeight: 800 }}>Locked</span>}
                </div>
                <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                  {entry.status === 'missing' && onLocatePart ? (
                    <button
                      onClick={() => onLocatePart(entry.id)}
                      style={{
                        borderRadius: '8px',
                        border: `1px solid ${colors.accent}`,
                        background: `${colors.accent}16`,
                        color: colors.accent,
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '4px 10px',
                      }}
                    >
                      Locate…
                    </button>
                  ) : !entry.locked && onRebuildPart && (
                    <button
                      disabled={rebuilding}
                      onClick={() => onRebuildPart(entry.id)}
                      style={{
                        borderRadius: '8px',
                        border: `1px solid ${colors.warn}`,
                        background: `${colors.warn}16`,
                        color: rebuilding ? colors.textFaint : colors.warn,
                        cursor: rebuilding ? 'not-allowed' : 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '4px 10px',
                      }}
                    >
                      {rebuilding ? 'Building…' : 'Build'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
