// Voci della tendina stagioni (sito e nativo): solo stagioni scritte 2025-2026, la stagione in corso col suo anno (02/12/2026)
// Stagione in corso come etichetta (da agosto: 2026/27; prima: 2025/26), come le altre voci della tendina
export const curSeasonLabel = () => { const d = new Date(); const y = d.getFullYear() - (d.getMonth() < 7 ? 1 : 0); return `${y}/${String(y + 1).slice(2)}`; };
// mai "2025" da solo ne' varianti con suffisso
export const plainSeasons = (list) => (list || []).filter((s) => /^\d{4}-\d{4}$/.test(String(s)));
