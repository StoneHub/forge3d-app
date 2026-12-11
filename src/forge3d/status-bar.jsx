function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0
    ? `${minutes}m ${String(seconds).padStart(2, '0')}s`
    : `${seconds}s`;
}

export default function StatusBar({
  allErrors,
  buildElapsedMs = 0,
  buildStatusText = '',
  building,
  code,
  colors,
  currentFileName,
  currentFilePath,
  isDirty,
  mode = 'design',
  theme,
  zoomFactor = 1,
}) {
  const zoomPercent = `${Math.round((zoomFactor || 1) * 100)}%`;
  const hasErrors = allErrors.length > 0;
  const dotColor = building
    ? colors.accent
    : hasErrors
      ? colors.error
      : isDirty
        ? colors.warn
        : colors.success;
  const statusLabel = building
    ? (buildStatusText || `Building… ${formatElapsed(buildElapsedMs)}`)
    : hasErrors
      ? `${allErrors.length} error${allErrors.length === 1 ? '' : 's'}`
      : isDirty
        ? 'Unsaved changes'
        : 'Synced';

  return (
    <div style={{ position: 'relative', height: '24px', minHeight: '24px' }}>
      <style>{`@keyframes forge-build-sweep { 0% { transform: translateX(-120%); } 100% { transform: translateX(320%); } }`}</style>
      {building && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            height: '2px',
            background: `${colors.accent}22`,
            overflow: 'hidden',
            zIndex: 2,
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              width: '32%',
              background: `linear-gradient(90deg, transparent, ${colors.accent}, transparent)`,
              animation: 'forge-build-sweep 1.05s linear infinite',
            }}
          />
        </div>
      )}
      <div
        style={{
          height: '24px',
          minHeight: '24px',
          background: colors.statusBg || colors.bgDark,
          borderTop: `1px solid ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          padding: '0 12px',
          gap: '14px',
          fontSize: '11px',
          color: colors.statusFg || colors.textMuted,
          fontWeight: 600,
          letterSpacing: '0.1px',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: hasErrors ? colors.error : building ? colors.accent : colors.textSoft, flexShrink: 0 }}>
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
          {statusLabel}
        </span>
        <span style={{ color: colors.textMuted, flexShrink: 0 }}>{mode === 'assembly' ? 'Assembly' : 'Design'}</span>
        <span style={{ color: colors.textFaint, flexShrink: 0 }}>{code.split('\n').length} lines</span>
        <span
          title={currentFilePath || currentFileName}
          style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.textFaint }}
        >
          {currentFilePath ? currentFilePath : currentFileName}
        </span>
        <span style={{ marginLeft: 'auto', flexShrink: 0, color: colors.textFaint }}>
          Zoom {zoomPercent} · Forge3D
        </span>
      </div>
    </div>
  );
}
