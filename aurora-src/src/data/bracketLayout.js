// Disposizione del tabellone ad albero (web e nativo): ogni sfida sta a meta' strada tra le due sfide del turno prima da cui arrivano le sue squadre.
// Le squadre che entrano piu' tardi (nessuna sfida nel turno prima) lasciano un posto vuoto nella colonna prima; le sfide senza sfida dopo
// (turno successivo non ancora definito) vanno in fondo: con 32 squadre si scorre in basso, e' normale.
// Turni futuri con segnaposto ("Inter/Genoa", "Winner QF 1"): si collegano alla sfida del turno prima dai nomi o dal numero.
// Funzione pura: nessun import, cosi' si prova da sola con i dati veri.

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const same = (x, y) => x && y && (x === y || x.includes(y) || y.includes(x));
const firstMid = (t) => Math.min(...(t.legs || []).map((l) => Number(l.mid)).filter(Number.isFinite), Infinity);

// sfida del turno prima da cui arriva il partecipante `x` (id o segnaposto) della sfida `t`
function kidOf(prev, x, names) {
  if (!prev || !prev.length) return null;
  const byId = prev.find((k) => k.a === x || k.b === x);
  if (byId) return byId;
  const nm = String((names && names[x]) || '');
  if (nm.includes('/')) {
    const parts = nm.split('/').map(norm);
    return prev.find((k) => {
      const n1 = norm(names[k.a]); const n2 = norm(names[k.b]);
      return parts.length === 2 && ((same(parts[0], n1) && same(parts[1], n2)) || (same(parts[0], n2) && same(parts[1], n1)));
    }) || null;
  }
  const w = /^(?:winner|vincente|vincitore)\s+\S+\s+(\d+)$/i.exec(nm.trim());
  if (w) {
    const sorted = prev.slice().sort((p, q) => firstMid(p) - firstMid(q));
    return sorted[Number(w[1]) - 1] || null;
  }
  return null;
}

export function layoutBracket(rounds, names = {}) {
  const L = rounds.length;
  const placed = new Set();
  let slot = 0; // posti da 1 (unita' di altezza)

  // sfide del turno prima collegate a ogni sfida (lato a, lato b); ogni sfida ha un solo padre
  const links = new Map(); // tie -> [kidA, kidB]
  const parent = new Map(); // tie -> padre
  rounds.forEach((r, ri) => {
    if (!ri) return;
    r.ties.forEach((t) => {
      const ka = kidOf(rounds[ri - 1].ties, t.a, names);
      let kb = kidOf(rounds[ri - 1].ties, t.b, names);
      if (kb && kb === ka) kb = null;
      const kk = [ka && !parent.has(ka) ? ka : null, kb && !parent.has(kb) ? kb : null];
      kk.forEach((k) => { if (k) parent.set(k, t); });
      links.set(t, kk);
      // squadra gia' passata: entra nel turno dopo con nome e stemma; slot ancora da decidere: le due candidate (stemma diviso a meta')
      [[ka, 'a'], [kb, 'b']].forEach(([k, side]) => {
        if (!k) return;
        if (k.win) { t[side] = k[k.win]; t['c' + side] = null; } else if (k.a && k.b && ![k.a, k.b].some((i) => /\/|^winner/i.test(String((names && names[i]) || '')))) t['c' + side] = [k.a, k.b];
      });
    });
  });

  const place = (ri, t) => {
    placed.add(t);
    if (ri === 0) { t.cy = slot + 0.5; slot += 1; t.kids = []; return t.cy; }
    const kk = links.get(t) || [null, null];
    // lato senza sfida nel turno prima (squadra che entra qui): posto vuoto, nella stessa posizione del suo lato
    const cys = kk.map((k) => {
      if (k && !placed.has(k)) return place(ri - 1, k);
      const c = slot + 0.5; slot += 1; return c;
    });
    t.cy = (cys[0] + cys[1]) / 2;
    t.kids = kk.filter(Boolean);
    return t.cy;
  };

  // radici: prima il turno piu' avanzato (in ordine di data), poi le sfide rimaste senza turno dopo
  for (let ri = L - 1; ri >= 0; ri -= 1) {
    rounds[ri].ties
      .filter((t) => !placed.has(t) && !parent.has(t))
      .sort((x, y) => String(x.date).localeCompare(String(y.date)) || firstMid(x) - firstMid(y))
      .forEach((t) => place(ri, t));
  }
  rounds.forEach((r, ri) => r.ties.forEach((t) => { if (!placed.has(t)) place(ri, t); }));

  const out = rounds.map((r) => ({ ...r, ties: r.ties.slice().sort((x, y) => x.cy - y.cy) }));
  // distanza minima tra due sfide dello stesso turno (in posti): serve per scalare l'altezza
  const gaps = out.map((r) => {
    let g = Infinity;
    for (let i = 1; i < r.ties.length; i += 1) g = Math.min(g, r.ties[i].cy - r.ties[i - 1].cy);
    return Number.isFinite(g) && g > 0 ? g : 1;
  });
  return { rounds: out, slots: Math.max(1, slot), gaps };
}
