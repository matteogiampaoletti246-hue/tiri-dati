// Momentum (09/12/2026, regola fissa): un valore per MINUTO (indice = minuto), curva morbida, asse sui minuti veri.
// Una partita live disegna solo fino al minuto giocato: il resto del grafico (fino al 90') resta vuoto e si riempie man mano.
export const momentumMinutes = (mo) => {
  if (!mo || !mo.length) return [];
  const byMin = {};
  mo.forEach((p) => { const m = Math.floor(Number(p.minute)); if (m >= 0 && Number.isFinite(Number(p.value))) (byMin[m] = byMin[m] || []).push(Number(p.value)); });
  const last = Math.max(...Object.keys(byMin).map(Number));
  const out = [];
  let prev = 0;
  for (let m = 0; m <= Math.min(last, 130); m++) {
    const v = byMin[m];
    prev = v ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : prev;
    out.push(prev);
  }
  return out;
};
// Durata dell'asse: 90 minuti, di piu' solo se la partita e' andata oltre.
export const momentumSpan = (n) => Math.max(90, n - 1);
// Punti (x lungo l'asse dei minuti, y centrato) e curva Catmull-Rom.
export const momentumGeom = (values, W, mid, max, pad) => {
  const T = momentumSpan(values.length);
  const pts = values.map((v, i) => [(i / T) * W, mid - (v / max) * (mid - pad)]);
  const path = pts.map((p, i) => {
    if (!i) return `M${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
    const p0 = pts[i - 2] || pts[i - 1], p1 = pts[i - 1], p2 = p, p3 = pts[i + 1] || p;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    return `C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }).join(' ');
  const endX = pts.length ? pts[pts.length - 1][0] : 0;
  return { T, pts, path, endX };
};
