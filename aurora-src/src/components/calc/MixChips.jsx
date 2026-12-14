// Concept B (14/12/2026): sotto una media due chip, campionato (con handicap) e coppa; colori dai temi (--mix-lg / --mix-cup).
// items: [{ k: 'camp' | 'coppa', label, value }] o null
export default function MixChips({ items }) {
  if (!items) return null;
  return (
    <div className="mt-2 flex gap-1.5" data-mix>
      {items.map((x) => (
        <div key={x.k} className="min-w-0 flex-1 rounded-[9px] px-1 py-1 text-center" style={{ background: x.k === 'coppa' ? 'var(--mix-cup)' : 'var(--mix-lg)' }}>
          <p className="truncate text-[10.5px] leading-tight" style={{ color: 'var(--ink-2)' }}>{x.label}</p>
          <p className="tnum text-[12.5px] font-bold leading-tight" style={{ color: 'var(--ink)' }}>{x.value}</p>
        </div>
      ))}
    </div>
  );
}
