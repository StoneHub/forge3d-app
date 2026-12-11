import Icons from './icons.jsx';

const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';

function isWindowsPlatform() {
  if (typeof navigator === 'undefined') return false;
  return /win/i.test(navigator.platform || navigator.userAgent || '');
}

function ToolbarIconButton({ disabled = false, icon: Icon, label, onClick, title }) {
  return (
    <button
      type="button"
      className="f-icon-btn"
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-label={label}
    >
      <Icon />
    </button>
  );
}

export default function ForgeToolbar({
  assemblyActionLabel = 'Assembly',
  autoRun,
  building,
  canEnterAssembly,
  canRedo,
  canUndo,
  colors,
  currentFileName = 'main.scad',
  isDirty = false,
  mode = 'design',
  onAutoRunChange,
  onCancelBuild,
  onClosePrint,
  onEnterAssemblyMode,
  onExport,
  onNewFile,
  onOpenFile,
  onOpenPrint,
  onRedo,
  onRenderProfileChange,
  onReturnToDesignMode,
  onRunCode,
  onSaveFile,
  onThemeToggle,
  onUndo,
  renderProfile = 'quick',
  sliceViewOpen = false,
  theme,
}) {
  const isWin = isWindowsPlatform();
  const activeStage = mode === 'assembly' ? 'assembly' : sliceViewOpen ? 'print' : 'design';

  const handleSelectDesign = () => {
    if (mode === 'assembly') onReturnToDesignMode?.();
    if (sliceViewOpen) onClosePrint?.();
  };

  const handleSelectAssembly = () => {
    if (sliceViewOpen) onClosePrint?.();
    if (mode !== 'assembly') onEnterAssemblyMode?.();
  };

  const handleSelectPrint = () => {
    if (mode === 'assembly') onReturnToDesignMode?.();
    onOpenPrint?.();
  };

  return (
    <header
      className={`f-toolbar${isWin ? ' is-win32' : ''}`}
      style={{ background: colors.toolbarBg || colors.bgPanel, borderBottomColor: colors.border }}
    >
      {/* Left zone: Brand + File quick actions + active file breadcrumb */}
      <div className="f-toolbar-zone">
        <div
          style={{ display: 'flex', alignItems: 'center', gap: '7px', flexShrink: 0 }}
          title={`Forge3D v${appVersion}`}
        >
          <div
            style={{
              width: '22px',
              height: '22px',
              background: colors.logoGlow,
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              boxShadow: '0 1px 4px rgba(0,0,0,0.28)',
            }}
          >
            <Icons.Cube />
          </div>
          <span style={{ fontWeight: 800, fontSize: '13px', letterSpacing: '0.4px', color: colors.textSoft }}>
            FORGE<span style={{ color: colors.accent }}>3D</span>
          </span>
        </div>

        <div style={{ height: '16px', width: '1px', background: colors.border, margin: '0 2px' }} />

        <ToolbarIconButton icon={Icons.FilePlus} label="New" title="New file (Cmd/Ctrl+N)" onClick={onNewFile} />
        <ToolbarIconButton icon={Icons.Folder} label="Open" title="Open file (Cmd/Ctrl+O)" onClick={onOpenFile} />
        <ToolbarIconButton icon={Icons.Save} label="Save" title="Save file (Cmd/Ctrl+S)" onClick={onSaveFile} />
        <ToolbarIconButton icon={Icons.Undo} label="Undo" title="Undo (Cmd/Ctrl+Z)" disabled={!canUndo} onClick={onUndo} />
        <ToolbarIconButton icon={Icons.Redo} label="Redo" title="Redo (Cmd/Ctrl+Shift+Z)" disabled={!canRedo} onClick={onRedo} />

        <div style={{ height: '16px', width: '1px', background: colors.border, margin: '0 2px' }} />

        <span
          title={currentFileName}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            fontWeight: 600,
            color: colors.textSoft,
            maxWidth: '190px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{currentFileName}</span>
          {isDirty && (
            <span
              title="Unsaved changes"
              style={{
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: colors.accent,
                flexShrink: 0,
              }}
            />
          )}
        </span>
      </div>

      {/* Center zone: Design | Assembly | Print segmented pipeline switcher */}
      <div className="f-toolbar-zone">
        <div className="f-segmented" role="tablist" aria-label="Workspace mode">
          <button
            type="button"
            role="tab"
            aria-selected={activeStage === 'design'}
            className={`f-seg-btn${activeStage === 'design' ? ' is-active' : ''}`}
            onClick={handleSelectDesign}
          >
            Design
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeStage === 'assembly'}
            className={`f-seg-btn${activeStage === 'assembly' ? ' is-active' : ''}`}
            disabled={!canEnterAssembly && mode !== 'assembly'}
            title={
              assemblyActionLabel === 'Assembly Mode' || mode === 'assembly'
                ? 'Assembly Mode'
                : 'Assembly Mode needs a Final render; click to run Final render and enter'
            }
            onClick={handleSelectAssembly}
          >
            Assembly
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeStage === 'print'}
            className={`f-seg-btn${activeStage === 'print' ? ' is-active' : ''}`}
            title="Slice with your installed PrusaSlicer and preview layers"
            onClick={handleSelectPrint}
          >
            Print
          </button>
        </div>
      </div>

      {/* Right zone: Render profile + Auto + Build + Export + Theme */}
      <div className="f-toolbar-zone">
        {mode === 'design' && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '0 8px',
              height: '28px',
              borderRadius: '6px',
              background: colors.bgDarker,
              border: `1px solid ${colors.border}`,
            }}
          >
            <select
              aria-label="Render quality"
              value={renderProfile}
              onChange={(event) => onRenderProfileChange?.(event.target.value)}
              title="Quick lowers facet detail for faster iteration. Final uses full code-defined detail."
              style={{
                background: 'transparent',
                border: 'none',
                color: colors.textSoft,
                fontSize: '11.5px',
                fontWeight: 600,
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="quick" style={{ background: colors.bgPanel, color: colors.textSoft }}>Quick</option>
              <option value="final" style={{ background: colors.bgPanel, color: colors.textSoft }}>Final</option>
            </select>
            <span style={{ width: '1px', height: '14px', background: colors.border }} />
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '11.5px',
                fontWeight: 600,
                color: autoRun ? colors.textSoft : colors.textMuted,
                cursor: 'pointer',
              }}
              title="Auto-render edits after 400 ms"
            >
              <input
                type="checkbox"
                checked={autoRun}
                onChange={(event) => onAutoRunChange(event.target.checked)}
                style={{ accentColor: colors.accent, margin: 0, cursor: 'pointer' }}
              />
              Auto
            </label>
          </div>
        )}

        {mode === 'design' && (building ? (
          <button type="button" className="f-btn-danger" onClick={onCancelBuild}>
            <Icons.Stop /> Cancel
          </button>
        ) : (
          <button type="button" className="f-btn-primary" onClick={onRunCode} title="Build model (Shift+Enter or F5)">
            <Icons.Play /> Build
          </button>
        ))}

        <button
          type="button"
          className="f-btn-secondary"
          onClick={onExport}
          title="Export STL, slice for 3D printing, or write CNC G-code"
        >
          <Icons.Download /> Export
        </button>

        <ToolbarIconButton
          icon={theme === 'dark' ? Icons.Sun : Icons.Moon}
          label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={onThemeToggle}
        />
      </div>
    </header>
  );
}
