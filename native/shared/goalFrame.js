// Porta con scala variabile (regola fissa 29/11/2026): se un tiro esce di molto dallo specchio o sopra la traversa,
// la porta si rimpicciolisce quanto basta per mostrare la distanza reale dal palo o dalla traversa.
// Coordinate in metri: pali gy 30.34-37.66 (centro 34), traversa gz 2.44. Oltre OUT_MAX metri il tiro si ferma al bordo.
const POST_L = 30.34, POST_R = 37.66, CEN = 34, BAR = 2.44;
const OUT_MAX = 8;          // fuori massimo per lato e sopra la traversa (m), molto piu' ampio dei pochi centimetri di prima
const U0 = 11.5 * 0.9;      // scala normale: unita' di vista per metro
const CX = 52, GROUND = 44, PAD = 2;   // centro della porta, linea di terra, margine dal bordo (unita' del viewBox 100x52)

export function goalFrame(list) {
  let oh = 0, ov = 0;
  for (const s of list) {
    if (s.gy == null || s.gz == null) continue;
    oh = Math.max(oh, Math.min(OUT_MAX, Math.max(POST_L - s.gy, s.gy - POST_R)));   // quanto esce dal palo piu' lontano
    ov = Math.max(ov, Math.min(OUT_MAX, s.gz - BAR));
  }
  const half = Math.min(CX - PAD, 100 - PAD - CX);
  const u = Math.min(U0, half / (POST_R - CEN + oh), (GROUND - PAD) / (BAR + ov));
  const x = (gy) => CX + (gy - CEN) * u;
  const y = (gz) => GROUND - gz * u;
  return {
    u,
    x0: x(POST_L), w: (POST_R - POST_L) * u,
    barY: y(BAR), h: BAR * u,
    pos: (s) => [Math.max(1, Math.min(99, x(s.gy))), Math.max(1, Math.min(GROUND - 1, y(Math.max(0, s.gz))))],
  };
}
