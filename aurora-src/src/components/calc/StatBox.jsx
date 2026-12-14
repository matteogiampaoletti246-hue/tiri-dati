import MixChips from './MixChips';

// Riquadro di riepilogo: casa / trasferta / ultime partite. `parts` = chip campionato / coppa (Calcolatore, coppe).
export default function StatBox({ label, value, parts }) {
  return (
    <div className="panel-flat flex-1 px-3 py-2.5">
      <p className="label-sm">{label}</p>
      <p className="tnum mt-1 text-[15px]" style={{ color: 'var(--ink)' }}>
        {value}
      </p>
      <MixChips items={parts} />
    </div>
  );
}
