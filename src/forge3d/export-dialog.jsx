// One Export entry point: pick what to make, then the matching flow opens.
export default function ExportDialog({
  colors,
  mode = 'design',
  open,
  onClose,
  onExportStl,
  onExportSelectedStl,
  onExportCncGcode,
  onPrint,
  selectedVisibleCount = 0,
  selectedPrimaryName = '',
}) {
  if (!open) return null;
  const assembly = mode === 'assembly';
  const selectedDisabled = selectedVisibleCount <= 0;
  const selectedTitle = selectedVisibleCount > 1
    ? `Selected parts STL (${selectedVisibleCount})`
    : 'Selected part STL';
  const selectedDetail = selectedVisibleCount === 1
    ? `Export only "${selectedPrimaryName || 'selected part'}" as a Z-up STL.`
    : selectedVisibleCount > 1
      ? `Export the ${selectedVisibleCount} selected visible parts as one Z-up STL.`
      : 'Select a visible part to export it on its own.';

  const choices = [
    {
      id: 'stl',
      title: assembly ? 'Combined STL' : 'STL file',
      detail: assembly ? 'One mesh of every visible part, for a slicer or another CAD tool.' : 'The built model as a mesh, for a slicer or another CAD tool.',
      onChoose: onExportStl,
    },
    ...(assembly ? [{
      id: 'selected-stl',
      title: selectedTitle,
      detail: selectedDetail,
      disabled: selectedDisabled,
      titleAttr: selectedDisabled ? 'Select a visible part before exporting selected STL' : undefined,
      onChoose: onExportSelectedStl,
    }] : []),
    {
      id: 'print',
      title: '3D print',
      detail: assembly
        ? 'Slicing works on the Design model for now. Return to Design Mode to slice.'
        : 'Slice with your installed PrusaSlicer, preview the layers, then save G-code.',
      disabled: assembly,
      onChoose: onPrint,
    },
    {
      id: 'cnc',
      title: 'CNC G-code',
      detail: 'GRBL G-code for a CNC router. For flat 2.5D parts.',
      onChoose: onExportCncGcode,
    },
  ];

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Export" style={{ width: '400px', background: colors.bgPanel, border: `1px solid ${colors.border}`, borderRadius: '12px', padding: '16px 18px', boxShadow: colors.viewportAppearanceShadow, display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ fontSize: '14px', fontWeight: 700, color: colors.textSoft }}>Export</div>
        {choices.map((choice) => (
          <button
            key={choice.id}
            type="button"
            data-export-choice={choice.id}
            disabled={choice.disabled}
            title={choice.titleAttr}
            onClick={() => { onClose(); choice.onChoose?.(); }}
            style={{
              textAlign: 'left', background: colors.bgDarker, border: `1px solid ${colors.border}`, borderRadius: '10px', padding: '10px 12px',
              cursor: choice.disabled ? 'not-allowed' : 'pointer', opacity: choice.disabled ? 0.6 : 1, display: 'flex', flexDirection: 'column', gap: '3px',
            }}
            onMouseEnter={(event) => { if (!choice.disabled) event.currentTarget.style.borderColor = colors.accent; }}
            onMouseLeave={(event) => { event.currentTarget.style.borderColor = colors.border; }}
          >
            <span style={{ fontSize: '13px', fontWeight: 700, color: colors.textSoft }}>{choice.title}</span>
            <span style={{ fontSize: '11px', lineHeight: 1.45, color: colors.textMuted }}>{choice.detail}</span>
          </button>
        ))}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={{ background: 'none', color: colors.textSoft, border: `1px solid ${colors.border}`, borderRadius: '6px', padding: '6px 14px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>Close</button>
        </div>
      </div>
    </div>
  );
}
