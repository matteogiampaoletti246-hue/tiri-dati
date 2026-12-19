// ScalperLab - ponte Live (Cloudflare Worker). Legge ESPN e lo restituisce al sito con una cache di pochi secondi.
import { dlDebug, dlLineups, dlClock, dlEvents, dlDay, dlMinute, dlFind, dlPlayers, dlTeamStats, sim as dlSim } from "./diretta.js";

// REGOLA FISSA (04/12/2026, Bologna-Roma: rigore di Malen sbagliato letto come gol da diretta.it, la Roma a 0): i gol di una squadra non possono mai
// superare il suo punteggio. Il gol in piu' (l'ultimo) diventa "rigore sbagliato" se era un rigore, altrimenti (gol annullato dal VAR) si scarta.
function capGoals(evs, sc) {
  if (!sc || sc[0] == null || sc[1] == null) return evs;
  const lim = [+sc[0] || 0, +sc[1] || 0];
  const out = evs.slice();
  for (const h of [true, false]) {
    const side = h ? 0 : 1;
    const idx = out.map((e, i) => (e.ty === "Goal" && !!e.h === h && !e.og ? i : -1)).filter((i) => i >= 0);
    const ogs = out.filter((e) => e.ty === "Goal" && !!e.h !== h && e.og).length; // autogol dell'altra squadra contano per questa
    let extra = idx.length + ogs - lim[side];
    for (let k = idx.length - 1; k >= 0 && extra > 0; k--, extra--) {
      const i = idx[k], e = out[i];
      out[i] = e.pen ? { t: e.t, a: e.a, h: e.h, ts: e.ts, ty: "MissedPenalty", n: e.n, id: e.id || null } : null;
    }
  }
  return out.filter(Boolean);
}
// l'intervallo non puo' arrivare prima di ~35 minuti dal fischio: una fonte in ritardo o un record sbagliato non lo fa comparire (2/12/2026: Bochum-Augsburg a 12' segnata "Intervallo")
const htEarly = (ms) => Number.isFinite(ms) && Date.now() - ms < 35 * 60000;
const ORIGIN = "https://matteogiampaoletti246-hue.github.io";
const BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const DOM = ["ita.1", "eng.1", "esp.1", "ger.1", "fra.1"];
const CUPS = ["uefa.champions", "uefa.europa", "uefa.europa.conf", "uefa.nations", "fifa.friendly"];
const LEGHE = DOM.concat(CUPS);
const TTL = 8;
const FMH = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "application/json,*/*", "Accept-Language": "en-US,en;q=0.9" };


// ---- LiveScore come ripiego del live (dopo FotMob): punteggio, stato, minuto ed eventi. Dati pubblici letti al volo, mai salvati.
// Si prende il piu' veloce: punteggio = il piu' alto tra le due fonti; se FotMob non ha ancora aperto la partita ma LiveScore si', la partita e' live;
// se FotMob non ha eventi (o meno gol del punteggio) gli eventi vengono da LiveScore (gol, gialli, cambi: solo i codici verificati).
const LSB = "https://prod-cdn-public-api.livescore.com/v1/api/app/";
const LSH = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1" };
// 10/12/2026: elenchi grandi (giorno intero di 365Scores/LiveScore, 1-10 MB di JSON): una sola lettura analizzata per indirizzo, condivisa dalle richieste in corso
// (prima ogni partita ne analizzava una copia sua: tante richieste insieme = memoria dell'isolato esaurita = errore 1102). Al massimo 6, validi quanto la loro cache.
const BIGJ = new Map();
function bigJson(url, ttl, load) {
  if (!(ttl >= 20)) return load();
  const h = BIGJ.get(url);
  if (h && Date.now() - h.t < Math.min(ttl, 120) * 1000) return h.p;
  const p = load();
  BIGJ.delete(url); BIGJ.set(url, { t: Date.now(), p });
  p.then((v) => { if (v == null) BIGJ.delete(url); }, () => BIGJ.delete(url));
  while (BIGJ.size > 6) BIGJ.delete(BIGJ.keys().next().value);
  return p;
}
async function lsGet(url, ttl) { return bigJson(url, ttl, () => lsGet0(url, ttl)); }
async function lsGet0(url, ttl) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 2000);
  try {
    const r = await fetch(url, { headers: LSH, signal: ctl.signal, cf: { cacheTtl: ttl, cacheEverything: true } });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
const lsFlat = (o, acc) => {
  if (Array.isArray(o)) o.forEach((v) => lsFlat(v, acc));
  else if (o && typeof o === "object") { if (o.IT != null) acc.push(o); Object.values(o).forEach((v) => (v && typeof v === "object") && lsFlat(v, acc)); }
  return acc;
};
// id FotMob di una squadra LiveScore: dal nome del badge (enet/<id>.png) oppure da Pids["1"] (badge senza id nel nome, es. RB Leipzig)
const lsIds = (t) => { const q = (t || [{}])[0] || {}; const r = []; const m = String(q.Img || "").match(/enet\/(\d+)\.png/); if (m) r.push(+m[1]); ((q.Pids || {})["1"] || []).forEach((v) => { if (/^\d+$/.test(String(v))) r.push(+v); }); return r; };
async function lsMerge(out, startIso) {
  try {
    if (!out.hi || !out.ai) return;
    const d = startIso ? new Date(startIso) : new Date();
    if (isNaN(d.getTime())) return;
    if (out.fin && out.ev && out.ev.length) return; // finita e completa: FotMob basta
    if (!out.st && !out.fin && d.getTime() - Date.now() > 15 * 60000) return; // ancora lontana dal fischio: niente risultato o eventi da prendere (e il file del giorno pesa sul calcolo)
    const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
    const day = await lsGet(LSB + "date/soccer/" + ymd + "/1?countryCode=GB&locale=en&MD=1", 10);
    if (!day) return;
    let ev0 = null;
    for (const st of day.Stages || []) {
      for (const x of st.Events || []) {
        if (lsIds(x.T1).includes(+out.hi) && lsIds(x.T2).includes(+out.ai)) { ev0 = x; break; }
      }
      if (ev0) break;
    }
    if (!ev0) return;
    const eps = String(ev0.Eps || "");
    const mm = eps.match(/^(\d+)(?:\+(\d+))?'?$/);
    const lsLive = !!mm || /^HT$/i.test(eps);
    const h = parseInt(ev0.Tr1, 10), a2 = parseInt(ev0.Tr2, 10);
    const hasSc = Number.isFinite(h) && Number.isFinite(a2);
    if (lsLive && !out.fin) {
      if (!out.st) { out.st = true; out.started = true; }
      if (/^HT$/i.test(eps) && !htEarly(d.getTime())) { out.ht = true; out.clk = "HT"; }
      else if (mm && !out.clk) out.clk = (mm[2] ? mm[1] + "+" + mm[2] : mm[1]) + "'";
    }
    if (hasSc && (lsLive || out.st) && !out.fin) {
      const cur = out.sc && out.sc[0] != null ? [+out.sc[0] || 0, +out.sc[1] || 0] : [0, 0];
      out.sc = [Math.max(cur[0], h), Math.max(cur[1], a2)];
      out.ls = 1;
    }
    // eventi: solo se mancano o FotMob ha meno gol del punteggio
    const goals = (out.ev || []).filter((e) => e.ty === "Goal").length;
    const tot = hasSc ? h + a2 : 0;
    if (ev0.Eid && (!(out.ev || []).length || goals < tot) && (lsLive || out.fin || out.st)) {
      const inc = await lsGet(LSB + "incidents/soccer/" + ev0.Eid + "?locale=en", 8);
      const ln = await lsGet(LSB + "lineups/soccer/" + ev0.Eid + "?locale=en", 30);
      if (inc) {
        const rows = lsFlat(inc.Incs, []).concat(ln ? lsFlat(ln.Subs, []) : []);
        const nm = (x) => ((x.Fn || "") + " " + (x.Ln || "")).trim() || x.Pn || "";
        const lsEv = [];
        rows.forEach((x) => {
          const side = x.Nm, mn = x.Min;
          if ((side !== 1 && side !== 2) || typeof mn !== "number") return;
          const add = x.MinEx || 0, base = { t: mn, a: add, h: side === 1, ts: mn * 100 + add };
          if (x.IT === 36 || x.IT === 37 || x.IT === 39) lsEv.push({ ...base, ty: "Goal", n: nm(x), id: null, as: null, aid: null, og: x.IT === 39, pen: x.IT === 37, sc: null });
          else if (x.IT === 43) lsEv.push({ ...base, ty: "Card", n: nm(x), id: null, cd: "Yellow" });
          else if (x.IT === 5) lsEv.push({ ...base, ty: "Substitution", n: nm(x), id: null, o: "", oid: null });
        });
        if (lsEv.length) {
          const lsGoals = lsEv.filter((q) => q.ty === "Goal");
          if (!(out.ev || []).length) out.ev = lsEv.sort((x, y) => x.ts - y.ts);
          else if (goals < lsGoals.length) out.ev = (out.ev || []).filter((e) => e.ty !== "Goal").concat(lsGoals).sort((x, y) => x.ts - y.ts);
          out.lsEv = 1;
        }
      }
    }
  } catch (e) { /* mai rompere /fx: si resta su FotMob */ }
}


// Righe di un'altra fonte + dati FotMob della stessa partita (formazione "simple"): stesso numero di maglia = stesso giocatore
function fmFill(t, fm, strict) {
  if (!fm) return t;
  const byNum = {};
  [...(fm.s || []), ...(fm.b || [])].forEach((p) => { if (p[1] != null) byNum[String(p[1])] = p; });
  const fix = (p) => { const f = p[1] != null ? byNum[String(p[1])] : null; return f && (!strict || samePerson(p[0], f[0])) ? [f[0], p[1], p[2], p[3], f[4], f[5], f[6], f[7], f[8]] : p; };
  return { f: t.f, s: t.s.map(fix), b: (t.b || []).map(fix), co: fm.co || t.co };
}

// Formazione di diretta.it -> righe nel formato FotMob (15/11/2026). Il numero di maglia non basta (diretta e FotMob possono avere numeri diversi, specie nelle
// nazionali): ogni giocatore si abbina per NOME, in quest'ordine: 1) formazione FotMob della stessa partita (numero + nome, poi solo nome); 2) rosa della squadra
// (`rosa/` del sito); 3) rosa e ultima formazione dalla pagina squadra FotMob (solo per chi resta senza id). Abbinamento solo se il nome e' unico: mai indovinato.
// Nome mostrato = nome intero FotMob (come nel resto dell'app), id e foto di FotMob; posizione in campo, numero e capitano restano di diretta.
async function dlFill(t, fm, tid) {
  const ph = (id) => (id ? "https://images.fotmob.com/image_resources/playerimages/" + id + ".png" : null);
  const fmRows = fm ? [...(fm.s || []), ...(fm.b || [])] : [];
  const uniq = (rows, name, get) => {
    let hit = rows.filter((q) => samePerson(get(q), name));
    if (hit.length > 1) { // "V. Milinkovic-Savic": vale chi ha nome intero con la stessa iniziale (non "Milinkovic-Savic" da solo)
      const ini = nKey(name)[0] ? nKey(name)[0][0] : "";
      const better = hit.filter((q) => { const k = nKey(get(q)); return k.length >= 3 && k[0][0] === ini; });
      if (better.length === 1) hit = better;
    }
    return hit.length === 1 ? hit[0] : null;
  };
  const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  // stessa iniziale + cognome uguale o scritto quasi uguale ("Yarmolyuk" / "Yarmoliuk", "Brereton Diaz" / "Brereton"): solo se unico
  const loose = (rows, name, get) => {
    const k = nKey(name);
    if (k.length < 2 || k[0].length !== 1) return null;
    const rest = k.slice(1).filter((x) => x.length >= 5);
    const hit = rows.filter((q) => {
      const g = nKey(get(q));
      if (g.length < 2 || g[0][0] !== k[0]) return false;
      const sur = g[g.length - 1];
      return rest.some((a) => a === sur || (a.length >= 6 && sur.length >= 6 && lev(a, sur) <= 2));
    });
    return hit.length === 1 ? hit[0] : null;
  };
  const solo = (rows, name, get) => { // nome singolo di diretta ("Cunha"): solo se e' l'ultimo nome di un unico giocatore della rosa
    const k = nKey(name);
    if (k.length !== 1 || k[0].length < 4) return null;
    const hit = rows.filter((q) => { const g = nKey(get(q)); return g.length && g[g.length - 1] === k[0]; });
    return hit.length === 1 ? hit[0] : null;
  };
  // rosa e pagina squadra si leggono UNA volta per squadra: la promessa e' condivisa da tutti i giocatori (prima il primo giocatore
  // metteva una lista vuota e gli altri, letti in parallelo, la trovavano gia' "pronta": Neymar, Coutinho... restavano senza id, 18/11/2026)
  let rosP = null, sqP = null;
  const loadRosa = () => rosP || (rosP = (async () => {
    try {
      const r = await fetch(SITE + "rosa/" + (Number(tid) % 100) + ".json", { cf: { cacheTtl: 3600, cacheEverything: true } });
      if (r.ok) return ((((await r.json()) || {})[String(tid)] || {}).p || []).filter((q) => q[0]);
    } catch (e) { /* senza rosa si passa alla fonte dopo */ }
    return [];
  })());
  const loadSquad = () => sqP || (sqP = (async () => {
    const sq = [];
    try {
      const T = await fmTeam(tid);
      if (T) {
        const add = (q) => { if (q && q.id && q.name && !sq.some((z) => z.id === q.id)) sq.push({ id: q.id, name: q.name, num: q.shirtNumber != null && q.shirtNumber !== "" ? +q.shirtNumber || null : null }); };
        T.mem.forEach(add);
        const ll = T.ll;
        if (ll) [...(ll.starters || []), ...(ll.subs || []), ...(ll.bench || [])].forEach(add);
      }
    } catch (e) { /* idem */ }
    return sq;
  })());
  // stesso numero di maglia nella rosa della squadra e almeno un nome in comune ("Tiago Coser" = "Tiago" n. 23, "Arthur Melo" = "Arthur" n. 6): solo se unico
  const byShirt = (rows, name, num, getName, getNum) => {
    if (num == null || num === "") return null;
    const k = nKey(name).filter((x) => x.length >= 3);
    const hit = rows.filter((q) => String(getNum(q)) === String(num) && (samePerson(getName(q), name) || nKey(getName(q)).some((x) => x.length >= 3 && k.includes(x))));
    return hit.length === 1 ? hit[0] : null;
  };
  const searchPlayers = async (name) => {
    const toks = String(name || "").split(/\s+/).filter((x) => x && !/^[A-Za-z]\.?$/.test(x));
    const terms = [...new Set([toks.join(" ").trim(), [...toks].sort((a, b) => b.length - a.length)[0] || ""])].filter((x) => x.length >= 3);
    const res = [];
    for (const term of terms) {
      try {
        const r = await fetch("https://www.fotmob.com/api/data/search/suggest?term=" + encodeURIComponent(term), { headers: FMH, cf: { cacheTtl: 3600, cacheEverything: true } });
        if (!r.ok) continue;
        const grp = ((await r.json()) || []).find((g) => g && g.title && g.title.key === "players");
        ((grp && grp.suggestions) || []).filter((q) => q.type === "player" && !q.isCoach && q.id && q.name).forEach((q) => { if (!res.some((z) => z.id === +q.id)) res.push({ id: +q.id, name: q.name }); });
      } catch (e) { /* prossimo termine */ }
      if (uniq(res, name, (q) => q.name) || loose(res, name, (q) => q.name)) break;
    }
    return res;
  };
  const one = async (p) => {
    const name = p[0], num = p[1];
    const byNum = num != null ? fmRows.find((q) => q[1] != null && String(q[1]) === String(num) && samePerson(q[0], name)) : null;
    const f = byNum || uniq(fmRows, name, (q) => q[0]);
    if (f && f[7]) return [f[0], num != null ? num : f[1], p[2], p[3], p[4] || f[4], f[5], f[6], f[7], f[8]];
    const R = await loadRosa();
    // 06/12/2026: prima le righe con id FotMob (foto e scheda vere); le righe con id interno (negativo) solo se nessuna FotMob corrisponde.
    // Senza questo ordine "Cucho Hernandez" (id interno) e "Juan Hernandez" (FotMob), la stessa persona in due righe, non erano piu' univoci e il giocatore restava senza foto e profilo.
    const find = (L) => uniq(L, name, (q) => q[1]) || solo(L, name, (q) => q[1]) || loose(L, name, (q) => q[1]) || byShirt(L, name, num, (q) => q[1], (q) => q[3]);
    const r = find(R.filter((q) => q[0] > 0)) || find(R);
    // id negativo = giocatore della rosa senza id FotMob (05/12/2026, W. Olvera di LDU de Quito: restava senza statistiche): vale come chiave per voto e scheda, niente foto
    if (r) return [r[1], num != null ? num : r[3], p[2], p[3], p[4], r[0] > 0 ? ph(r[0]) : null, null, r[0], r[2] === "GK" ? 0 : null];
    const Z = await loadSquad();
    const z = uniq(Z, name, (q) => q.name) || solo(Z, name, (q) => q.name) || loose(Z, name, (q) => q.name) || byShirt(Z, name, num, (q) => q.name, (q) => q.num);
    if (z) return [z.name, num != null ? num : z.num, p[2], p[3], p[4], ph(z.id), null, z.id, null];
    // ultima via: ricerca giocatori di FotMob per cognome (chi non e' in rosa ne' nella pagina squadra); valido solo se il nome e' unico (stessa iniziale e cognome)
    const sr = await searchPlayers(name);
    const w = uniq(sr, name, (q) => q.name) || loose(sr, name, (q) => q.name);
    if (w) return [w.name, num != null ? num : null, p[2], p[3], p[4], ph(w.id), null, w.id, null];
    return p;
  };
  const s = await Promise.all(t.s.map(one));
  const b = await Promise.all((t.b || []).map(one));
  // portiere segnato (posizione 0) solo se e' uno solo tra i titolari con quel ruolo
  const gk = s.filter((q) => q[8] === 0);
  if (gk.length > 1) gk.forEach((q) => { q[8] = null; });
  return { f: t.f, s, b, co: (fm && fm.co) || t.co };
}

// Pagina squadra FotMob (file grande): letta al massimo una volta ogni 30 minuti per squadra e per copia del worker, se ne tengono solo
// ultima formazione e rosa (al massimo 300 squadre). Prima ogni richiesta /fx la rileggeva fino a 4 volte e il worker superava il tempo di calcolo (errore 1102).
const FMTEAM = new Map();
function fmTeam(tid) {
  const k = String(tid || "");
  if (!k) return Promise.resolve(null);
  const h = FMTEAM.get(k);
  if (h && Date.now() - h.t < 1800000) return h.p;
  const p = (async () => {
    try {
      const r = await fetch("https://www.fotmob.com/api/data/teams?id=" + k + "&ccode3=ITA", { headers: FMH, cf: { cacheTtl: 1800, cacheEverything: true } });
      if (!r.ok) return null;
      const j = await r.json();
      const ll = (j.overview || {}).lastLineupStats || null;
      const mem = [];
      const sqd = (j.squad && (j.squad.squad || j.squad)) || [];
      (Array.isArray(sqd) ? sqd : []).forEach((g) => (Array.isArray(g.members) ? g.members : []).forEach((q) => { if (q && q.id && q.name) mem.push({ id: q.id, name: q.name, shirtNumber: q.shirtNumber }); }));
      return { ll, mem };
    } catch (e) { return null; }
  })();
  FMTEAM.delete(k); FMTEAM.set(k, { t: Date.now(), p });
  while (FMTEAM.size > 300) FMTEAM.delete(FMTEAM.keys().next().value);
  return p;
}

// Collegamento a tappeto (18/11/2026): QUALSIASI formazione (FotMob, ESPN, LiveScore, PitchAPI, ultima formazione, diretta) con giocatori senza id FotMob
// passa dallo stesso abbinamento di diretta (`dlFill`: rosa del sito, pagina squadra FotMob, ricerca; solo nomi unici). Cambiano solo nome intero, foto e id
// dei giocatori senza id; posizione, numero, voto e capitano restano quelli della fonte. Risultati ricordati 10 minuti (al massimo 600 giocatori).
const LINKED = new Map();
const FXLIVE = new Map(); // /fx delle partite live: 1 secondo (tanti telefoni che chiedono ogni secondo = un solo calcolo), al massimo 100
const PHMEM = new Map(); // /pf: i 100 pezzi idx:ph/<n> (capienza fissa: al massimo 100, uno per resto), 1 ora
const FBDAY = new Map(); // /f con FotMob giu': elenco del giorno da diretta.it, 10 secondi (al massimo 30)
const FXMEM = new Map(); // /fx delle partite lontane dal fischio: 5 minuti, al massimo 300
// /fx delle partite non iniziate con le due formazioni (22/11/2026): ultima risposta completa, in memoria (al massimo 300) e in KV `idx:fxpre/<id>`
// (scadenza 8 giorni, mai nel repository). KV si scrive solo quando la formazione cambia o ogni 30 minuti (poche scritture al giorno).
const FXPRE = new Map();
const FXPRE_RUN = new Set();
const fxFull = (t) => !!(t && Array.isArray(t.s) && t.s.length >= 11);
async function fxPreGet(id, env) {
  const m = FXPRE.get(id);
  if (m) return m;
  const kv = env && env.ROSE;
  if (!kv) return null;
  try {
    const r = await kv.get("idx:fxpre/" + id, "json");
    if (!r || !r.body || !r.lu) return null;
    const e = { t: r.t || 0, ko: r.ko || 0, body: r.body, lu: r.lu, sig: r.sig || "", kvT: r.t || 0 };
    FXPRE.set(id, e); while (FXPRE.size > 150) FXPRE.delete(FXPRE.keys().next().value);
    return e;
  } catch (e) { return null; }
}
function fxPreSave(id, env, ctx, out, g2, stt, body) {
  try {
    if (out.st || out.fin || (g2 && g2.started) || !fxFull(out.h) || !fxFull(out.a)) return;
    const ko = Date.parse((g2 && g2.matchTimeUTCDate) || (stt && stt.utcTime) || "");
    if (!ko) return;
    const now = Date.now();
    const lu = { h: out.h, a: out.a, ty: out.ty || null, luSrc: out.luSrc || null };
    const sig = String(out.ty || "") + "|" + [out.h, out.a].map((t) => t.s.map((p) => p[0] + "#" + p[1] + "#" + p[2] + "#" + p[3]).join(",")).join("/");
    const old = FXPRE.get(id);
    const kvT = old ? old.kvT || 0 : 0;
    const write = !old || old.sig !== sig || now - kvT > 30 * 60000;
    FXPRE.delete(id); FXPRE.set(id, { t: now, ko, body, lu, sig, kvT: write ? now : kvT });
    while (FXPRE.size > 150) FXPRE.delete(FXPRE.keys().next().value);
    const kv = env && env.ROSE;
    if (write && kv) {
      const ttl = Math.max(3600, Math.min(8 * 86400, Math.round((ko - now) / 1000) + 6 * 3600));
      const p = kv.put("idx:fxpre/" + id, JSON.stringify({ t: now, ko, sig, lu, body }), { expirationTtl: ttl }).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    }
  } catch (e) { /* mai rompere /fx */ }
}
async function linkMissing(t, tid) {
  if (!t || !tid) return t;
  const rows = [...(t.s || []), ...(t.b || [])].filter((p) => p && !p[7] && p[0]);
  if (!rows.length) return t;
  const key = (p) => tid + "|" + p[0] + "|" + (p[1] == null ? "" : p[1]);
  const todo = rows.filter((p) => { const h = LINKED.get(key(p)); return !h || Date.now() - h.t > 600000; });
  if (todo.length) {
    const got = await dlFill({ f: t.f, s: todo, b: [] }, null, tid).catch(() => null);
    todo.forEach((p, i) => {
      const g = got && got.s && got.s[i];
      LINKED.delete(key(p));
      LINKED.set(key(p), { t: Date.now(), v: g && g[7] ? [g[0], g[5], g[7]] : null });
      while (LINKED.size > 600) LINKED.delete(LINKED.keys().next().value);
    });
  }
  const fix = (p) => {
    if (!p || p[7] || !p[0]) return p;
    const h = LINKED.get(key(p));
    if (!h || !h.v) return p;
    const q = p.slice();
    q[0] = h.v[0]; q[5] = q[5] || h.v[1]; q[7] = h.v[2];
    return q;
  };
  return { ...t, s: (t.s || []).map(fix), b: (t.b || []).map(fix) };
}

// ---- Formazioni da ESPN dove FotMob non le ha (verificato il 07/11/2026: ESPN da' modulo, titolari con ruolo e lato, panchina).
// Competizioni FotMob -> ESPN controllate una per una; si aggiungono solo dopo aver visto le formazioni vere.
// 14/11/2026: non piu' solo queste 4. Per ogni altra competizione si cerca la partita nel tabellone generale di ESPN ("all": nazionali, amichevoli,
// Nations League, qualificazioni, coppe e campionati), per orario + nomi; la formazione si legge solo se ESPN ha gia' i 11 titolari (starter).
const ESPN_LU0 = { 9682: "concacaf.central.american.cup", 137: "sco.tennents", 179: "sco.challenge", 9906: "mex.w.1" };
// 05/12/2026: mappa tiri e statistiche live anche per le competizioni che l'archivio gia' legge da ESPN (stesso elenco di `tiri_espn.py`, id FotMob -> codice ESPN;
// es. LigaPro Ecuador 246 = ecu.1, assente dal tabellone generale "all"). Se nella lega non si trova la partita si ripiega su "all" (espnMatch0).
const ESPN_LU = { 111: "ned.2", 140: "esp.2", 86: "ita.2", 274: "col.1", 8814: "bra.2", 110: "fra.2", 273: "chi.1", 120: "chn.1", 268: "bra.1", 63: "rus.1", 71: "tur.1", 109: "eng.4", 131: "per.1", 112: "arg.1", 299: "conmebol.sudamericana", 85: "den.1", 135: "gre.1", 223: "jpn.1", 536: "ksa.1", 146: "ger.2", 48: "eng.2", 108: "eng.3", 9441: "usa.open", 189: "rou.1", 130: "usa.1", 230: "mex.1", 9067: "bra.copa_do_brazil", 87: "esp.1", 55: "ita.1", 47: "eng.1", 61: "por.1", 54: "ger.1", 53: "fra.1", 45: "conmebol.libertadores", 59: "nor.1", 57: "ned.1", 40: "bel.1", 9305: "arg.copa", 73: "uefa.europa", 235: "ned.cup", 38: "aut.1", 114: "fifa.friendly", 209: "ger.dfb_pokal", 132: "eng.fa", 138: "esp.copa_del_rey", 10199: "fifa.worldq.conmebol", 10198: "fifa.worldq.concacaf", 134: "fra.coupe_de_france", 42: "uefa.champions", 289: "caf.nations", 133: "eng.league_cup", 141: "ita.coppa_italia", 10196: "fifa.worldq.caf", 123: "sco.2", 67: "swe.1", 113: "aus.1", 142: "eng.trophy", 10197: "fifa.worldq.afc", 10607: "uefa.euroq", 126: "irl.1", 246: "ecu.1", 199: "par.1", 144: "bol.1", 339: "ven.1", 127: "isr.1", 69: "sui.1", 9080: "kor.1", 77: "fifa.world", ...ESPN_LU0 };
// profondita' dal ruolo ESPN (G, CD-L, LB, DM, CM, LM, AM, F, CF-R...), lato da L/R: stesse coordinate 0-1 di FotMob
function espnXY(ab) {
  const a = String(ab || "").toUpperCase();
  const core = a.replace(/-(L|R)$/, "");
  const x = core === "G" ? 0.05 : /^(CD|CB|LB|RB|SW|D)$/.test(core) ? 0.25 : /^(LWB|RWB|WB)$/.test(core) ? 0.32 : /^(DM|LDM|RDM)$/.test(core) ? 0.42 : /^(CM|LM|RM|M)$/.test(core) ? 0.55 : /^(AM|LAM|RAM|CAM)$/.test(core) ? 0.68 : 0.85;
  const y = /-L$/.test(a) ? 0.35 : /-R$/.test(a) ? 0.65 : /^L/.test(core) ? 0.12 : /^R/.test(core) ? 0.88 : 0.5;
  return [x, y];
}
// partita ESPN (stessa di FotMob: orario + nomi) e lettore con timeout: usata da formazioni e statistiche
// abbinamento FotMob -> ESPN ricordato 30 minuti (al massimo 400): il calendario ESPN di due giorni e' un file grande e leggerlo a ogni richiesta
// faceva superare al worker il tempo di calcolo (risposte 503 e formazioni mancanti, 18/11/2026)
const ESPN_MEMO = new Map();
async function espnMatch(g2) {
  const mk = String(g2.matchId || "") + "|" + (g2.matchTimeUTCDate || "");
  const hit = ESPN_MEMO.get(mk);
  if (hit && Date.now() - hit.t < 1800000) return hit.v;
  const v = await espnMatch0(g2);
  ESPN_MEMO.delete(mk); ESPN_MEMO.set(mk, { t: Date.now(), v });
  while (ESPN_MEMO.size > 400) ESPN_MEMO.delete(ESPN_MEMO.keys().next().value);
  return v;
}
async function espnMatch0(g2) {
  const lg0 = ESPN_LU[g2.parentLeagueId] || ESPN_LU[g2.leagueId] || "all";
  const r0 = await espnMatch1(g2, lg0);
  return r0 || (lg0 !== "all" ? await espnMatch1(g2, "all") : null);
}
async function espnMatch1(g2, lg) {
  const when = g2.matchTimeUTCDate ? new Date(g2.matchTimeUTCDate) : null;
  if (!when || isNaN(when.getTime())) return null;
  const E = "https://site.api.espn.com/apis/site/v2/sports/soccer/" + lg + "/";
  const get = async (u, ttl) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    try { const r = await fetch(u, { signal: ctl.signal, cf: { cacheTtl: ttl, cacheEverything: true } }); return r.ok ? await r.json() : null; } catch (e) { return null; } finally { clearTimeout(t); }
  };
  // ESPN raggruppa le partite per giorno americano: una gara alle 02:00 UTC sta nel giorno prima
  const day = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const sbs = await Promise.all([day(when), day(new Date(when.getTime() - 86400000))].map((d) => get(E + "scoreboard?limit=1000&dates=" + d, 60)));
  const hn = g2.homeTeam && g2.homeTeam.name, an = g2.awayTeam && g2.awayTeam.name;
  const evs = sbs.flatMap((sb) => (sb && sb.events) || []);
  const sides = (e) => { const c = ((e.competitions || [])[0] || {}).competitors || []; return [c.find((q) => q.homeAway === "home"), c.find((q) => q.homeAway === "away")]; };
  // prima: orario vicino e nomi di casa e ospite uguali; poi: stesso orario esatto (15') e almeno una squadra uguale ("UAE" / "United Arab Emirates")
  let ev = evs.find((e) => { const [H, A] = sides(e); return H && A && Math.abs(new Date(e.date).getTime() - when.getTime()) <= 6 * 3600000 && uSame(H.team && H.team.displayName, hn) && uSame(A.team && A.team.displayName, an); });
  if (!ev) ev = evs.find((e) => { const [H, A] = sides(e); return H && A && Math.abs(new Date(e.date).getTime() - when.getTime()) <= 15 * 60000 && (uSame(H.team && H.team.displayName, hn) || uSame(A.team && A.team.displayName, an)) && !(uNorm(H.team && H.team.displayName) === uNorm(an)); });
  return ev ? { E, ev, get } : null;
}
// Statistiche ESPN (seconda fonte, richiesta utente 16/11/2026: FotMob pubblica statistiche e momentum solo dopo ~4-6 minuti di gioco, ESPN le ha dal 1'):
// solo se FotMob non ne ha. Stesso formato delle righe FotMob [chiave, titolo, casa, ospite, totCasa, totOspite, formato]; solo Totale (nessun tempo).
async function espnStats(out, g2) {
  try {
    const m = await espnMatch(g2);
    if (!m) return;
    const sm = await m.get(m.E + "summary?event=" + m.ev.id, 8);
    const T = (((sm || {}).boxscore || {}).teams || []);
    const th = T.find((q) => q.homeAway === "home"), ta = T.find((q) => q.homeAway === "away");
    if (!th || !ta) return;
    const v = (t, n) => { const x = (t.statistics || []).find((q) => q.name === n); const n2 = x ? parseFloat(x.displayValue) : NaN; return Number.isFinite(n2) ? n2 : null; };
    const row = (key, title, hn, an, fmt) => { const a = v(th, hn), b = v(ta, an || hn); return a == null || b == null ? null : [key, title, a, b, null, null, fmt || "integer"]; };
    const frac = (key, title, okn, totn) => { const a = v(th, okn), b = v(ta, okn), ta2 = v(th, totn), tb = v(ta, totn); return a == null || b == null || !(ta2 || tb) ? null : [key, title, a, b, ta2, tb, "integerWithPercentage"]; };
    const pos = v(th, "possessionPct"), posA = v(ta, "possessionPct");
    const groups = [
      ["top_stats", "Top stats", [pos != null && posA != null ? ["BallPossesion", "Ball possession", Math.round(pos), Math.round(posA), null, null, "integer"] : null, row("total_shots", "Total shots", "totalShots"), row("ShotsOnTarget", "Shots on target", "shotsOnTarget"), row("corners", "Corners", "wonCorners"), row("Offsides", "Offsides", "offsides")]],
      ["shots", "Shots", [row("blocked_shots", "Blocked shots", "blockedShots")]],
      ["passes", "Passes", [row("passes", "Passes", "totalPasses"), frac("accurate_passes", "Accurate passes", "accuratePasses", "totalPasses"), frac("long_balls_accurate", "Long balls", "accurateLongBalls", "totalLongBalls"), frac("accurate_crosses", "Accurate crosses", "accurateCrosses", "totalCrosses")]],
      ["defense", "Defence", [row("matchstats.headers.tackles", "Tackles", "totalTackles"), row("interceptions", "Interceptions", "interceptions"), row("clearances", "Clearances", "totalClearance"), row("keeper_saves", "Keeper saves", "saves")]],
      ["discipline", "Discipline", [row("yellow_cards", "Yellow cards", "yellowCards"), row("red_cards", "Red cards", "redCards"), row("fouls", "Fouls committed", "foulsCommitted")]],
    ].map((g) => [g[0], g[1], g[2].filter(Boolean)]).filter((g) => g[2].length);
    if (!groups.length) return;
    out.stats = { All: groups, FirstHalf: null, SecondHalf: null };
    out.stSrc = "espn";
  } catch (e) { /* mai rompere /fx */ }
}
async function espnLineups(out, g2) {
  try {
    const mt = await espnMatch(g2);
    if (!mt) return;
    const { E, ev, get } = mt;
    const sm = await get(E + "summary?event=" + ev.id, 20);
    const side = (ha) => {
      const r = ((sm && sm.rosters) || []).find((q) => q.homeAway === ha);
      const ro = (r && r.roster) || [];
      const st = ro.filter((p) => p.starter);
      if (st.length !== 11) return null;
      const nm = (p) => (p.athlete && (p.athlete.displayName || p.athlete.fullName)) || "";
      const mk = (p, xy) => [nm(p), p.jersey != null ? +p.jersey || p.jersey : null, xy ? xy[0] : null, xy ? xy[1] : null, false, null, null, null, null];
      return { f: r.formation || null, s: st.map((p) => mk(p, espnXY(p.position && p.position.abbreviation))), b: ro.filter((p) => !p.starter && nm(p)).map((p) => mk(p, null)), co: null };
    };
    const h = side("home"), a = side("away");
    if (h && a) { out.h = h; out.a = a; out.luSrc = "espn"; if (!out.ty) out.ty = "standard"; }
  } catch (e) { /* mai rompere /fx */ }
}

// ---- Formazioni da PitchAPI (14/11/2026): il worker non ha la chiave, le scrive il workflow `formazioni.yml` (formazioni_kv.py) su Cloudflare KV
// `idx:lu/<id partita FotMob>` = { c: 1 se ufficiali, h, a } nello stesso formato di /fx (coordinate PitchAPI = quelle FotMob, verificato il 14/11/2026).
async function pitchLineups(out, fmId, env) {
  try {
    if (!env || !env.ROSE || !fmId) return;
    const v = await env.ROSE.get("idx:lu/" + fmId, "json");
    if (v && v.c && v.h && v.a && (v.h.s || []).length === 11 && (v.a.s || []).length === 11) { out.h = v.h; out.a = v.a; out.luSrc = "pitchapi"; if (!out.ty) out.ty = "standard"; }
  } catch (e) { /* mai rompere /fx */ }
}

// ---- Formazioni da LiveScore dove FotMob ed ESPN non le hanno. Solo il formato completo: modulo (Fo, es. [4,4,2]) e posto in campo di
// ogni titolare (Fp "riga:colonna", riga 1 = portiere). Verificato il 07/11/2026 su 23 partite contro FotMob: modulo uguale 39 volte su 46,
// colonne numerate da destra a sinistra (108 file su 131), quindi y = 1 - colonna/(n+1). Senza Fo/Fp (solo nomi) nessun campo: mai posti inventati.
const LS_MEMO = new Map();
async function lsLineups(out, startIso, started) {
  try {
    if (!out.hi || !out.ai) return;
    const d = startIso ? new Date(startIso) : null;
    if (!d || isNaN(d.getTime())) return;
    const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
    // abbinamento ricordato 30 minuti (stesso motivo di ESPN_MEMO: il file del giorno di LiveScore e' grande)
    const lk = out.hi + "|" + out.ai + "|" + ymd;
    const lh = LS_MEMO.get(lk);
    let eid = null;
    if (lh && lh.v && Date.now() - lh.t < 1800000) eid = lh.v;
    else {
      const day = await lsGet(LSB + "date/soccer/" + ymd + "/1?countryCode=GB&locale=en&MD=1", 60);
      for (const st of (day && day.Stages) || []) {
        for (const x of st.Events || []) {
          if (lsIds(x.T1).includes(+out.hi) && lsIds(x.T2).includes(+out.ai)) { eid = x.Eid; break; }
        }
        if (eid) break;
      }
      if (day && eid) { LS_MEMO.delete(lk); LS_MEMO.set(lk, { t: Date.now(), v: eid }); while (LS_MEMO.size > 400) LS_MEMO.delete(LS_MEMO.keys().next().value); }
    }
    if (!eid) return;
    const ln = await lsGet(LSB + "lineups/soccer/" + eid + "?locale=en", 30);
    const nm = (p) => ((p.Fn || "") + " " + (p.Ln || "")).trim() || p.Snm || "";
    const mk = (p, xy) => [nm(p), p.Snu != null ? +p.Snu || p.Snu : null, xy ? xy[0] : null, xy ? xy[1] : null, false, null, null, null, null];
    // solo i nomi ufficiali (niente Fo/Fp): 11 titolari = chi non e' panchina (Pos 5) ne' allenatore (Pos 10); niente posti in campo
    const names = (nb) => {
      const t = ((ln && ln.Lu) || []).find((q) => q.Tnb === nb);
      const ps = (t && t.Ps) || [];
      const st = ps.filter((p) => p.Pos !== 5 && p.Pos !== 10 && nm(p));
      if (st.length !== 11) return null;
      const coach = ps.find((p) => p.Pos === 10);
      return { f: null, l: 1, s: st.map((p) => mk(p, null)), b: ps.filter((p) => p.Pos === 5 && nm(p)).map((p) => mk(p, null)), co: coach && nm(coach) ? { id: null, n: nm(coach), cc: null } : null };
    };
    const side = (nb) => {
      const t = ((ln && ln.Lu) || []).find((q) => q.Tnb === nb);
      if (!t || !Array.isArray(t.Fo) || !t.Fo.length) return null;
      const ps = t.Ps || [];
      const st = ps.filter((p) => /^\d+:\d+$/.test(String(p.Fp || "")));
      if (st.length !== 11 || t.Fo.reduce((a, b) => a + b, 0) !== 10) return null;
      const R = t.Fo.length + 1;
      const per = {};
      st.forEach((p) => { const r = +String(p.Fp).split(":")[0]; per[r] = (per[r] || 0) + 1; });
      if (per[1] !== 1 || t.Fo.some((n, i) => per[i + 2] !== n)) return null;
      const s = st.map((p) => {
        const [r, c] = String(p.Fp).split(":").map(Number);
        return mk(p, [0.05 + ((r - 1) / (R - 1)) * 0.8, 1 - c / (per[r] + 1)]);
      });
      const coach = ps.find((p) => p.Pos === 10);
      return { f: t.Fo.join("-"), s, b: ps.filter((p) => p.Pos === 5 && nm(p)).map((p) => mk(p, null)), co: coach && nm(coach) ? { id: null, n: nm(coach), cc: null } : null };
    };
    // LiveScore non dice se la formazione e' ufficiale: prima del fischio sul suo sito e' "probabile" (21/11/2026, verificato coi campi della risposta:
    // nessun segnale di conferma). Quindi da LiveScore: PROBABILE fino al calcio d'inizio, ufficiale solo a partita iniziata. Mai "ufficiale" per default.
    const lsTy = started ? "standard" : "predicted";
    const h = side(1), a = side(2);
    if (h && a) { out.h = h; out.a = a; out.luSrc = "livescore"; out.ty = lsTy; return; }
    const hl = names(1), al = names(2);
    if (hl && al) { out.h = hl; out.a = al; out.luSrc = "livescore"; out.luList = 1; out.ty = lsTy; }
  } catch (e) { /* mai rompere /fx */ }
}

// Formazione a soli nomi: portiere e numeri di maglia dalla rosa della squadra (rosa/ sul sito, dati FotMob/fonti gia' verificati).
// Portiere segnato (p[8] = 0) solo se tra gli 11 ce n'e' esattamente uno con ruolo GK; numero solo se la fonte non lo da'. Mai indovinati.
const SITE = "https://matteogiampaoletti246-hue.github.io/tiri-dati/";
const nKey = (s) => String(s || "").replace(/ł/gi, "l").replace(/ø/gi, "o").replace(/æ/gi, "ae").replace(/ß/g, "ss").replace(/[đð]/gi, "d").replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
// "Delprato" = "Enrico Del Prato", "Ndicka" = "Evan N'Dicka": il nome corto e' l'ultima parte del nome intero con gli spazi tolti (07/12/2026).
// Almeno 5 lettere; con iniziale ("E. Delprato") deve coincidere con quella del nome intero.
function tailMatch(a, b) {
  let x = nKey(a);
  const y = nKey(b);
  if (!x.length || y.length < 2) return false;
  let ini = null;
  if (x.length > 1 && x[0].length === 1) { ini = x[0]; x = x.slice(1); }
  const s = x.join("");
  if (s.length < 5) return false;
  for (let i = y.length - 1; i >= 1; i--) {
    const t = y.slice(i).join("");
    if (t === s) return !ini || y[0][0] === ini;
    if (t.length > s.length) break;
  }
  return false;
}
function samePerson(a, b) {
  const x = nKey(a), y = nKey(b);
  if (!x.length || !y.length) return false;
  if (tailMatch(a, b) || tailMatch(b, a)) return true;
  const X = new Set(x), Y = new Set(y);
  const inn = (A, B) => [...A].every((t) => B.has(t));
  if ((inn(X, Y) || inn(Y, X)) && Math.min(X.size, Y.size) >= 2) return true;
  if (x.join(" ") === y.join(" ")) return true;
  // "R. Teixeira" / "Rui Teixeira": stesso cognome e stessa iniziale
  return x[x.length - 1] === y[y.length - 1] && x[0][0] === y[0][0] && x[x.length - 1].length > 2;
}
async function rosaMark(t, tid) {
  try {
    if (!t || !tid) return t;
    const r = await fetch(SITE + "rosa/" + (Number(tid) % 100) + ".json", { cf: { cacheTtl: 3600, cacheEverything: true } });
    if (!r.ok) return t;
    const rows = (((await r.json()) || {})[String(tid)] || {}).p || [];
    const find = (n) => { const hit = rows.filter((q) => samePerson(q[1], n)); return hit.length === 1 ? hit[0] : null; };
    const fix = (p) => { const q = find(p[0]); const o = p.slice(); if (q && o[1] == null && q[3] != null) o[1] = q[3]; if (q && q[0] > 0 && !o[7]) { o[7] = q[0]; o[5] = o[5] || "https://images.fotmob.com/image_resources/playerimages/" + q[0] + ".png"; } o._r = q ? q[2] : null; return o; };
    const s = t.s.map(fix), b = (t.b || []).map(fix);
    const gks = s.filter((p) => p._r === "GK");
    if (gks.length === 1) gks[0][8] = 0;
    const clean = (p) => p.slice(0, 9);
    return { ...t, s: s.map(clean), b: b.map(clean) };
  } catch (e) { return t; }
}

// ---- Formazioni ufficiali dalla UEFA (Champions, Europa League, Conference League): escono prima che su FotMob.
// Dati pubblici letti al volo e mai salvati. Coordinate verificate su 10 squadre contro FotMob: profondita' = y/1000, laterale = 1 - x/1000.
const UEFA = "https://match.uefa.com/v5/";
const UEFA_COMP = { ucl: 1, uel: 14, uecl: 2019 };
const UH = { "User-Agent": "ScalperLab/1.0", "Accept": "application/json" };
async function uefaGet(path, ttl) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(UEFA + path, { headers: UH, signal: ctl.signal, cf: { cacheTtl: ttl, cacheEverything: true } });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
const uNorm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\b(fc|ac|as|sc|afc|fk|cf|ssc|us|rc|sk|ks|bk|if|sv|vfl|vfb|tsg|1|ogc|rb|og|de|cd|ca|ud|nk|hnk|fcsb)\b/g, " ").replace(/\s+/g, " ").trim();
const uSame = (a, b) => {
  const x = uNorm(a), y = uNorm(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const tx = x.split(" ").filter((t) => t.length > 3), ty = y.split(" ");
  return tx.some((t) => ty.includes(t));
};
// Partita UEFA da squadre e data (la lista della competizione si tiene in cache 5 minuti)
// 09/12/2026: errore 1102 (limite CPU) quando tanti telefoni chiedevano le formazioni insieme: l'elenco di 400 partite veniva riletto e analizzato a ogni richiesta.
// Ora l'elenco (solo id, orario e nomi) e l'id trovato restano in memoria a capienza fissa e una sola richiesta alla volta li calcola.
const UF_LIST = new Map(), UF_HIT = new Map();
async function uefaList(comp, year) {
  const key = comp + "/" + year, e = UF_LIST.get(key);
  if (e && Date.now() - e.t < 300000) return e.p;
  const p = (async () => {
    let all = [];
    for (let off = 0; off < 400; off += 200) {
      const part = await uefaGet("matches?competitionId=" + comp + "&seasonYear=" + year + "&limit=200&offset=" + off + "&order=ASC", 300);
      if (!Array.isArray(part)) { if (!all.length) return null; break; }
      all = all.concat(part.map((m) => ({ id: m.id, t: m.kickOffTime && m.kickOffTime.dateTime ? new Date(m.kickOffTime.dateTime).getTime() : 0, h: m.homeTeam && m.homeTeam.internationalName, a: m.awayTeam && m.awayTeam.internationalName })));
      if (part.length < 200) break;
    }
    return all;
  })();
  UF_LIST.delete(key); UF_LIST.set(key, { t: Date.now(), p });
  while (UF_LIST.size > 6) UF_LIST.delete(UF_LIST.keys().next().value);
  const r = await p;
  if (!r) UF_LIST.delete(key);
  return r;
}
async function uefaFind(lg, h, a, koIso) {
  const comp = UEFA_COMP[lg], d = new Date(koIso);
  if (!comp || isNaN(d.getTime())) return null;
  const hk = lg + "|" + h + "|" + a + "|" + koIso, hh = UF_HIT.get(hk);
  if (hh) return hh;
  const year = d.getUTCFullYear() + (d.getUTCMonth() >= 6 ? 1 : 0);
  const all = (await uefaList(comp, year)) || [];
  const hit = all.find((m) => {
    return Math.abs(m.t - d.getTime()) < 6 * 3600000 && uSame(m.h, h) && uSame(m.a, a);
  });
  if (hit) { UF_HIT.set(hk, hit.id); while (UF_HIT.size > 200) UF_HIT.delete(UF_HIT.keys().next().value); }
  return hit ? hit.id : null;
}
// Formazione UEFA -> stessa forma di FotMob ([nome, n., profondita', laterale, capitano, foto, voto, id]); nomi, id e foto di FotMob se il numero di maglia coincide
function uefaTeam(t, fmT) {
  const field = (t && t.field) || [];
  if (field.length !== 11) return null;
  const byNum = {};
  [...((fmT && fmT.starters) || []), ...((fmT && fmT.subs) || [])].forEach((p) => { if (p && p.shirtNumber != null) byNum[String(p.shirtNumber)] = p; });
  const nm = (pl) => (pl.translations && pl.translations.displayName && (pl.translations.displayName.EN || Object.values(pl.translations.displayName)[0])) || pl.internationalName || "";
  const ph = (id) => id ? "https://images.fotmob.com/image_resources/playerimages/" + id + ".png" : null;
  const mk = (e, x, y) => {
    const f = byNum[String(e.jerseyNumber)];
    return [f && f.name ? f.name : nm(e.player), e.jerseyNumber, x, y, e.type === "CAPTAIN", f ? ph(f.id) : null, null, f ? f.id : null];
  };
  // righe: le posizioni UEFA possono essere leggermente sfalsate (4-2-3-1 con y 248/251/252...): si raggruppano le profondita' vicine (< 0.06) e si portano alla media
  const out = field.filter((e) => e.fieldCoordinate.y > 100).map((e) => e.fieldCoordinate.y / 1000).sort((x, y) => x - y);
  const cl = [];
  out.forEach((v) => { const c = cl[cl.length - 1]; if (c && v - c[c.length - 1] < 0.06) c.push(v); else cl.push([v]); });
  const snap = (d) => { if (d <= 0.1) return d; const c = cl.find((q) => d >= q[0] - 1e-9 && d <= q[q.length - 1] + 1e-9); return Math.round((c.reduce((x, y) => x + y, 0) / c.length) * 1000) / 1000; };
  const f = cl.map((c) => c.length).join("-");
  const co = ((t.coaches || [])[0] || {}).person;
  return {
    f, s: field.map((e) => mk(e, snap(e.fieldCoordinate.y / 1000), Math.round((1 - e.fieldCoordinate.x / 1000) * 1000) / 1000)),
    b: (t.bench || []).map((e) => mk(e, 0, 0)),
    co: co ? { id: null, n: nm(co) || co.internationalName || null, cc: co.countryCode || null } : null,
  };
}

// ---- Momentum calcolato dai tiri (09/12/2026, regola fissa): FotMob non risponde (401), Sofascore blocca il worker (403 "challenge") e nessun'altra fonte
// (ESPN, LiveScore, diretta.it, 365Scores, PitchAPI) pubblica il momentum. Si ricava dai tiri veri con minuto (xG dove c'e', altrimenti peso fisso): per ogni minuto la
// pressione di ogni squadra e' la somma dei suoi tiri pesati, che si spengono con la distanza in minuti; valore = differenza casa - ospite (-100..100, positivo = casa,
// come FotMob). Senza tiri con minuto resta null (la scheda Momentum si nasconde, mai inventato). Se FotMob torna, vale il suo momentum vero (`mo` non nullo).
function shotMomentum(sh, hi, ai, fin, cur) {
  const pts = (sh || []).filter((x) => x && x[0] != null && Number.isFinite(+x[0]) && (Number(x[2]) === Number(hi) || Number(x[2]) === Number(ai)))
    .map((x) => ({ t: (+x[0]) + (+x[1] || 0) * 0.5, h: Number(x[2]) === Number(hi), w: Math.max(0.05, Number.isFinite(+x[13]) && x[13] != null ? +x[13] : 0.07) }));
  // partita LIVE: il Momentum c'e' dal primo minuto (12/12/2026, regola fissa), anche con 0-2 tiri: pressione zero = linea al centro, si muove appena arriva il primo tiro.
  // Finita: serve almeno 3 tiri con minuto, altrimenti la scheda si nasconde.
  if (pts.length < 3 && (fin || cur == null)) return null;
  // live: la curva arriva solo al minuto giocato (`cur`, dal cronometro), poi si allunga man mano; finita: almeno fino al 90'
  const last = pts.length ? Math.ceil(Math.max(...pts.map((q) => q.t))) : 0;
  const end = fin ? Math.max(90, last) : cur != null ? Math.max(cur, 1) : last + 1;
  const out = [];
  for (let m = 0; m <= end; m++) {
    let H = 0, A = 0;
    for (const q of pts) { const f = q.w * Math.exp(-Math.abs(m - q.t) / 4); if (q.h) H += f; else A += f; }
    out.push({ minute: m, value: Math.round(100 * Math.tanh((H - A) / 0.3)) });
  }
  return out;
}

function cors(req, extra) {
  const o = req.headers.get("Origin");
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=" + TTL, ...extra };
  if (o === ORIGIN) { h["Access-Control-Allow-Origin"] = ORIGIN; h["Vary"] = "Origin"; }
  return h;
}

async function espn(path, ttl) {
  const r = await fetch(BASE + path, { headers: { "User-Agent": "Mozilla/5.0" }, cf: { cacheTtl: ttl || TTL, cacheEverything: true } });
  if (!r.ok) throw new Error("ESPN " + r.status);
  return r.json();
}

function scoreboard(j, lg) {
  return (j.events || []).map((e) => {
    const c = (e.competitions || [{}])[0], t = e.status && e.status.type || {};
    const cp = (c.competitors || []).reduce((a, x) => { a[x.homeAway] = x; return a; }, {});
    return {
      lg, id: e.id, d: e.date, st: (t.name === "STATUS_DELAYED" && !(e.status && e.status.clock > 0)) ? "pre" : t.state, nm: t.name, det: t.shortDetail, clk: e.status && e.status.displayClock,
      hl: cp.home && cp.home.team && cp.home.team.logo, al: cp.away && cp.away.team && cp.away.team.logo,
      h: cp.home && cp.home.team && cp.home.team.displayName, a: cp.away && cp.away.team && cp.away.team.displayName,
      sh: cp.home && cp.home.score, sa: cp.away && cp.away.score,
    };
  });
}

function compactRoster(r) {
  return {
    side: r.homeAway, formation: r.formation,
    players: (r.roster || []).map((p) => ({
      n: p.athlete && p.athlete.displayName, id: p.athlete && p.athlete.id, img: p.athlete && p.athlete.headshot && p.athlete.headshot.href, j: p.jersey, st: p.starter, in: p.subbedIn, out: p.subbedOut,
      pos: p.position && p.position.abbreviation, fp: p.formationPlace,
      s: (p.stats || []).reduce((a, x) => { a[x.name] = x.value; return a; }, {}),
    })),
  };
}

function summary(j) {
  const comp = ((j.header || {}).competitions || [{}])[0] || {};
  const cp = (comp.competitors || []).reduce((a, x) => { a[x.homeAway] = x; return a; }, {});
  const teams = ((j.boxscore || {}).teams || []).map((t) => ({
    side: t.homeAway, id: t.team && t.team.id,
    s: (t.statistics || []).reduce((a, x) => { a[x.name] = x.displayValue; return a; }, {}),
  }));
  return {
    status: comp.status, sh: cp.home && cp.home.score, sa: cp.away && cp.away.score,
    hid: cp.home && cp.home.team && cp.home.team.id, aid: cp.away && cp.away.team && cp.away.team.id,
    venue: (j.gameInfo || {}).venue, officials: (j.gameInfo || {}).officials, attendance: (j.gameInfo || {}).attendance,
    form: ((j.boxscore || {}).form || []).map((f) => ({ id: f.team && f.team.id, r: (f.events || []).map((x) => x.gameResult || "").join("") })),
    teams, rosters: (j.rosters || []).map(compactRoster),
    events: (j.keyEvents || []).map((e) => ({
      id: e.id, t: e.type && e.type.type, tx: e.text, min: e.clock && e.clock.displayValue, sec: e.clock && e.clock.value, p: e.period && e.period.number,
      team: e.team && e.team.id, goal: e.scoringPlay, pl: (e.participants || []).map((x) => x.athlete && x.athlete.displayName),
    })),
    comm: (j.commentary || []).slice(-80).map((c) => ({ min: c.time && c.time.displayValue, sec: c.time && c.time.value, tx: c.text, t: c.play && c.play.type && c.play.type.type, team: c.play && c.play.team && c.play.team.displayName, p: c.play && c.play.period && c.play.period.number })),
  };
}


// ================= RIPIEGO SENZA FOTMOB (1/12/2026) =================
// FotMob rifiuta con 401 le richieste del worker: elenco del giorno e dettaglio partita arrivano da diretta.it (stato, punteggio, minuto, eventi) e ESPN
// (punteggio, stato, eventi e statistiche), LiveScore dove ha gli id delle squadre. Appena FotMob risponde di nuovo si usa solo lui (FM_DOWN scade dopo 40 s).
const ALTMEM = new Map(); // risposte di ripiego di /fx (al massimo 120)
let FM_DOWN = 0;
const fmDown = () => Date.now() - FM_DOWN < 40000;
const fmFail = () => { FM_DOWN = Date.now(); };
const FM_LG = { "serie a": 55, "premier league": 47, "laliga": 87, "bundesliga": 54, "ligue 1": 53, "champions league": 42, "europa league": 73, "conference league": 10216 };
const fbLeague = (lg) => {
  const m = String(lg || "").split(":");
  const name = (m.length > 1 ? m.slice(1).join(":") : m[0]).split(" - ")[0].trim().toLowerCase();
  if (m.length > 1 && /^europa$/i.test(m[0].trim()) && FM_LG[name] && /champions|europa|conference/.test(name)) return FM_LG[name];
  if (m.length > 1 && /^(italia|inghilterra|spagna|germania|francia)$/i.test(m[0].trim()) && FM_LG[name] && !/champions|europa|conference/.test(name)) return FM_LG[name];
  return 0;
};
// 19/12/2026: Celta Vigo-Atletico Madrid (LaLiga) veniva abbinata a "Celtiga-Atletico Arteixo" (Tercera RFEF, 19/12 16:00) per somiglianza dei nomi e finiva
// "finita 0-0" nel giorno sbagliato. Regola fissa: una partita di una lega senior non si abbina MAI a una di serie minore, femminile o giovanile, ne' a un'altra lega.
const FB_LOWER = /tercera|federaci|segunda rfef|femmin|youth|giovanil|primavera|riserve|reserves|\bu ?\d{2}\b|amateur|regionalliga|lega pro|serie d\b/i;
const FB_SENIOR = new Set([...Object.values(FM_LG), 140, 86, 48, 108, 109, 61, 57, 38, 40, 135, 63, 64, 65]);
// Il controllo costa poco solo se la lega del feed si ricava UNA volta per partita (xl, xlow) e dentro i cicli resta un confronto di numeri:
// 19/12/2026 calcolarla per ogni coppia (partite x righe) ha dato errore 1102 (limite di calcolo) su tutto /fx.
const fbLgInfo = (lgn) => ({ xl: Number(fbLeague(lgn)) || 0, xlow: FB_LOWER.test(String(lgn || "")) });
const fbLgOk = (info, fm) => {
  fm = Number(fm);
  if (info.xl && fm && info.xl !== fm) return false;
  if (info.xlow && FB_SENIOR.has(fm)) return false;
  return true;
};
async function fbDayList(dt) {
  const L = await dlDay(dt);
  const day = dt.slice(0, 4) + "-" + dt.slice(4, 6) + "-" + dt.slice(6, 8);
  let G = [];
  try { G = await giorniDay(day); } catch (e) { G = []; }
  const used = new Set();
  // 1) abbinamento stretto (entrambe le squadre simili); 2) per chi resta fuori: stesso minuto di inizio e unica coppia possibile (nomi italiani di diretta:
  // "Stoccarda"/"VfB Stuttgart"), purche' almeno una squadra assomigli un poco
  const pick = new Map();
  L.forEach((x, i) => {
    let g = null, bs = 0;
    const li = fbLgInfo(x.lg);
    G.forEach((r) => {
      if (used.has(r[0])) return;
      const t1 = Date.parse(r[2]);
      if (!Number.isFinite(t1) || Math.abs(t1 - x.ts * 1000) > 14400000) return; // fino a 4 ore: partite iniziate in ritardo (Man United-Coventry 05/12/2026: 95 minuti) si abbinano alla loro riga, non a un'altra partita allo stesso minuto
      if (!fbLgOk(li, r[1])) return;
      const a = dlSim(x.h, r[5]), b = dlSim(x.a, r[6]);
      if (a >= 0.6 && b >= 0.6 && a + b > bs) { bs = a + b; g = r; }
    });
    if (g) { used.add(g[0]); pick.set(i, g); }
  });
  L.forEach((x, i) => {
    if (pick.has(i)) return;
    const li = fbLgInfo(x.lg);
    const c = G.filter((r) => !used.has(r[0]) && Math.abs(Date.parse(r[2]) - x.ts * 1000) <= 300000 && fbLgOk(li, r[1])).map((r) => ({ r, a: dlSim(x.h, r[5]), b: dlSim(x.a, r[6]) })).filter((q) => Math.max(q.a, q.b) >= 0.45 && q.a + q.b >= 0.55).sort((p, q) => q.a + q.b - (p.a + p.b));
    if (c[0] && !(c[1] && c[0].a + c[0].b - (c[1].a + c[1].b) < 0.15)) { used.add(c[0].r[0]); pick.set(i, c[0].r); }
  });
  const rowsL = L.map((x, i) => {
    const live = x.ab === "2", fin = x.ab === "3";
    const sc = (live || fin) && x.sh !== "" && x.sa !== "" ? x.sh + " - " + x.sa : null;
    // stessa partita nel feed FotMob di ieri/oggi/domani (giorni/<data>.json): si usa il suo id, gli id delle squadre e il campionato, cosi' tutto resta come con FotMob
    const g = pick.get(i) || null;
    return { id: g ? String(g[0]) : "dl" + x.mid + "_" + x.ts, l: g ? g[1] : fbLeague(x.lg), h: x.h, a: x.a, hi: g ? g[3] : null, ai: g ? g[4] : null, t: new Date(x.ts * 1000).toISOString(), f: fin, s: live || fin, sc, lt: live ? dlMinute(x) : null, fb: 1, lgn: x.lg };
  });
  // 03/12/2026: partite FINITE del calendario (giorni/, giorni_arch/) che diretta.it non elenca (giorni passati, campionati che non copre): stesso formato,
  // con id FotMob e campionato veri, cosi' l'app ritrova la partita e chiede il dettaglio (/fx dall'archivio) anche con FotMob fermo
  G.forEach((r) => {
    if (used.has(r[0]) || r[8] !== "f") return;
    rowsL.push({ id: String(r[0]), l: r[1], h: r[5], a: r[6], hi: r[3], ai: r[4], t: r[2], f: true, s: true, sc: r[7] || null, lt: null, fb: 1, lgn: "" });
  });
  return rowsL;
}
// id FotMob -> squadre e orario, dai file giorni/<data>.json del sito (feed FotMob di ieri/oggi/domani, scritti da risultati.py): serve quando l'app non manda i nomi
const GIORNI_MEM = new Map();
async function giorniDay(day) {
  const now = Date.now();
  let e = GIORNI_MEM.get(day);
  if (!e || now - e.t > 300000) {
    let m = e ? e.m : [];
    try {
      let r = await fetch(ORIGIN + "/tiri-dati/giorni/" + day + ".json", { cf: { cacheTtl: 300, cacheEverything: true } });
      // 03/12/2026: i file giorni/ coprono pochi giorni; i giorni passati sono in giorni_arch/ (stessa forma): servono a ritrovare id FotMob e campionato di qualsiasi partita passata
      if (!r.ok) r = await fetch(ORIGIN + "/tiri-dati/giorni_arch/" + day + ".json", { cf: { cacheTtl: 3600, cacheEverything: true } });
      if (r.ok) m = (await r.json()).m || [];
    } catch (x) { /* si tiene il vecchio */ }
    e = { t: now, m }; GIORNI_MEM.delete(day); GIORNI_MEM.set(day, e);
    while (GIORNI_MEM.size > 14) GIORNI_MEM.delete(GIORNI_MEM.keys().next().value);
  }
  return e.m;
}
async function giorniFind(id, kIso) {
  const now = Date.now();
  // 3/12/2026: oltre domani il file del giorno non si cercava (partite di domenica senza formazioni il giovedi'): con l'orario noto si parte dal suo giorno
  const kt = kIso ? Date.parse(kIso) : NaN;
  const days = [];
  if (kt === kt) [0, -1, 1].forEach((d) => days.push(new Date(kt + d * 86400000 + 3600000).toISOString().slice(0, 10)));
  [-1, 0, 1, 2, 3, 4, 5, 6, 7].forEach((dd) => days.push(new Date(now + dd * 86400000 + 3600000).toISOString().slice(0, 10)));
  for (const day of [...new Set(days)]) {
    const m = await giorniDay(day);
    const r = m.find((x) => String(x[0]) === String(id));
    if (r) return { k: r[2], h: r[5], a: r[6], hi: r[3], ai: r[4], fm: r[1] };
  }
  return null;
}
// Ultima formazione di una squadra dal NOSTRO archivio (arch/ + partite/, scritti da risultati.py): serve quando nessuna fonte ha la formazione (FotMob 401, coppe e
// campionati minori non coperti da diretta/LiveScore/ESPN). Dati veri della sua ultima partita finita nella stessa competizione; nessun voto, mai inventata.
// Posti in campo: ordine dei posizionamenti FotMob (`st`: id, nome, maglia, posizione, voto) e modulo della partita; lato destro = y alto (stessa convenzione di LiveScore).
const ARCH_MEM = new Map();
async function archJson(path, gz) {
  const h = ARCH_MEM.get(path);
  if (h && Date.now() - h.t < (gz ? 600000 : 1800000)) return h.p;
  const p = (async () => {
    try {
      const r = await fetch(SITE + path, { cf: { cacheTtl: 1800, cacheEverything: true } });
      if (!r.ok) return null;
      return gz ? await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).json() : await r.json();
    } catch (e) { return null; }
  })();
  ARCH_MEM.delete(path); ARCH_MEM.set(path, { t: Date.now(), p });
  // 10/12/2026: memoria dell'isolato (limite ~128 MB, errore 1102 intermittente): ogni archivio gz decompresso pesa decine di MB una volta analizzato, quindi al massimo 2
  // (prima 6); i file piccoli (arch/, lxi/) fino a 14
  for (const g of [true, false]) {
    const ks = [...ARCH_MEM.keys()].filter((k) => k.endsWith(".gz") === g);
    for (let i = 0; i < ks.length - (g ? 2 : 14); i++) ARCH_MEM.delete(ks[i]);
  }
  return p;
}
// id FotMob dei giocatori fuori (infortunati/squalificati), scritti da infortuni.py su KV idx:injfm; 10 minuti in memoria
let INJFM = { t: 0, s: new Set() };
async function injFmSet(env) {
  if (Date.now() - INJFM.t < 600000) return INJFM.s;
  let ids = [];
  try { const v = env && env.ROSE ? JSON.parse((await env.ROSE.get("idx:injfm")) || "{}") : {}; ids = Array.isArray(v.ids) ? v.ids : []; } catch (e) { ids = []; }
  INJFM = { t: Date.now(), s: new Set(ids.map(Number)) };
  return INJFM.s;
}
async function archLastXI(fm, tid, kickIso, env) {
  if (!fm || !tid) return null;
  const out = await injFmSet(env);
  const y = new Date(kickIso).getUTCFullYear();
  const sks = [y + "-" + (y + 1), (y - 1) + "-" + y, String(y), String(y - 1)];
  for (const sk of sks) {
    // 10/12/2026: file piccoli lxi/ (ultime_xi.py) al posto dell'archivio della stagione (5-10 MB di JSON da decomprimere: errore 1102 sulle partite del weekend)
    const X = await archJson("lxi/" + fm + "/" + sk + ".json", false);
    const mine = X && Array.isArray(X[String(tid)]) ? X[String(tid)].filter((x) => String(x[0]) < kickIso) : [];
    if (!mine.length) continue;
    let best = null;
    for (const f of mine.slice(0, 3)) {
      const L = { f: f[1], st: f[2] };
      const st = L.st;
      if (!st || st.length !== 11) continue;
      const gk = st.filter((q) => Number(q[3]) === 11);
      const rest = st.filter((q) => Number(q[3]) !== 11).sort((p, q) => Number(p[3]) - Number(q[3]));
      const parts = String(L.f || "").split("-").map(Number);
      if (gk.length !== 1 || !parts.length || parts.some((n) => !(n > 0)) || parts.reduce((u, v) => u + v, 0) !== 10) continue;
      const nOut = st.filter((q) => out.has(Number(q[0]))).length; // titolari oggi infortunati/squalificati: meglio una distinta senza di loro
      if (best && nOut >= best.n) continue;
      const ph2 = (id) => (id ? "https://images.fotmob.com/image_resources/playerimages/" + id + ".png" : null);
      const row = (q, x, y2) => [q[1], q[2] != null && q[2] !== "" ? (+q[2] || q[2]) : null, x, y2, false, ph2(q[0]), null, q[0], null];
      const s = [row(gk[0], 0.05, 0.5)];
      let i = 0;
      parts.forEach((n, r) => {
        const x = parts.length === 1 ? 0.5 : 0.25 + r * (0.6 / (parts.length - 1));
        rest.slice(i, i + n).forEach((q, k) => s.push(row(q, x, 1 - (k + 1) / (n + 1))));
        i += n;
      });
      best = { n: nOut, v: { f: L.f, s, b: [], co: null } };
      if (!nOut) return best.v;
    }
    if (best) return best.v;
  }
  return null;
}
// Partita FINITA dal nostro archivio (arch/ + partite/), quando FotMob non risponde (03/12/2026): stessa forma di /fx con formazioni e voti, statistiche dei
// giocatori (`pl`), mappa tiri (`sh`), statistiche di squadra, eventi e arbitro, per qualsiasi stagione archiviata (anche passate).
// Serve `l` (id FotMob della competizione) e, se nota, `s` (stagione) nella richiesta; senza `l` si prova la partita-del-giorno (giorniFind).
const ST_GROUPS = ["shots", "expected_goals", "passes", "defense", "duels", "discipline", "physical_metrics", "attack"];
async function fxArch(id, q) {
  const lid = String(q.l || "");
  if (!/^\d+$/.test(lid)) return null;
  const y = new Date(q.k || Date.now()).getUTCFullYear() || new Date().getUTCFullYear();
  const sks = q.s ? [String(q.s)] : [y + "-" + (y + 1), (y - 1) + "-" + y, String(y), String(y - 1)].concat(q.k ? [] : [1, 2, 3, 4, 5].flatMap((n) => [(y - n) + "-" + (y - n + 1), String(y - n)]));
  let P = null, rec = null, A = null, sk = null;
  for (const k of sks) {
    const pp = await archJson("partite/" + lid + "/" + k + ".json.gz", true);
    const r = pp && pp.m && pp.m[String(id)];
    if (r && (r.h || r.p || r.s || r.e)) { P = pp; rec = r; sk = k; break; }
  }
  if (!rec) return null;
  A = await archJson("arch/" + lid + "/" + sk + ".json", false);
  const fx = A && Array.isArray(A.fix) ? A.fix.find((f) => String(f[0]) === String(id)) : null;
  const mm = fx && /^(\d+)\s*-\s*(\d+)$/.exec(String(fx[5] || ""));
  const ph = (pid) => (pid ? "https://images.fotmob.com/image_resources/playerimages/" + pid + ".png" : null);
  const lineup = (L) => {
    if (!L || !Array.isArray(L.st) || !L.st.length) return null;
    const row = (p, x, yy) => [p[1], p[2] != null && p[2] !== "" ? (+p[2] || p[2]) : null, x, yy, p[5] === "C", ph(p[0]), p[4] != null ? p[4] : null, p[0], null];
    const gk = L.st.filter((p) => Number(p[3]) === 11), rest = L.st.filter((p) => Number(p[3]) !== 11).sort((a, b) => Number(a[3]) - Number(b[3]));
    const parts = String(L.f || "").split("-").map(Number);
    const bench = (L.sb || []).map((p) => row(p, null, null));
    if (L.st.length === 11 && gk.length === 1 && parts.length && !parts.some((n) => !(n > 0)) && parts.reduce((u, v) => u + v, 0) === 10) {
      const sRows = [row(gk[0], 0.05, 0.5)];
      let i = 0;
      parts.forEach((n, r) => {
        const x = parts.length === 1 ? 0.5 : 0.25 + r * (0.6 / (parts.length - 1));
        rest.slice(i, i + n).forEach((p, k) => sRows.push(row(p, x, 1 - (k + 1) / (n + 1))));
        i += n;
      });
      return { f: L.f, s: sRows, b: bench, co: L.co || null };
    }
    return { f: L.f || null, s: L.st.map((p) => row(p, null, null)), b: bench, co: L.co || null, l: 1 };
  };
  const out = { t: Date.now(), hi: rec.h && rec.h.id ? Number(rec.h.id) : q.hi || null, ai: rec.a && rec.a.id ? Number(rec.a.id) : q.ai || null, h: lineup(rec.h), a: lineup(rec.a), ty: "standard", sh: [], mo: null, alt: 1, arch: 1, st: true, started: true, fin: true, clk: "FT", src: "archivio", luSrc: "archivio" };
  if (mm) out.sc = [+mm[1], +mm[2]];
  if (out.h && out.h.l) out.luList = 1;
  // eventi nel formato di /fx
  const inSide = {}; // nome -> id dalla distinta, per ricollegare l'assistente
  [rec.h, rec.a].forEach((L) => L && [...(L.st || []), ...(L.sb || [])].forEach((p) => { inSide[String(p[1]).toLowerCase()] = p[0]; }));
  const ev = [];
  (rec.e || []).forEach((e) => {
    const t = Number(e.time) || 0, a = Number(e.overloadTime) || 0, base = { t, a, h: !!e.isHome, ts: t * 100 + a };
    if (e.type === "Goal") { const as = e.assistStr ? String(e.assistStr).replace(/^assist by\s*/i, "") : null; ev.push({ ...base, ty: "Goal", n: e.nameStr || (e.p && e.p[1]) || "", id: e.p ? e.p[0] : null, as, aid: as ? inSide[as.toLowerCase()] || null : null, og: /own/i.test(e.goalDescription || ""), pen: /penalty/i.test(e.goalDescription || "") }); }
    else if (e.type === "Card") ev.push({ ...base, ty: "Card", n: e.nameStr || (e.p && e.p[1]) || "", id: e.p ? e.p[0] : null, cd: /red/i.test(e.card || "") ? "Red" : "Yellow" });
    else if (e.type === "Substitution") { const sw = e.swap || []; if (sw[0] && sw[1]) ev.push({ ...base, ty: "Substitution", n: sw[0].name || "", id: sw[0].id ? +sw[0].id : null, o: sw[1].name || "", oid: sw[1].id ? +sw[1].id : null }); }
  });
  if (ev.length) out.ev = ev.sort((x, y2) => x.ts - y2.ts);
  // statistiche di squadra: le voci [null, null] aprono un nuovo gruppo (ordine originale FotMob)
  if (rec.s && typeof rec.s === "object") {
    const groups = [];
    let cur = ["top_stats", "top_stats", []];
    groups.push(cur);
    const pct = (v) => { const m = /^(-?[\d.]+)\s*\((\d+)%\)$/.exec(String(v)); return m ? m : null; };
    Object.entries(rec.s).forEach(([k, v]) => {
      if (!Array.isArray(v)) return;
      if (v[0] == null && v[1] == null) { cur = [k, k, []]; groups.push(cur); return; }
      if (v[0] == null || v[1] == null) return;
      const ph0 = pct(v[0]), pa0 = pct(v[1]);
      const num = (x, m) => (m ? Number(m[1]) : Number(x));
      const fmt = ph0 || pa0 ? "integerWithPercentage" : /^\d+\.\d+$/.test(String(v[0])) || /^\d+\.\d+$/.test(String(v[1])) ? "double" : "integer";
      cur[2].push([k, k, num(v[0], ph0), num(v[1], pa0), ph0 ? Math.round(Number(ph0[1]) * 100 / Number(ph0[2])) : null, pa0 ? Math.round(Number(pa0[1]) * 100 / Number(pa0[2])) : null, fmt]);
    });
    const All = groups.filter((g) => g[2].length);
    if (All.length) { out.stats = { All, FirstHalf: null, SecondHalf: null }; out.stSrc = "archivio"; }
  }
  if (Array.isArray(rec.sx) && rec.sx.length) {
    // /fx: colonna 3 = NOME del giocatore (l'archivio ha l'id, in coda); squadra (colonna 2) come numero, uguale a `hi`
    const nm = {};
    [rec.h, rec.a].forEach((L) => L && [...(L.st || []), ...(L.sb || [])].forEach((p) => { nm[String(p[0])] = p[1]; }));
    out.sh = rec.sx.map((r) => [r[0], r[1], Number(r[2]), nm[String(r[3])] || (r[19] != null && nm[String(r[19])]) || "", ...r.slice(4, 19)]);
    out.shSrc = "archivio";
  }
  // statistiche dei giocatori (stessa forma di dlPlayerStats): { idGiocatore: [nome, idSquadra, portiere, gruppi] }
  if (rec.p && typeof rec.p === "object") {
    const pl = {};
    [[out.h, out.hi, rec.h], [out.a, out.ai, rec.a]].forEach(([t, tid, L]) => {
      if (!t || !L) return;
      const names = {};
      [...(L.st || []), ...(L.sb || [])].forEach((p) => { names[String(p[0])] = [p[1], Number(p[3]) === 11]; });
      Object.keys(names).forEach((pid) => {
        const v = rec.p[pid];
        if (!v || !Object.keys(v).length) return;
        const gk = names[pid][1];
        const by = {};
        DLK.forEach(([k, , tot, fm]) => {
          if (v[k] == null) return;
          if (!gk && DLGK.has(k)) return;
          const t2 = tot != null ? v[k + "_t"] : null;
          by[k] = [k, DLF[k] || k, v[k], t2 != null ? t2 : null, t2 != null ? fm : fm === "fractionWithPercentage" ? "integer" : fm || "integer"];
        });
        const groups = Object.keys(DLG).map((g) => [g, DLT[g], DLG[g].map((k) => by[k]).filter(Boolean)]).filter((g) => g[2].length);
        if (groups.length) pl[pid] = [names[pid][0], tid, gk ? 1 : 0, groups];
      });
    });
    if (Object.keys(pl).length) { out.pl = pl; out.plSrc = "archivio"; }
  }
  if (rec.i && rec.i.ref) out.ref = { n: rec.i.ref };
  if (rec.i && rec.i.st) out.stad = rec.i.st;
  if (!out.h && !out.a && !out.pl && !out.stats && !(out.ev || []).length && !out.sh.length) return null;
  return out;
}
// dove la fonte alternativa non ha formazione, voti o statistiche (partite oltre la finestra di diretta/ESPN) si usa l'archivio
function fxArchMerge(o, A) {
  if (!A) return o;
  if (!o) return A;
  const out = { ...o };
  const hasRatings = (t) => !!(t && (t.s || []).some((p) => p && p[6] != null));
  // partita FINITA con statistiche per giocatore nell'archivio (id FotMob, tutte le voci): vince l'archivio anche se ESPN/diretta hanno una formazione completa,
  // altrimenti la tendina giocatore resta senza numeri (le fonti terze non hanno le statistiche di ogni giocatore con i nostri id) (05/12/2026)
  // ...ma solo se l'archivio e' piu' ricco della fonte viva (una partita appena finita puo' avere nell'archivio un'istantanea parziale: pochi giocatori, poche voci)
  const plRows = (x) => Object.keys(x || {}).reduce((n, k) => n + (x[k][3] || []).reduce((m, g) => m + (g[2] || []).length, 0), 0);
  const archPl = !!(A.pl && Object.keys(A.pl).length >= 11 && !A.luList && plRows(A.pl) >= plRows(o.pl));
  if (!archPl && A.pl && o.pl) { out.pl = { ...o.pl }; Object.keys(A.pl).forEach((k) => { if (!out.pl[k] || plRows({ x: [0, 0, 0, A.pl[k][3]] }) > plRows({ x: [0, 0, 0, out.pl[k][3]] })) out.pl[k] = A.pl[k]; }); }
  if (A.h && A.a && (archPl || !fxFull(o.h) || !fxFull(o.a) || !hasRatings(o.h) || !out.pl)) { out.h = A.h && !A.h.co && o.h && o.h.co ? { ...A.h, co: o.h.co } : A.h; out.a = A.a && !A.a.co && o.a && o.a.co ? { ...A.a, co: o.a.co } : A.a; out.luSrc = "archivio"; out.ty = "standard"; if (A.luList) out.luList = 1; if (A.pl) { out.pl = A.pl; out.plSrc = "archivio"; } }
  const nRows = (x) => (x && x.All ? x.All.reduce((n, g) => n + g[2].length, 0) : 0);
  if (A.stats && nRows(A.stats) > nRows(o.stats)) { out.stats = A.stats; out.stSrc = "archivio"; }
  if ((A.sh || []).length && (A.sh || []).length >= (o.sh || []).length) { out.sh = A.sh; out.shSrc = "archivio"; out.hi = A.hi; out.ai = A.ai; }
  if ((A.ev || []).length && !(o.ev || []).length) out.ev = A.ev;
  if (A.ref && !o.ref) out.ref = A.ref;
  if (A.stad && !o.stad) out.stad = A.stad;
  if (!out.sc && A.sc) out.sc = A.sc;
  return out;
}

// dettaglio partita senza FotMob: stesso formato di /fx (stato, risultato, minuto, eventi, statistiche), senza formazioni
// posti in campo per formazioni ufficiali senza coordinate (copia di pos/near del percorso FotMob, usata dal percorso senza FotMob)
const xyNo = (t) => !t || (t.s || []).some((p) => p[2] == null);
function xyPos(t, src) {
                if (!t || !src || xyNo(src)) return null;
                const rows = (t.s || []).map((p) => { const q = (src.s || []).find((x) => x[2] != null && samePerson(x[0], p[0])); return q ? [p[0], p[1] != null ? p[1] : q[1], q[2], q[3], p[4] || q[4], p[5] || q[5], p[6] || q[6], p[7] || q[7], p[8] != null ? p[8] : q[8]] : null; });
                return rows.length === 11 && rows.every(Boolean) ? { ...t, f: t.f || src.f, s: rows } : null;
}
              
// ALLENATORI (11/12/2026): le formazioni di ESPN/PitchAPI/365Scores non hanno l'allenatore e quella di diretta.it veniva scartata. Ordine: la fonte della partita,
// poi diretta.it e le altre fonti lette, poi l'ultimo allenatore visto per quella squadra (KV `idx:co/<id squadra>`, scadenza 120 giorni, valido se la partita
// e' entro 60 giorni da quando lo abbiamo visto). Mai inventato: senza nessuna di queste resta senza.
const COMEM = new Map();
const coSurname = (n) => String(n || "").trim().split(/\s+/).pop().toLowerCase();
async function coachFill(out, cands, env, ctx, iso) {
  const kv = env && env.ROSE;
  const day = Date.parse(iso || "") || Date.now();
  for (const [side, tid] of [["h", out.hi], ["a", out.ai]]) {
    const t = out[side];
    if (!t || !Array.isArray(t.s) || !t.s.length) continue;
    const key = tid ? "idx:co/" + tid : null;
    let c = t.co && t.co.n ? t.co : null;
    if (!c) c = (cands || []).map((x) => x && x[side] && x[side].co).find((q) => q && q.n) || null;
    if (c && key) {
      const old = COMEM.get(key) || null;
      const same = old && coSurname(old.n) === coSurname(c.n);
      if (!old || (!same && day >= (old.d || 0)) || (same && c.n.length > old.n.length)) {
        const rec = { n: c.n, cc: c.cc || null, d: day };
        COMEM.set(key, rec); while (COMEM.size > 400) COMEM.delete(COMEM.keys().next().value);
        if (kv && !(same && old && day - (old.d || 0) < 20 * 86400000 && c.n.length <= old.n.length)) { const pr = kv.put(key, JSON.stringify(rec), { expirationTtl: 120 * 86400 }).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(pr); }
      }
    }
    if (!c && key) {
      let r = COMEM.get(key) || null;
      if (!r && kv) { r = await kv.get(key, "json").catch(() => null); if (r) COMEM.set(key, r); }
      if (r && r.n && Math.abs(day - (r.d || 0)) <= 60 * 86400000) c = { id: null, n: r.n, cc: r.cc || null };
    }
    if (c && !(t.co && t.co.n)) out[side] = { ...t, co: { id: c.id || null, n: c.n, cc: c.cc || null } };
  }
}
async function fxAlt(id, q, env) {
  // anche con i nomi in mano si cercano gli id FotMob delle squadre: servono per collegare giocatori e foto
  // 3/12/2026: l'app manda hi/ai = id delle squadre dell'app (slug, es. "atletico-madrid"), ma rosa del sito, pagina squadra e archivio vogliono l'id FotMob (numerico):
  // con lo slug i giocatori restavano senza id, foto e voto (formazioni "spogliate"). Solo gli id numerici valgono; gli altri si ricavano dal file del giorno.
  const fmNum = (x) => (/^\d+$/.test(String(x == null ? "" : x)) ? String(x) : null);
  q = { ...q, hi: fmNum(q.hi), ai: fmNum(q.ai) };
  if (!/^dl/.test(String(id)) && (!(q.h && q.a && q.k) || !q.hi || !q.ai)) { const g = await giorniFind(id, q.k).catch(() => null); if (g) q = { ...q, h: q.h || g.h, a: q.a || g.a, k: q.k || g.k, hi: q.hi || fmNum(g.hi), ai: q.ai || fmNum(g.ai) }; }
  let hn = q.h || "", an = q.a || "", ts = Number(q.ts) || (q.k ? Math.floor(Date.parse(q.k) / 1000) : 0), rec = null;
  const dm = String(id).match(/^dl([A-Za-z0-9]+)_(\d{9,11})$/);
  if (dm) { ts = Number(dm[2]); rec = await dlFind(dm[1], ts); if (rec) { hn = rec.h; an = rec.a; } }
  if (!ts || !hn || !an) return null;
  const iso = new Date(ts * 1000).toISOString();
  const g2 = { matchId: String(id), matchTimeUTCDate: iso, homeTeam: { name: hn }, awayTeam: { name: an }, started: false, finished: false, ...(/^\d+$/.test(String(q.l || "")) ? { leagueId: Number(q.l) } : {}) };
  const stt = { utcTime: iso };
  if (!rec) { // abbinamento per orario e nomi nel feed del giorno
    const list = await dlDay(new Date(ts * 1000 + 3600000).toISOString().slice(0, 10).replace(/-/g, ""));
    const c = list.filter((x) => Math.abs(x.ts - ts) <= 3600).map((x) => ({ x, v: (dlSim(hn, x.h) + dlSim(an, x.a)) / 2, a: dlSim(hn, x.h), b: dlSim(an, x.a) })).sort((p, r) => r.v - p.v);
    if (c[0] && c[0].a >= 0.4 && c[0].b >= 0.4 && c[0].v >= 0.55 && !(c[1] && c[0].v - c[1].v < 0.08)) rec = c[0].x;
  }
  const out = { t: Date.now(), hi: q.hi || null, ai: q.ai || null, h: null, a: null, ty: "unavailable", sh: [], mo: null, alt: 1 };
  if (rec) {
    const live = rec.ab === "2", fin = rec.ab === "3";
    out.st = live || fin; out.fin = fin; out.started = out.st;
    if (out.st && rec.sh !== "" && rec.sa !== "") out.sc = [parseInt(rec.sh, 10) || 0, parseInt(rec.sa, 10) || 0];
    if (live) {
      const mn = dlMinute(rec);
      if (mn === "HT") { out.ht = true; out.clk = "HT"; } else if (mn) out.clk = mn.replace("'", "’");
      g2.started = true;
    }
    if (fin) { g2.started = true; g2.finished = true; out.clk = "FT"; }
    out.src = "diretta";
  }
  // ESPN: punteggio, stato e minuto dove diretta non c'e' o e' piu' indietro; statistiche e eventi (seconda fonte)
  let em = null;
  try { em = await espnMatch(g2); } catch (e) { em = null; }
  if (em && em.ev) {
    const c = ((em.ev.competitions || [])[0] || {}).competitors || [], H = c.find((x) => x.homeAway === "home"), A = c.find((x) => x.homeAway === "away");
    const ty = (em.ev.status && em.ev.status.type) || {};
    const live = ty.state === "in" && !(ty.name === "STATUS_DELAYED" && !((em.ev.status || {}).clock > 0)), fin = ty.state === "post" && ty.completed !== false, h = parseInt(H && H.score, 10), a = parseInt(A && A.score, 10);
    if (live || fin) {
      if (!out.st) { out.st = true; out.started = true; out.src = "espn"; }
      if (fin && !out.fin) { out.fin = true; out.clk = "FT"; }
      if (live && !out.clk) { const dc = String((em.ev.status || {}).displayClock || ""); const mm = dc.match(/^(\d+)(?:\+(\d+))?/); if (/half\s*-?\s*time/i.test(String(ty.description || ""))) { out.ht = true; out.clk = "HT"; } else if (mm) out.clk = (mm[2] ? mm[1] + "+" + mm[2] : mm[1]) + "’"; }
      if (Number.isFinite(h) && Number.isFinite(a)) { const cur = out.sc || [0, 0]; out.sc = [Math.max(cur[0], h), Math.max(cur[1], a)]; }
    }
  }
  if (!out.st && !out.fin && !em && !rec && !(out.hi && out.ai)) return null; // 10/12/2026: con gli id delle squadre si prosegue (365Scores, LiveScore, ultima formazione): Twente-Sparta restava senza formazione
  g2.started = !!out.st; g2.finished = !!out.fin;
  let smMemo;
  const getSm = async () => { if (smMemo === undefined) smMemo = em && em.ev ? await em.get(em.E + "summary?event=" + em.ev.id, 8).catch(() => null) : null; return smMemo; };
  // eventi: diretta.it (gol, assist, cartellini, cambi), poi ESPN per cio' che manca
  try {
    if (out.st) {
      const D = await dlEvents(g2, stt);
      if (D) {
        if (D.sc && (D.live || out.fin)) { const cur = out.sc || [0, 0]; out.sc = [Math.max(cur[0], D.sc[0]), Math.max(cur[1], D.sc[1])]; }
        if (D.ev && D.ev.length) { out.ev = capGoals(D.ev.slice().sort((x, y) => x.ts - y.ts), out.sc); out.dlEv = D.ev.length; }
      }
    }
  } catch (e) { /* si resta su quanto gia' preso */ }
  try {
    if (out.st && em && (!(out.ev || []).length || (out.ev || []).filter((e) => e.ty === "Goal").length < ((out.sc || [0, 0])[0] + (out.sc || [0, 0])[1]))) {
      const sm = await getSm();
      const comp = (((sm || {}).header || {}).competitions || [{}])[0] || {};
      const hid = String(((comp.competitors || []).find((x) => x.homeAway === "home") || {}).id || "");
      const evs = [];
      ((sm || {}).keyEvents || []).forEach((e) => {
        const tp = String((e.type && e.type.type) || ""), mn = e.clock && e.clock.displayValue ? parseInt(String(e.clock.displayValue), 10) : null, ad = e.clock && e.clock.displayValue && /\+/.test(e.clock.displayValue) ? parseInt(String(e.clock.displayValue).split("+")[1], 10) || 0 : 0;
        if (!Number.isFinite(mn)) return;
        const pl = (e.participants || []).map((x) => x.athlete && x.athlete.displayName).filter(Boolean), isH = String(e.team && e.team.id) === hid, base = { t: mn, a: ad, h: isH, ts: mn * 100 + ad };
        if (e.scoringPlay || /^goal|^own-goal|^penalty---scored/.test(tp)) evs.push({ ...base, ty: "Goal", n: pl[0] || "", id: null, as: pl[1] || null, aid: null, og: /own/.test(tp), pen: /penalty/.test(tp), sc: null });
        else if (/yellow-card|red-card/.test(tp)) evs.push({ ...base, ty: "Card", n: pl[0] || "", id: null, cd: /red/.test(tp) ? "Red" : "Yellow" });
        else if (/substitution/.test(tp)) evs.push({ ...base, ty: "Substitution", n: pl[0] || "", id: null, o: pl[1] || "", oid: null });
      });
      if (evs.length) {
        const have = out.ev || [], used = new Set(), add = [];
        evs.forEach((d) => { const k = have.findIndex((e, i) => !used.has(i) && e.ty === d.ty && !!e.h === !!d.h && Math.abs(e.t - d.t) <= 1 && (d.ty !== "Card" || e.cd === d.cd)); if (k >= 0) used.add(k); else add.push(d); });
        const lim = out.sc || [99, 99], cnt = [0, 0];
        have.forEach((e) => { if (e.ty === "Goal") cnt[e.h ? 0 : 1] += 1; });
        for (let i = add.length - 1; i >= 0; i--) { const d = add[i]; if (d.ty !== "Goal") continue; const s2 = d.h ? 0 : 1; if (cnt[s2] + 1 > (+lim[s2] || 0)) add.splice(i, 1); else cnt[s2] += 1; }
        if (add.length) { out.ev = have.concat(add).sort((x, y) => x.ts - y.ts); out.espnEv = add.length; }
      }
    }
  } catch (e) { /* eventi ESPN facoltativi */ }
  // FORMAZIONI (come con FotMob: la prima fonte che ha i due undici): diretta.it ufficiale, poi ESPN, PitchAPI (KV), LiveScore, poi diretta.it probabile;
  // gli id e le foto dei giocatori si ricollegano ai profili FotMob dalle rose del sito (dlFill/linkMissing). Le formazioni gia' salvate non si perdono.
  try {
    const noXY = (t) => !t || (t.s || []).some((p) => p[2] == null);
    const full = (t) => !!(t && (t.s || []).length >= 11);
    const dl = await dlLineups(g2, stt, String(id), env).catch(() => null);
    let coAlt = [];
    // luDl (05/12/2026): 0 = diretta non ha la partita, 1 = diretta c'e' ma non ha ancora la SUA formazione ufficiale con modulo e posti (probabile o solo elenco
    // verticale), 2 = diretta ha l'ufficiale ruolo per ruolo. Con 1 l'app continua a chiedere ogni 5 s (anche dopo che un'altra fonte ha dato la formazione).
    out.luDl = dl ? (dl.official && dl.h && dl.h.f && dl.a && dl.a.f ? 2 : 1) : 0;
    const isOff = (x) => !!x && /^(standard|official|confirm)/i.test(String(x.ty || ""));
    const dlOff = !!(dl && dl.official && full(dl.h) && full(dl.a));
    if (dlOff) {
      [out.h, out.a] = await Promise.all([dlFill(dl.h, null, out.hi), dlFill(dl.a, null, out.ai)]);
      out.luSrc = "diretta"; out.ty = "standard";
    }
    if (!(full(out.h) && full(out.a)) || noXY(out.h) || noXY(out.a)) {
      const [aE, aP, aL, a3] = [{ hi: out.hi, ai: out.ai }, { hi: out.hi, ai: out.ai }, { hi: out.hi, ai: out.ai }, { hi: out.hi, ai: out.ai }];
      { const NS = globalThis.__NS || ""; await Promise.all([/e/.test(NS) ? null : espnLineups(aE, g2), /p/.test(NS) ? null : pitchLineups(aP, id, env), /l/.test(NS) ? null : lsLineups(aL, iso, !!(g2.started || g2.finished)), /3/.test(NS) ? null : s365Lineups(a3, iso, hn, an, !!(g2.started || g2.finished))]); }
      const srcs = [aE, aP, aL, a3].filter((x) => x.h && x.a);
      coAlt = srcs;
      // REGOLA FISSA (05/12/2026): la prima fonte che pubblica l'ufficiale CON i posti in campo (ruolo per ruolo) vale subito; un elenco verticale (diretta senza modulo,
      // LiveScore a soli nomi) non e' una formazione "messa bene": i ruoli non si indovinano mai, si prendono da una fonte che li ha davvero.
      const withXY = srcs.find((x) => isOff(x) && !noXY(x.h) && !noXY(x.a));
      if (dlOff) {
        // diretta ufficiale in solo elenco: posti in campo dalla prima fonte ufficiale che li ha (stessi 11 = nomi e id di diretta, altrimenti vale quella fonte);
        // senza nessuna fonte resta l'elenco, mai ruoli inventati
        if (noXY(out.h) || noXY(out.a)) {
          if (withXY) {
            const H = xyPos(out.h, withXY.h), A = xyPos(out.a, withXY.a);
            if (H && A) { out.h = H; out.a = A; } else { out.h = withXY.h; out.a = withXY.a; out.luSrc = withXY.luSrc; out.ty = withXY.ty || "standard"; }
          }
        }
      } else {
        const alt = withXY || srcs.find((x) => isOff(x)) || srcs[0] || null;
        if (alt && alt.h && alt.a) {
          const keepNames = full(out.h) && full(out.a) && noXY(out.h);
          if (!keepNames) { out.h = alt.h; out.a = alt.a; out.luSrc = alt.luSrc; out.ty = alt.ty || "standard"; }
        }
      }
    }
    // formazione PROBABILE di diretta.it davanti a ogni altra probabile (ESPN/PitchAPI/LiveScore/ultima), come nel percorso FotMob; cede solo a una
    // formazione ufficiale di un'altra fonte (oltre 75 minuti dal fischio nessuna fonte vale ufficiale: 2/12/2026)
    {
      const koA = Date.parse(g2.matchTimeUTCDate || (stt && stt.utcTime) || "");
      const early = !!koA && koA - Date.now() > 75 * 60000;
      const curOff = full(out.h) && full(out.a) && /^(standard|official|confirm)/i.test(String(out.ty || "")) && out.luSrc !== "diretta" && !early;
      if (dl && !dl.official && full(dl.h) && full(dl.a) && !g2.started && !curOff) {
        [out.h, out.a] = await Promise.all([dlFill(dl.h, null, out.hi), dlFill(dl.a, null, out.ai)]);
        out.luSrc = "diretta"; out.ty = "predicted";
      }
    }
    if (!(full(out.h) && full(out.a))) { // ultima formazione completa salvata (memoria o KV): mai "nessuna formazione"
      const pre0 = await fxPreGet(String(id), env).catch(() => null);
      if (pre0 && pre0.lu && fxFull(pre0.lu.h) && fxFull(pre0.lu.a)) { out.h = pre0.lu.h; out.a = pre0.lu.a; out.ty = pre0.lu.ty; out.luSrc = pre0.lu.luSrc; out.luKeep = 1; }
    }
    // nessuna fonte ha la formazione (partita non iniziata): formazione PROBABILE = ultima formazione di ogni squadra dal nostro archivio (ogni squadra a parte)
    if (!g2.started && !g2.finished && !(full(out.h) && full(out.a))) {
      const fmId = q.fm || ((await giorniFind(id).catch(() => null)) || {}).fm;
      const [lh, la] = await Promise.all([full(out.h) ? null : archLastXI(fmId, out.hi, iso, env).catch(() => null), full(out.a) ? null : archLastXI(fmId, out.ai, iso, env).catch(() => null)]);
      if (lh) out.h = lh;
      if (la) out.a = la;
      if ((lh || la) && full(out.h) && full(out.a) && (!out.ty || out.ty === "unavailable")) { out.ty = "lastStarting11"; out.luSrc = "ultima"; }
    }
    // 2/12/2026 (Brentford-Arsenal: formazioni sparite): diretta da' l'ufficiale SENZA posti in campo (modulo e coordinate nulli) e l'app non la mostrava.
    // 05/12/2026: i posti NON si indovinano piu' (niente "almeno 7 uguali", niente ultima formazione dell'archivio): solo i posti della probabile di diretta se sono
    // gli STESSI 11 (dato vero), altrimenti elenco (l:1) finche' una fonte pubblica i ruoli ruolo per ruolo; l'app continua a chiedere.
    if (full(out.h) && full(out.a) && (xyNo(out.h) || xyNo(out.a)) && !g2.finished) {
      const H = xyNo(out.h) ? xyPos(out.h, dl && dl.ph) : out.h;
      const A = xyNo(out.a) ? xyPos(out.a, dl && dl.pa) : out.a;
      if (H && A) { out.h = H; out.a = A; }
      else { [out.h, out.a] = await Promise.all([rosaMark(out.h, out.hi), rosaMark(out.a, out.ai)]); out.luList = 1; out.h = { ...out.h, l: 1 }; out.a = { ...out.a, l: 1 }; }
    }
    if (out.h || out.a) [out.h, out.a] = await Promise.all([out.h && out.hi ? linkMissing(out.h, out.hi) : out.h, out.a && out.ai ? linkMissing(out.a, out.ai) : out.a]);
    if (out.h && out.a) await coachFill(out, [dl, ...coAlt], env, null, iso);
  } catch (e) { /* formazioni facoltative: si resta su quanto gia' preso */ }
  try { if (out.st || out.fin) { const ts = await dlTeamStats(g2, stt, String(id)); if (ts) { out.stats = ts; out.stSrc = "diretta"; } } } catch (e) { /* diretta facoltativa */ }
  try { if ((out.st || out.fin) && !out.stats) await espnStats(out, g2); } catch (e) { /* statistiche facoltative */ }
  // STATISTICHE DEI SINGOLI GIOCATORI (stesso formato di FotMob `pl`, chiave = id FotMob del giocatore): dalle rose di ESPN (gol, assist, tiri, tiri in porta,
  // falli commessi e subiti, fuorigioco, parate...). I voti esistono solo su FotMob: senza di lui la scheda giocatore non mostra il voto.
  try { await dlPlayerStats(out, g2, stt, String(id)); } catch (e) { /* diretta facoltativa: si resta su ESPN */ }
  // voto di ogni giocatore (diretta.it) nella formazione, nel posto dove FotMob lo metteva (riga[6]): pillola voto sul campo, stella al migliore, tendina giocatore
  try {
    if (out.pl) [out.h, out.a].forEach((t) => [...((t && t.s) || []), ...((t && t.b) || [])].forEach((p) => {
      const r = p && p[7] && out.pl[p[7]] ? out.pl[p[7]][3] : null;
      if (!r || p[6] != null) return;
      const row = r.reduce((f, g3) => f || (g3[2] || []).find((q) => q[0] === "rating_title"), null);
      if (row && Number.isFinite(row[2]) && row[2] > 0) p[6] = row[2];
    }));
  } catch (e) { /* voti facoltativi */ }
  try {
    const sm = !out.pl && (out.st || out.fin) ? await getSm() : null;
    if (sm && sm.rosters && (out.h || out.a)) {
      const pl = {};
      const ours = [[out.h, out.hi, "home"], [out.a, out.ai, "away"]];
      ours.forEach(([t, tid, ha]) => {
        const ro = ((sm.rosters || []).find((r) => r.homeAway === ha) || {}).roster || [];
        if (!t) return;
        [...(t.s || []), ...(t.b || [])].forEach((p) => {
          if (!p || !p[7]) return;
          const e = ro.find((q) => q.athlete && samePerson(q.athlete.displayName || q.athlete.fullName, p[0]));
          if (!e) return;
          const S = {}; (e.stats || []).forEach((x) => { S[x.name] = Number(x.value != null ? x.value : x.displayValue); });
          const g = (k) => (Number.isFinite(S[k]) ? S[k] : null);
          const row = (key, label, v) => (v == null ? null : [key, label, v, null, "integer"]);
          const gk = (e.position && e.position.abbreviation) === "G" || p[8] === 0;
          const top = [row("goals", "Goals", g("totalGoals")), row("assists", "Assists", g("goalAssists")), row("total_shots", "Total shots", g("totalShots")), row("ShotsOnTarget", "Shots on target", g("shotsOnTarget"))].filter(Boolean);
          const def = [row("fouls", "Fouls committed", g("foulsCommitted")), row("was_fouled", "Was fouled", g("foulsSuffered")), row("Offsides", "Offsides", g("offsides")), gk ? row("saves", "Saves", g("saves")) : null, gk ? row("goals_conceded", "Goals conceded", g("goalsConceded")) : null].filter(Boolean);
          const groups = [];
          if (top.length) groups.push(["top_stats", "Top stats", top]);
          if (def.length) groups.push(["defense", "Defence", def]);
          if (groups.length) pl[p[7]] = [p[0], tid, gk ? 1 : 0, groups];
        });
      });
      if (Object.keys(pl).length) { out.pl = pl; out.plSrc = "espn"; }
    }
  } catch (e) { /* statistiche giocatore facoltative */ }
  try { if (out.hi && out.ai) await lsMerge(out, iso); } catch (e) { /* LiveScore facoltativo */ }
  try { if ((out.st || out.fin) && out.h && out.a) await s365Ratings(out, iso, hn, an); } catch (e) { /* voti facoltativi */ }
  // Mappa tiri (19/12/2026, regola fissa): ESPN, 365Scores e LiveScore danno ognuna una mappa; se la scelta ha MENO tiri della riga "Tiri totali" delle statistiche
  // (Milan-Como: 1 tiro in mappa, 3 nelle statistiche) si prova anche con le altre fonti e si tiene la mappa piu' completa. Mai mappe mescolate, mai tiri inventati.
  const shWant = (() => { let w = 0; try { ((out.stats && out.stats.All) || []).some((g) => (g[2] || []).some((r) => { if (r[0] === "total_shots") { w = (Number(r[2]) || 0) + (Number(r[3]) || 0); return true; } return false; })); } catch (e) { w = 0; } return w; })();
  const upg = (out.sh || []).length === 0 ? false : true; // mappa gia' presente ma incompleta: tentativo economico (solo LiveScore, al massimo uno ogni 2 minuti per partita: 1102 = limite CPU del worker)
  const upKey = "shup" + String(out.hi) + "-" + String(out.ai);
  const upOk = () => { const n = Date.now(); const t = (globalThis.__shUp = globalThis.__shUp || new Map()); if (t.size > 200) t.clear(); if (t.has(upKey) && n - t.get(upKey) < 120000) return false; t.set(upKey, n); return true; };
  const upOk2 = () => { const n = Date.now(); const t = (globalThis.__shUp = globalThis.__shUp || new Map()); const k = upKey + "b"; if (t.has(k) && n - t.get(k) < 120000) return false; t.set(k, n); return true; };
  const shNeed = () => (out.st || out.fin) && (!(out.sh || []).length || (["espn", "365scores", "livescore"].includes(out.shSrc) && (out.sh || []).length < shWant));
  const shTake = (sh, src) => { if (sh && sh.length && sh.length > (out.sh || []).length) { out.sh = sh; out.shSrc = src; } };
  try { if (shNeed() && !(out.sh || []).length) { const sm = await getSm(); const sh = sm ? espnShots(sm, out) : null; shTake(sh, "espn"); } } catch (e) { /* mappa tiri facoltativa */ }
  try { if (shNeed() && (!(out.sh || []).length || upOk())) { const sh = await s365Shots(out, iso, hn, an);
    if (sh) {
      // tiri che 365Scores non ha (LiveScore li ha): si aggiungono, mai doppioni (stessa squadra e stesso punto)
      try { const ls = await lsShots(out, iso, getSm, hn, an); (ls || []).forEach((r) => { if (!sh.some((q) => q[2] === r[2] && Math.abs(q[4] - r[4]) <= 0.4 && Math.abs(q[5] - r[5]) <= 0.4)) sh.push(r); }); } catch (e) { /* LiveScore facoltativo */ }
      shTake(sh, "365scores");
    } } } catch (e) { out.shDbg = "365E " + String(e && e.message || e).slice(0, 80); /* mappa tiri 365Scores facoltativa */ }
  try { if (shNeed() && (!(out.sh || []).length || upOk2())) { const sh = await lsShots(out, iso, getSm, hn, an); if (sh) shTake(sh, "livescore"); else if (!out.shDbg) out.shDbg = "ls0"; } } catch (e) { out.shDbg = "lsE " + String(e && e.message || e).slice(0, 80); /* mappa tiri LiveScore facoltativa */ }
  { const rr = [0, 0]; (out.ev || []).forEach((e) => { if (e.ty === "Card" && (e.cd === "Red" || e.cd === "YellowRed")) rr[e.h ? 0 : 1] += 1; }); if (rr[0] || rr[1]) out.rc = rr; }
  if (out.st && !out.fin) {
    const dk = await dlClock(g2, stt).catch(() => null);
    const pEnd = (dk && dk.s != null && dk.s >= 45 * 60) || /^(4[6-9]|[5-9]\d|\d{3})/.test(String(out.clk || "")) ? 90 : 45;
    if (dk && dk.ht && !htEarly(Date.parse(iso))) out.ht = true;
    const cs = dk && dk.s != null ? dk.s : null;
    if (cs != null || out.ht) out.lc = { s: cs, mx: pEnd, ad: (dk && dk.ad) || 0, ht: out.ht ? 1 : 0, src: "dl" };
  }
  return out;
}


// ---- Mappa tiri da ESPN (2/12/2026, FotMob non risponde): la cronaca ESPN ha per ogni tiro la posizione nel campo (fieldPositionX/Y), il punto in cui e' stato murato
// (fieldPosition2X/Y) e la posizione orizzontale nella porta (goalPositionY). L'altezza nella porta ESPN non la da': si ricava dal testo ("angolo in alto", "in basso", "al centro",
// "troppo alto", "traversa"); senza indicazione resta a meta' altezza. Stesso formato delle righe `sh` di FotMob (x 0-105 verso la porta di destra, y = 68 - posizione dall'alto).
const ESPN_TIRO = { "shot-off-target": ["Miss", 0], "shot-on-target": ["AttemptSaved", 1], "shot-blocked": ["Blocked", 0], "shot-hit-woodwork": ["Post", 1], "goal": ["Goal", 1], "goal---header": ["Goal", 1],
  "goal---volley": ["Goal", 1], "goal---free-kick": ["Goal", 1], "penalty---scored": ["Goal", 1], "penalty---missed": ["Miss", 0], "penalty---saved": ["AttemptSaved", 1] };
// Mappa tiri da LiveScore (statistics/<Eid>.shotsMap: x/y 0-100, tipo 1 parato / 2 fuori o murato / 3 gol, giocatore Aid, tempo; senza minuto).
// Verificato il 02/12/2026 su Arsenal-Man City: x*1.05 e y*0.68 coincidono con le posizioni FotMob. Il minuto vero: gol dagli eventi LiveScore,
// gli altri tiri dallo stesso giocatore in ESPN solo se il numero dei tiri coincide; altrimenti nessun minuto (mai inventato).
// ---- Mappa tiri da 365Scores (02/12/2026): minuto, piede, xG/xGOT, tipo, tiro murato e punto in porta. Stesse coordinate di LiveScore (x lungo il campo 0-100, y 0-100).
const S365B = "https://webws.365scores.com/web/";
const S365_MEMO = new Map();
async function s365Get(url, ttl) { return bigJson(url, ttl, () => s365Get0(url, ttl)); }
async function s365Get0(url, ttl) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3500);
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" }, signal: ctl.signal, cf: { cacheTtl: ttl, cacheEverything: true } });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
async function s365Game(out, startIso, hn, an) {
  if (!out.hi || !out.ai || !hn || !an) return null;
  const d = startIso ? new Date(startIso) : null;
  if (!d || isNaN(d.getTime())) return null;
  const rome = new Date(d.getTime() + 3600000 * 2);
  const days = [...new Set([d, rome].map((x) => String(x.getUTCDate()).padStart(2, "0") + "/" + String(x.getUTCMonth() + 1).padStart(2, "0") + "/" + x.getUTCFullYear()))];
  const lk = out.hi + "|" + out.ai + "|" + d.toISOString().slice(0, 10);
  const mm = S365_MEMO.get(lk);
  let gid = mm && Date.now() - mm.t < 1800000 ? mm.v : null;
  if (!gid) {
    for (const ds of days) {
      const day = await s365Get(S365B + "games/allscores/?appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1&startDate=" + ds + "&endDate=" + ds + "&sports=1", 60);
      const c = ((day && day.games) || []).filter((g) => g.homeCompetitor && g.awayCompetitor && Math.abs(Date.parse(g.startTime) - d.getTime()) <= 3 * 3600000)
        .map((g) => ({ g, a: dlSim(hn, g.homeCompetitor.name), b: dlSim(an, g.awayCompetitor.name) })).filter((q) => Math.max(q.a, q.b) >= 0.45 && q.a + q.b >= 0.9).sort((p, q) => q.a + q.b - (p.a + p.b));
      if (c.length) { gid = c[0].g.id; break; }
    }
    if (gid) { S365_MEMO.delete(lk); S365_MEMO.set(lk, { t: Date.now(), v: gid }); while (S365_MEMO.size > 400) S365_MEMO.delete(S365_MEMO.keys().next().value); }
  }
  return gid;
}
// Formazioni da 365Scores (3/12/2026): titolari con posti in campo (fieldLine/fieldSide 0-100), panchina, probabile o confermata.
async function s365Lineups(out, startIso, hn, an, started) {
  try {
    const gid = await s365Game(out, startIso, hn, an);
    if (!gid) return;
    const j = await s365Get(S365B + "game/?appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1&gameId=" + gid + "&topBookmaker=0", 20);
    const gm = j && j.game;
    if (!gm || !gm.homeCompetitor || !gm.awayCompetitor) return;
    const flip = dlSim(hn, gm.awayCompetitor.name || "") > dlSim(hn, gm.homeCompetitor.name || "");
    const mem = {};
    (gm.members || []).forEach((m) => { mem[String(m.id)] = m; });
    const side = (c) => {
      const L = c && c.lineups;
      if (!L || !Array.isArray(L.members)) return null;
      const st = L.members.filter((m) => m.status === 1 && mem[String(m.id)] && mem[String(m.id)].name);
      if (st.length !== 11) return null;
      const mk = (m, xy) => { const o = mem[String(m.id)]; return [o.name, o.jerseyNumber || null, xy ? xy[0] : null, xy ? xy[1] : null, false, null, null, null, null]; };
      const pos = (m) => { const y = m.yardFormation; return y && typeof y.fieldLine === "number" && typeof y.fieldSide === "number" ? [Math.round((0.05 + y.fieldLine / 100 * 0.8) * 1000) / 1000, Math.round((0.1 + y.fieldSide / 100 * 0.8) * 1000) / 1000] : null; };
      const xy = st.map(pos);
      const withXY = L.hasFieldPositions !== false && xy.every(Boolean) && new Set(xy.map((q) => q.join(","))).size === 11;
      const bench = L.members.filter((m) => m.status === 2 && mem[String(m.id)] && mem[String(m.id)].name).map((m) => mk(m, null));
      const o = { f: withXY && /^\d(-\d)+$/.test(String(L.formation || "")) ? L.formation : null, s: st.map((m, i) => mk(m, withXY ? xy[i] : null)), b: bench, co: null };
      if (!withXY) o.l = 1;
      return o;
    };
    const h = side(flip ? gm.awayCompetitor : gm.homeCompetitor), a = side(flip ? gm.homeCompetitor : gm.awayCompetitor);
    if (!h || !a) return;
    const conf = [gm.homeCompetitor, gm.awayCompetitor].every((c) => c.lineups && c.lineups.status === "Confirmed");
    out.h = h; out.a = a; out.luSrc = "365scores"; out.ty = conf || started ? "standard" : "predicted";
    if (!h.f || !a.f) out.luList = 1;
  } catch (e) { /* mai rompere /fx */ }
}
// ---- Voti dei giocatori da 365Scores (04/12/2026): la formazione di ESPN/diretta/LiveScore non ha voti, 365Scores si' (lineups.members[].ranking, anche live).
// Si riempie solo la posizione [6] dei giocatori senza voto, abbinando per nome dentro la stessa squadra (nome intero, poi cognome unico). Mai voti inventati.
async function s365Ratings(out, startIso, hn, an) {
  const all = (t) => (t ? [...(t.s || []), ...(t.b || [])] : []);
  if (all(out.h).every((p) => p[6] != null) && all(out.a).every((p) => p[6] != null)) return;
  const gid = await s365Game(out, startIso, hn, an);
  if (!gid) return;
  const j = await s365Get(S365B + "game/?appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1&gameId=" + gid + "&topBookmaker=0", 8);
  const gm = j && j.game;
  if (!gm || !gm.homeCompetitor || !gm.awayCompetitor) return;
  const flip = dlSim(hn, gm.awayCompetitor.name || "") > dlSim(hn, gm.homeCompetitor.name || "");
  const mem = {};
  (gm.members || []).forEach((m) => { mem[String(m.id)] = m; });
  const nk = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const fill = (team, comp) => {
    const L = comp && comp.lineups;
    if (!team || !L || !Array.isArray(L.members)) return 0;
    const rows = L.members.filter((m) => typeof m.ranking === "number" && m.ranking > 0 && mem[String(m.id)] && mem[String(m.id)].name).map((m) => ({ k: nk(mem[String(m.id)].name), r: Math.round(m.ranking * 10) / 10 }));
    const last = (k) => k.split(" ").filter(Boolean).pop() || "";
    let n = 0;
    all(team).forEach((p) => {
      if (p[6] != null) return;
      const k = nk(p[0]);
      let hit = rows.find((x) => x.k === k);
      if (!hit) { const c = rows.filter((x) => last(x.k) === last(k) && last(k).length > 2); if (c.length === 1) hit = c[0]; }
      if (!hit) { const c = rows.filter((x) => x.k.endsWith(" " + k) || k.endsWith(" " + x.k)); if (c.length === 1) hit = c[0]; }
      if (hit) { p[6] = hit.r; n += 1; }
    });
    return n;
  };
  const n = fill(out.h, flip ? gm.awayCompetitor : gm.homeCompetitor) + fill(out.a, flip ? gm.homeCompetitor : gm.awayCompetitor);
  if (n) out.rSrc = "365scores";
}
async function s365Shots(out, startIso, hn, an) {
  const gid = await s365Game(out, startIso, hn, an);
  if (!gid) return null;
  const j = await s365Get(S365B + "game/?appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1&gameId=" + gid + "&topBookmaker=0", 8);
  const gm = j && j.game;
  const evs = gm && gm.chartEvents && gm.chartEvents.events;
  if (!Array.isArray(evs) || !evs.length) return null;
  const hc = gm.homeCompetitor || {}, flip = dlSim(hn, (gm.awayCompetitor || {}).name || "") > dlSim(hn, hc.name || "");
  const names = {};
  (gm.members || []).forEach((m) => { if (m.name) { names[String(m.id)] = m.name; if (m.athleteId != null && names[String(m.athleteId)] == null) names[String(m.athleteId)] = m.name; } });
  const seen = new Set(), rows = [];
  evs.forEach((e) => {
    const raw = names[String(e.playerId)];
    if (!raw || typeof e.side !== "number" || typeof e.line !== "number") return;
    const home = (e.competitorNum === 1) !== flip;
    const team = home ? out.h : out.a;
    const lp = team ? [...(team.s || []), ...(team.b || [])].find((q) => q && samePerson(raw, q[0])) : null;
    const mt = String(e.time || "").match(/(\d+)'?(?:\s*\+\s*(\d+))?/);
    const k = [e.playerId, e.time, e.competitorNum, e.line, e.side].join("|");
    if (seen.has(k)) return; seen.add(k);
    const oc = e.outcome || {}, on = String(oc.name || "").toLowerCase();
    const tipo = oc.id === 0 || on === "goal" ? "Goal" : on.includes("block") ? "Blocked" : on.includes("post") || on.includes("woodwork") || on.includes("bar") ? "Post" : on.includes("sav") || on.includes("target") && !on.includes("off") ? "AttemptSaved" : "Miss";
    const inP = tipo === "Goal" || tipo === "AttemptSaved" || tipo === "Post" ? 1 : 0;
    const bp = String(e.bodyPart || "").toLowerCase();
    const body = bp.includes("head") ? "Header" : bp.includes("right") ? "RightFoot" : bp.includes("left") ? "LeftFoot" : bp ? "OtherBodyParts" : null;
    const f = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
    const r1 = (v) => Math.round(v * 10) / 10;
    let bx = null, by = null, gy = null, gz = null;
    if (tipo === "Blocked") { if (typeof oc.x === "number" && typeof oc.y === "number") { bx = r1(Math.min(105, oc.x * 1.05)); by = r1(oc.y * 0.68); } }
    else if (typeof oc.y === "number") {
      gy = Math.round(oc.y * 0.68 * 100) / 100;
      // altezza: la fonte da' una percentuale su scala sua (gol "Low Left" = 1.9, fuori "High Right" = 66.7), non metri: si usa la sua descrizione (High/Mid/Low)
      const gd = String(e.goalDescription || "").toLowerCase(), on2 = tipo !== "Miss";
      gz = /high|top|over/.test(gd) ? (on2 ? 2.0 : 3.0) : /low|bottom/.test(gd) ? 0.4 : /mid|centre|center/.test(gd) ? 1.2 : null;
      if (gz == null) gy = null;
    }
    rows.push({ e, row: [mt ? +mt[1] : null, mt && mt[2] ? +mt[2] : null, home ? out.hi : out.ai, lp ? lp[0] : raw, r1(Math.min(105, e.side * 1.05)), r1(e.line * 0.68), tipo, tipo === "Blocked" ? 1 : 0, inP, bx, by, gy, gz, f(e.xg), f(e.xgot), body, null, 0, null] });
  });
  if (!rows.length) return null;
  // situazione dai tipi dell'evento (Regular Play, From Corner, Fast Break...)
  const subs = {}; ((gm.chartEvents.eventSubTypes) || []).forEach((q) => { subs[q.value] = q.name; });
  const SIT = { "regular play": "RegularPlay", "from corner": "FromCorner", "fast break": "FastBreak", "free kick": "FreeKick", "penalty": "Penalty", "set piece": "SetPiece", "throw in": "ThrowInSetPiece" };
  rows.forEach(({ e, row }) => { const nm = String(subs[e.subType] || "").toLowerCase(); row[16] = SIT[nm] || null; row[18] = e.status === 6 ? "FirstHalf" : e.status === 7 ? "SecondHalf" : null; });
  return rows.map((r) => r.row);
}

async function lsShots(out, startIso, getSm, hn, an) {
  if (!out.hi || !out.ai) return null;
  const d = startIso ? new Date(startIso) : null;
  if (!d || isNaN(d.getTime())) return null;
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
  const lk = out.hi + "|" + out.ai + "|" + ymd;
  const lh = LS_MEMO.get(lk);
  let eid = null;
  if (lh && lh.v && Date.now() - lh.t < 1800000) eid = lh.v;
  else {
    const day = await lsGet(LSB + "date/soccer/" + ymd + "/1?countryCode=GB&locale=en&MD=1", 60);
    for (const st of (day && day.Stages) || []) {
      for (const x of st.Events || []) {
        if (lsIds(x.T1).includes(+out.hi) && lsIds(x.T2).includes(+out.ai)) { eid = x.Eid; break; }
      }
      if (eid) break;
    }
    // badge senza id FotMob e giorno senza Pids: si abbina per nome delle squadre (entrambe simili)
    if (!eid && hn && an) {
      let best = 0;
      for (const st of (day && day.Stages) || []) for (const x of st.Events || []) {
        const s1 = lsIds(x.T1).includes(+out.hi) ? 1 : dlSim(hn, String(((x.T1 || [{}])[0] || {}).Nm || ""));
        const s2 = lsIds(x.T2).includes(+out.ai) ? 1 : dlSim(an, String(((x.T2 || [{}])[0] || {}).Nm || ""));
        const v = (s1 === 1 || s2 === 1) ? Math.max(s1, s2) * 0.6 + Math.min(s1, s2) * 0.4 : Math.min(s1, s2);
        if (v > best) { best = v; eid = x.Eid; }
      }
      if (best < 0.5) eid = null;
    }
    if (day && eid) { LS_MEMO.delete(lk); LS_MEMO.set(lk, { t: Date.now(), v: eid }); while (LS_MEMO.size > 400) LS_MEMO.delete(LS_MEMO.keys().next().value); }
  }
  if (!eid) { out.shDbg = "noeid " + ymd; return null; }
  const [st, inc, ln] = await Promise.all([lsGet(LSB + "statistics/soccer/" + eid + "?locale=en", 8), lsGet(LSB + "incidents/soccer/" + eid + "?locale=en", 8), lsGet(LSB + "lineups/soccer/" + eid + "?locale=en", 30)]);
  const smap = st && st.shotsMap;
  if (!smap) { out.shDbg = "nosmap " + eid + " " + (st ? Object.keys(st).join(",") : "stNull"); return null; }
  const full = (p) => ((p.Fn || "") + " " + (p.Ln || "")).trim() || p.Snm || p.Pn || "";
  const names = {};
  ((ln && ln.Lu) || []).forEach((t) => (t.Ps || []).forEach((p) => { if (p.Aid && full(p)) names[String(p.Aid)] = full(p); }));
  const incs = lsFlat((inc && inc.Incs) || [], []);
  incs.forEach((x) => { if (x.Aid && !names[String(x.Aid)] && full(x)) names[String(x.Aid)] = full(x); });
  const goalMin = {};
  incs.forEach((x) => { if ((x.IT === 36 || x.IT === 37) && x.Aid && typeof x.Min === "number") (goalMin[String(x.Aid)] = goalMin[String(x.Aid)] || []).push([x.Min, x.MinEx || null, x.Min * 100 + (x.MinEx || 0)]); });
  Object.values(goalMin).forEach((l) => l.sort((a, b) => a[2] - b[2]));
  // tiri di ESPN (minuto e giocatore) per abbinare i minuti dei tiri non gol
  const espn = [];
  try {
    const sm = getSm ? await getSm() : null;
    ((sm && sm.commentary) || []).forEach((c) => {
      const pl = c.play || {}, t = pl.type && pl.type.type;
      if (!ESPN_TIRO[t]) return;
      const who = ((pl.participants || [])[0] || {}).athlete;
      const raw = who && (who.displayName || who.fullName);
      const mn = String(((c.time || pl.clock || {}).displayValue) || "").match(/(\d+)'?(?:\s*\+\s*(\d+))?/);
      if (raw && mn) espn.push({ raw, m: +mn[1], a: mn[2] ? +mn[2] : null, t });
    });
  } catch (e) { /* ESPN facoltativo */ }
  const rows = [];
  ["1", "2"].forEach((per) => {
    ((smap[per]) || []).forEach((tm) => {
      const home = String(tm.Tnb) === "1";
      (tm.shots || []).forEach((q) => {
        const X = parseFloat(q.x), Y = parseFloat(q.y);
        if (!isFinite(X) || !isFinite(Y)) return;
        const nm0 = names[String(q.Aid)] || "";
        if (!nm0) return;
        const team = home ? out.h : out.a;
        const lp = team ? [...(team.s || []), ...(team.b || [])].find((p) => p && samePerson(nm0, p[0])) : null;
        const tipo = q.ST === 3 ? "Goal" : q.ST === 1 ? "AttemptSaved" : "Miss";
        rows.push({ aid: String(q.Aid), home, nm: lp ? lp[0] : nm0, per, ST: q.ST, row: [null, null, home ? out.hi : out.ai, lp ? lp[0] : nm0, Math.round(Math.min(105, X * 1.05) * 10) / 10, Math.round(Math.min(68, Y * 0.68) * 10) / 10, tipo, 0, q.ST === 3 || q.ST === 1 ? 1 : 0, null, null, null, null, null, null, null, null, 0, per === "1" ? "FirstHalf" : "SecondHalf"] });
      });
    });
  });
  if (!rows.length) { out.shDbg = "norows " + Object.keys(names).length; return null; }
  // minuti: gol dagli eventi, altri tiri da ESPN quando il conteggio per giocatore coincide
  const byP = {};
  rows.forEach((r) => { (byP[r.aid] = byP[r.aid] || []).push(r); });
  Object.keys(byP).forEach((aid) => {
    const l = byP[aid];
    const gl = (goalMin[aid] || []).slice();
    const goals = l.filter((r) => r.ST === 3);
    goals.forEach((r) => { const g = gl.shift(); if (g) { r.row[0] = g[0]; r.row[1] = g[1]; } });
    const ep = espn.filter((e) => samePerson(e.raw, l[0].nm)).sort((a, b) => (a.m * 100 + (a.a || 0)) - (b.m * 100 + (b.a || 0)));
    if (ep.length === l.length) l.forEach((r, i) => { if (r.row[0] == null) { r.row[0] = ep[i].m; r.row[1] = ep[i].a; } });
  });
  return rows.map((r) => r.row);
}

function espnShots(sm, out) {
  const com = (sm && sm.commentary) || [];
  const comp = (((sm || {}).header || {}).competitions || [{}])[0] || {};
  const nameOf = (ha) => { const c = (comp.competitors || []).find((x) => x.homeAway === ha); return String((c && c.team && (c.team.displayName || c.team.name)) || ""); };
  const hn = nameOf("home"), an = nameOf("away");
  if (!out.hi || !out.ai || !hn || !an) return null;
  const plays = [];
  com.forEach((c) => {
    const pl = c.play || {}, t = pl.type && pl.type.type;
    if (!ESPN_TIRO[t] || typeof pl.fieldPositionX !== "number" || typeof pl.fieldPositionY !== "number") return;
    plays.push({ c, pl, t });
  });
  if (!plays.length) return null;
  const B = plays.every((q) => Math.max(Math.abs(q.pl.fieldPositionX), Math.abs(q.pl.fieldPositionY)) <= 1);
  const xy = (X, Y) => { const px = B ? 105 - X * 52.5 : X * 1.05, py = B ? Y * 68 : (100 - Y) * 0.68; return [Math.round(Math.min(105, px + 1.0) * 10) / 10, Math.round((68 - py) * 10) / 10]; };
  const rows = [];
  plays.forEach(({ c, pl, t }) => {
    const tn = String((pl.team && pl.team.displayName) || "");
    const side = dlSim(tn, hn) >= dlSim(tn, an) ? "h" : "a";
    const team = side === "h" ? out.h : out.a;
    const who = ((pl.participants || [])[0] || {}).athlete;
    const raw = who && (who.displayName || who.fullName);
    if (!raw) return;
    const tp = team ? [...(team.s || []), ...(team.b || [])].filter(Boolean) : [];
    const sur = (n) => nKey(n).slice(-1)[0];
    const lp = tp.find((p) => samePerson(raw, p[0])) || ((() => { const c = tp.filter((p) => sur(p[0]) && sur(p[0]) === sur(raw)); return c.length === 1 ? c[0] : null; })()); // "Tasos" = "Anastasios": stesso cognome, unico in squadra
    const text = String(c.text || "").toLowerCase();
    const [x, y] = xy(pl.fieldPositionX, pl.fieldPositionY);
    let [tipo, inPorta] = ESPN_TIRO[t];
    let bx = null, by = null;
    if (tipo === "Blocked" && typeof pl.fieldPosition2X === "number" && typeof pl.fieldPosition2Y === "number") [bx, by] = xy(pl.fieldPosition2X, pl.fieldPosition2Y);
    // "bloccato" ESPN = bloccato, mai in porta (14/12/2026, Maddison 60' Hull-Tottenham: bloccato sulla linea; anche se la diretta lo conta in porta)
    // porta: posizione orizzontale vera (0-100 sulla larghezza del campo), altezza dal testo
    let gy = null, gz = null;
    if (tipo !== "Blocked" && !B && typeof pl.goalPositionY === "number") {
      gy = Math.round(pl.goalPositionY * 0.68 * 100) / 100;
      gz = /hits the (bar|crossbar)|crossbar/.test(text) ? 2.44
        : /top (left|right)? ?corner|top of the (goal|net)|upper (left|right)? ?corner|top bins/.test(text) ? 2.0
        : /bottom (left|right)? ?corner|bottom of the (goal|net)|low /.test(text) ? 0.4
        : /too high|high and wide|high over|over the (bar|crossbar)|goes over|is high\b/.test(text) ? 3.0
        : /centre of the goal|middle of the goal|saved in the centre/.test(text) ? 1.1
        : /hits the (left |right )?post/.test(text) ? 1.1 : 1.0;
    }
    const body = /header/.test(text) || t === "goal---header" ? "Header" : /right footed/.test(text) ? "RightFoot" : /left footed/.test(text) ? "LeftFoot" : "OtherBodyParts";
    const sit = t.startsWith("penalty") ? "Penalty" : /following a corner/.test(text) ? "FromCorner" : /free kick/.test(text) && (/direct|from a free kick/.test(text) || t === "goal---free-kick") ? "FreeKick"
      : /set piece/.test(text) ? "SetPiece" : /fast break/.test(text) ? "FastBreak" : /throw/.test(text) ? "ThrowInSetPiece" : "RegularPlay";
    const dv = String(((c.time || pl.clock || {}).displayValue) || "");
    const mn = dv.match(/(\d+)'?(?:\s*\+\s*(\d+))?/);
    rows.push([mn ? +mn[1] : 0, mn && mn[2] ? +mn[2] : null, side === "h" ? out.hi : out.ai, lp ? lp[0] : raw, x, y, tipo, tipo === "Blocked" ? 1 : 0, inPorta ? 1 : 0, bx, by, gy, gz, null, null, body, sit, 0, (pl.period || {}).number || null]);
  });
  return rows.length ? rows : null;
}

// ---- Statistiche giocatore da diretta.it (prima fonte, 2/12/2026), nello STESSO formato di FotMob `pl` con le stesse chiavi: la scheda giocatore dell'app resta quella di sempre.
// [chiave app, tipo diretta, tipo del totale (frazione) | null, formato]; i nomi delle voci sono quelli italiani di diretta.
const DLK = [
  ["rating_title", "@R", null, "double"], ["minutes_played", "MATCH_MINUTES_PLAYED"], ["goals", "GOALS"], ["assists", "ASSISTS_GOAL"],
  ["expected_goals", "EXPECTED_GOALS", null, "double"], ["expected_assists", "EXPECTED_ASSISTS", null, "double"], ["expected_goals_on_target_variant", "EXPECTED_GOALS_ON_TARGET", null, "double"],
  ["total_shots", "SHOTS_TOTAL"], ["ShotsOnTarget", "SHOTS_ON_TARGET"], ["ShotsOffTarget", "SHOTS_OFF_TARGET"], ["blocked_shots", "SHOTS_BLOCKED"], ["shots_box_in", "SHOTS_BOX_IN"], ["shots_box_out", "SHOTS_BOX_OUT"], ["shots_head", "SHOTS_HEAD"], ["shots_woodwork", "HIT_WOODWORK"],
  ["chances_created", "KEY_PASSES"], ["big_chance_created_team_title", "BIG_CHANCES_CREATED"], ["big_chance_missed_title", "BIG_CHANCES_MISSED"],
  ["accurate_passes", "PASSES_ACCURATE", "PASSES_TOTAL", "fractionWithPercentage"], ["passes_into_final_third", "PASSES_FINAL_THIRD_ACCURATE", "PASSES_FINAL_THIRD_TOTAL", "fractionWithPercentage"],
  ["accurate_crosses", "CROSSES_ACCURATE", "CROSSES_TOTAL", "fractionWithPercentage"], ["long_balls_accurate", "LONG_BALLS_ACCURATE", "LONG_BALLS_TOTAL", "fractionWithPercentage"],
  ["box_entries", "BOX_ENTRIES_ACCURATE", "BOX_ENTRIES_TOTAL", "fractionWithPercentage"], ["progressive_passes", "PROGRESSIVE_PASSES_ACCURATE", "PROGRESSIVE_PASSES_TOTAL", "fractionWithPercentage"],
  ["layoffs", "LAYOFFS_ACCURATE", "LAYOFFS_TOTAL", "fractionWithPercentage"], ["through_balls", "THROUGH_BALLS"], ["touches", "TOUCHES_TOTAL"], ["touches_opp_box", "TOUCHES_BOX_OPPOSITE"], ["progressive_carries", "PROGRESSIVE_CARRIES"],
  ["dribbles_succeeded", "DRIBBLES_WON", "DRIBBLES_TOTAL", "fractionWithPercentage"], ["dribbled_past", "CHALLENGE_LOST"], ["was_fouled", "FOULS_SUFFERED"], ["Offsides", "OFFSIDES"],
  ["matchstats.headers.tackles", "TACKLES_WON", "TACKLES_TOTAL", "fractionWithPercentage"], ["shot_blocks", "OUTFIELDER_BLOCKS"], ["clearances", "CLEARANCES"], ["interceptions", "INTERCEPTIONS"], ["recoveries", "BALL_RECOVERIES"],
  ["fouls", "FOULS_COMMITTED"], ["errors_led_to_goal", "ERRORS_LEAD_TO_GOAL"], ["errors_led_to_shot", "ERRORS_LEAD_TO_SHOT"],
  ["duel_won", "DUELS_WON", "DUELS_TOTAL", "fractionWithPercentage"], ["ground_duels_won", "DUELS_GROUND_WON", "DUELS_GROUND_TOTAL", "fractionWithPercentage"], ["aerials_won", "DUELS_AERIAL_WON", "DUELS_AERIAL_TOTAL", "fractionWithPercentage"],
  ["saves", "SAVES_TOTAL"], ["goals_conceded", "GOALS_CONCEDED"], ["goals_prevented", "GOALS_PREVENTED", null, "double"], ["expected_goals_on_target_faced", "EXPECTED_GOALS_ON_TARGET_FACED", null, "double"],
  ["punches", "PUNCHES_TOTAL"], ["player_throws", "KEEPER_THROWS_TOTAL"], ["keeper_sweeper", "KEEPER_SWEEPER_TOTAL"],
];
const DLG = { top_stats: ["rating_title", "minutes_played", "goals", "assists", "expected_goals", "expected_assists", "expected_goals_on_target_variant"],
  attack: ["total_shots", "ShotsOnTarget", "ShotsOffTarget", "blocked_shots", "shots_box_in", "shots_box_out", "shots_head", "shots_woodwork", "big_chance_missed_title", "touches", "touches_opp_box", "progressive_carries", "Offsides"],
  passes: ["accurate_passes", "passes_into_final_third", "accurate_crosses", "long_balls_accurate", "box_entries", "progressive_passes", "layoffs", "through_balls", "chances_created", "big_chance_created_team_title"],
  dribbling: ["dribbles_succeeded", "dribbled_past", "was_fouled"],
  defense: ["matchstats.headers.tackles", "shot_blocks", "clearances", "interceptions", "recoveries", "fouls", "errors_led_to_goal", "errors_led_to_shot", "saves", "goals_conceded", "goals_prevented", "expected_goals_on_target_faced", "punches", "player_throws", "keeper_sweeper"],
  duels: ["duel_won", "ground_duels_won", "aerials_won"] };
const DLGK = new Set(["saves", "goals_conceded", "goals_prevented", "expected_goals_on_target_faced", "punches", "player_throws", "keeper_sweeper"]);
const DLF = { layoffs: "Appoggi riusciti", through_balls: "Passaggi filtranti", recoveries: "Palle recuperate", shot_blocks: "Blocchi difensivi", shots_woodwork: "Pali e traverse" };
const DLT = { top_stats: "Top stats", attack: "Attack", passes: "Passes", dribbling: "Dribbling", defense: "Defence", duels: "Duels" };
async function dlPlayerStats(out, g2, stt, id) {
  if (!(out.h && out.a) || !(out.st || out.fin)) return;
  const D = await dlPlayers(g2, stt, id);
  if (!D) return;
  const pl = {};
  [[out.h, out.hi, "home"], [out.a, out.ai, "away"]].forEach(([t, tid, side]) => {
    const rows = D.pl.filter((q) => q.side === side);
    // 1) stessa persona per nome; 2) i rimasti: stesso cognome/nome "forte" (4+ lettere) in comune, solo se unico; 3) un solo titolare e una sola riga titolare rimasti
    // (caso Fatawu 02/12/2026: diretta lo scrive con altro ordine/cognome e restava senza voto ne' scheda)
    const mine = [...(t.s || []), ...(t.b || [])].filter((p) => p && p[7]);
    const pick = new Map(), used = new Set();
    mine.forEach((p) => { const q = rows.find((x) => !used.has(x) && (samePerson(x.n, p[0]) || samePerson(x.sn, p[0]))); if (q) { pick.set(p, q); used.add(q); } });
    const left = mine.filter((p) => !pick.has(p));
    left.forEach((p) => {
      const tk = new Set(nKey(p[0]).filter((w) => w.length >= 4));
      const c = rows.filter((x) => !used.has(x) && [...nKey(x.n), ...nKey(x.sn)].some((w) => tk.has(w)));
      if (c.length === 1 && !left.some((o) => o !== p && nKey(o[0]).some((w) => tk.has(w)))) { pick.set(p, c[0]); used.add(c[0]); }
    });
    const ls2 = (t.s || []).filter((p) => p && p[7] && !pick.has(p)), lr2 = rows.filter((x) => x.base && !used.has(x));
    if (ls2.length === 1 && lr2.length === 1) { pick.set(ls2[0], lr2[0]); used.add(lr2[0]); }
    { const lost = (t.s || []).filter((p) => p && p[7] && !pick.has(p)).map((p) => p[0]); const free = rows.filter((x) => !used.has(x)).map((x) => [x.n, x.sn, x.base ? 1 : 0]); if (lost.length) (out.plDbg = out.plDbg || []).push({ side, lost, free }); }
    mine.forEach((p) => {
      const q = pick.get(p);
      if (!q) return;
      if (q.r != null && (p[6] == null || out.luSrc === "diretta")) { p[6] = Math.round(q.r * 10) / 10; out.rSrc = "diretta"; } // voto in formazione da diretta (05/12/2026): prima di 365Scores
      const by = {};
      DLK.forEach(([k, ty, tot, fm]) => {
        const v = ty === "@R" ? q.r : q.v[ty];
        if (v == null) return;
        if (!q.gk && DLGK.has(k)) return; // voci da portiere solo ai portieri
        const label = ty === "@R" ? "Rating" : (D.lab[ty] || DLF[k] || k);
        by[k] = [k, label, v, tot && q.v[tot] != null ? q.v[tot] : null, tot && q.v[tot] != null ? fm : fm === "fractionWithPercentage" ? "integer" : fm || "integer"];
      });
      const groups = Object.keys(DLG).map((g) => [g, DLT[g], DLG[g].map((k) => by[k]).filter(Boolean)]).filter((g) => g[2].length);
      if (groups.length) pl[p[7]] = [p[0], tid, q.gk || p[8] === 0 ? 1 : 0, groups];
    });
  });
  if (Object.keys(pl).length) { out.pl = pl; out.plSrc = "diretta"; }
}

// Classifica di riserva quando FotMob non risponde (02/12/2026): stesse righe e stessi gruppi della tabella archiviata (arch/<fm>/<stagione in corso>.json),
// ma i numeri (partite, V/N/P, gol, punti) si ricalcolano dai risultati finiti del calendario (aggiornati dalle altre fonti). Zone e colori restano legati alla posizione.
const RAW = "https://raw.githubusercontent.com/matteogiampaoletti246-hue/tiri-dati/main/";
async function ltFallback(id) {
  const jget = async (path) => { const r = await fetch(RAW + path, { cf: { cacheTtl: 120, cacheEverything: true } }); if (!r.ok) throw new Error("raw " + r.status); return r.json(); };
  const idx = await jget("arch/index.json");
  const e = idx[id];
  if (!e || !e.s || !e.s.length) return null;
  const a = await jget("arch/" + id + "/" + e.s[0] + ".json");
  const tabs = a.groups && a.groups.length ? a.groups.map((g) => ({ n: g.n || "", t: g.table })) : a.table ? [{ n: "", t: a.table }] : [];
  if (!tabs.length) return null;
  const fin = (a.fix || []).map((f) => { const m = /^(\d+)\s*-\s*(\d+)$/.exec(String(f[5] || "")); return f[6] && !f[8] && m ? { h: String(f[2]), a: String(f[3]), hs: +m[1], as: +m[2] } : null; }).filter(Boolean);
  const groups = tabs.map((g) => {
    const t = {};
    ["all", "home", "away"].forEach((md) => {
      const base = (g.t && g.t[md]) || (g.t && g.t.all) || [];
      const ids = new Set((g.t.all || []).map((r) => String(r.id)));
      const by = {};
      base.forEach((r) => { by[String(r.id)] = { ...r, played: 0, wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, pts: 0 }; });
      fin.forEach((m) => {
        if (!ids.has(m.h) || !ids.has(m.a)) return;
        [[m.h, m.hs, m.as, true], [m.a, m.as, m.hs, false]].forEach(([tid, us, them, home]) => {
          if ((md === "home" && !home) || (md === "away" && home)) return;
          const r = by[tid]; if (!r) return;
          r.played++; r.gf += us; r.ga += them;
          if (us > them) { r.wins++; r.pts += 3; } else if (us === them) { r.draws++; r.pts += 1; } else r.losses++;
        });
      });
      const rows = Object.values(by);
      rows.forEach((r) => { if (md === "all" && r.deduction && r.deduction.amount) r.pts -= Number(r.deduction.amount) || 0; r.scoresStr = r.gf + "-" + r.ga; r.goalConDiff = r.gf - r.ga; });
      const zones = base.slice().sort((x, y) => (x.idx || 0) - (y.idx || 0)).map((r) => r.qualColor);
      rows.sort((x, y) => y.pts - x.pts || y.goalConDiff - x.goalConDiff || y.gf - x.gf || (x.idx || 0) - (y.idx || 0));
      t[md] = rows.map((r, i) => { const o = { id: r.id, name: r.name, shortName: r.shortName, idx: i + 1, played: r.played, wins: r.wins, draws: r.draws, losses: r.losses, scoresStr: r.scoresStr, goalConDiff: r.goalConDiff, pts: r.pts, qualColor: zones[i] }; if (r.deduction) o.deduction = r.deduction; if (r.pageUrl) o.pageUrl = r.pageUrl; return o; });
    });
    return { n: g.n, t, live: [] };
  });
  return { t: Date.now(), groups, live: [], src: "archivio" };
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...cors(req), "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400" } });
    const u = new URL(req.url);
    try {
      { const pm = u.pathname.match(/^\/pf\/(\d{1,10})\.png$/); if (pm) { // foto giocatore da altre fonti (LiveScore, diretta.it) per chi non l'ha su FotMob: KV idx:ph/<id%100> (foto_extra.py)
        const pid = pm[1], n = Number(pid) % 100;
        let sh = PHMEM.get(n);
        if (!sh || Date.now() - sh.t > 3600000) { let v = null; try { v = env && env.ROSE ? JSON.parse((await env.ROSE.get("idx:ph/" + n)) || "{}") : {}; } catch (e) { v = {}; } sh = { t: Date.now(), v }; PHMEM.set(n, sh); }
        const to = sh.v[pid];
        if (!to || !/^https:\/\//.test(to)) return new Response("", { status: 404, headers: cors(req, { "Cache-Control": "public, max-age=3600" }) });
        return new Response(null, { status: 302, headers: cors(req, { Location: to, "Cache-Control": "public, max-age=86400" }) });
      } }
      if (u.pathname === "/v") { // versione dell'app nativa in uso sul telefono (21/11/2026): ?sha=<commit>&e=start|resume; ?read=1 le ultime 40 (solo versione e ora, niente dati personali)
        if (!env || !env.ROSE) return new Response("[]", { headers: cors(req) });
        const cur = JSON.parse((await env.ROSE.get("diag:app")) || "[]");
        if (u.searchParams.get("read")) return new Response(JSON.stringify(cur), { headers: cors(req, { "Cache-Control": "no-store" }) });
        const sha = String(u.searchParams.get("sha") || "").slice(0, 40), ev = String(u.searchParams.get("e") || "").slice(0, 12);
        if (!/^([0-9a-f]{7,40}|dev)$/.test(sha)) return new Response("{}", { status: 400, headers: cors(req) });
        cur.push({ t: new Date().toISOString(), sha, e: ev });
        await env.ROSE.put("diag:app", JSON.stringify(cur.slice(-40)));
        return new Response("{}", { headers: cors(req, { "Cache-Control": "no-store" }) });
      }
      if (u.pathname === "/r") { // rose da fonti esterne (KV "rose", legato come ROSE): ?k=ls:<id squadra LiveScore> oppure ?k=idx:<paese>/<campionato>
        const k = u.searchParams.get("k") || "";
        if (!env || !env.ROSE || !/^(ls|idx):[a-z0-9\/-]{1,60}$/.test(k)) return new Response("{}", { status: 400, headers: cors(req) });
        const v = await env.ROSE.get(k);
        return new Response(v || "null", { status: v ? 200 : 404, headers: cors(req, { "Cache-Control": "public, max-age=300" }) });
      }
      if (u.pathname === "/s") {
        const all = await Promise.all(LEGHE.map((lg) => espn("/" + lg + "/scoreboard").then((j) => scoreboard(j, lg)).catch(() => [])));
        return new Response(JSON.stringify({ t: Date.now(), ev: all.flat() }), { headers: cors(req) });
      }
      if (u.pathname === "/d") {
        const dt = u.searchParams.get("date");
        if (!/^\d{8}$/.test(dt || "")) return new Response("{}", { status: 400, headers: cors(req) });
        const old = dt < new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
        const all = await Promise.all((u.searchParams.get("dom") === "1" ? LEGHE : CUPS).map((lg) => espn("/" + lg + "/scoreboard?dates=" + dt, old ? 3600 : 60).then((j) => scoreboard(j, lg)).catch(() => [])));
        return new Response(JSON.stringify({ t: Date.now(), ev: all.flat() }), { headers: cors(req, { "Cache-Control": "public, max-age=" + (old ? 3600 : 60) }) });
      }
      if (u.pathname === "/cs") {
        const lg = u.searchParams.get("lg"), dbg = u.searchParams.get("dbg");
        if (!CUPS.includes(lg)) return new Response("{}", { status: 400, headers: cors(req) });
        const n = new Date(), y0 = n.getUTCMonth() + 1 >= 8 ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
        let ev = [], src = "espn", err = null;
        try {
          const j = await espn("/" + lg + "/scoreboard?dates=" + y0 + "0901-" + (y0 + 1) + "0630&limit=400", 300);
          ev = scoreboard(j, lg);
        } catch (e) { err = String(e); }
        const FID = { "uefa.champions": 42, "uefa.europa": 73, "uefa.europa.conf": 10216 };
        if (!ev.length && FID[lg]) {
          try {
            const r = await fetch("https://www.fotmob.com/api/data/leagues?id=" + FID[lg] + "&ccode3=ITA&timezone=Europe%2FRome", { headers: FMH, cf: { cacheTtl: 300, cacheEverything: true } });
            if (!r.ok) throw new Error("FotMob " + r.status);
            const j = await r.json(), fx = (j.fixtures && j.fixtures.allMatches) || [];
            const logo = (id) => id ? "https://images.fotmob.com/image_resources/logo/teamlogo/" + id + ".png" : null;
            ev = fx.filter((x) => x.status && x.status.utcTime && !(x.status.cancelled)).map((x) => {
              const st = x.status, fin = !!st.finished, ini = !!st.started, sc = String(st.scoreStr || "").match(/(\d+)\s*-\s*(\d+)/);
              return { lg, id: "fm" + x.id, fm: x.id, d: st.utcTime, st: fin ? "post" : ini ? "in" : "pre", nm: fin ? "STATUS_FULL_TIME" : ini ? "STATUS_IN_PROGRESS" : "STATUS_SCHEDULED", det: fin ? "FT" : "",
                hl: logo(x.home && x.home.id), al: logo(x.away && x.away.id), h: x.home && (x.home.name || x.home.shortName), a: x.away && (x.away.name || x.away.shortName),
                sh: sc ? sc[1] : null, sa: sc ? sc[2] : null };
            });
            src = "fotmob";
          } catch (e) { err = (err ? err + " | " : "") + String(e); }
        }
        return new Response(JSON.stringify({ t: Date.now(), ev, src, ...(dbg ? { err, n: ev.length } : {}) }), { headers: cors(req, { "Cache-Control": "public, max-age=300" }) });
      }
      if (u.pathname === "/lu") { // formazione ufficiale UEFA: ?lg=ucl|uel|uecl&h=<casa>&a=<ospite>&ko=<ISO>&id=<id FotMob, facoltativo>
        const lg = u.searchParams.get("lg"), h = u.searchParams.get("h"), a = u.searchParams.get("a"), ko = u.searchParams.get("ko"), id = u.searchParams.get("id");
        if (!UEFA_COMP[lg] || !h || !a || !ko) return new Response("{}", { status: 400, headers: cors(req) });
        const uid = await uefaFind(lg, h, a, ko);
        if (!uid) return new Response(JSON.stringify({ t: Date.now(), ok: 0 }), { headers: cors(req, { "Cache-Control": "public, max-age=3" }) });
        const [lu, fmj] = await Promise.all([
          uefaGet("matches/" + uid + "/lineups", 2),
          /^\d{5,10}$/.test(id || "") ? fetch("https://www.fotmob.com/api/data/matchDetails?matchId=" + id, { headers: FMH, cf: { cacheTtl: 3, cacheEverything: true } }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null,
        ]);
        const fl = (fmj && fmj.content && fmj.content.lineup) || {};
        const hT = lu && lu.lineupStatus !== "NOT_AVAILABLE" ? uefaTeam(lu.homeTeam, fl.homeTeam) : null, aT = lu && lu.lineupStatus !== "NOT_AVAILABLE" ? uefaTeam(lu.awayTeam, fl.awayTeam) : null;
        return new Response(JSON.stringify({ t: Date.now(), ok: hT && aT ? 1 : 0, uid, ty: "standard", h: hT, a: aT }), { headers: cors(req, { "Cache-Control": "public, max-age=2" }) });
      }
      if (u.pathname === "/fx") {
        globalThis.__NS = u.searchParams.get("nosrc") || ""; // diagnosi 10/12/2026: nosrc=e,p,l,3 salta ESPN, PitchAPI, LiveScore, 365Scores
        const id = u.searchParams.get("id");
        if (!/^(\d{5,10}|dl[A-Za-z0-9]{4,12}_\d{9,11})$/.test(id || "")) return new Response("{}", { status: 400, headers: cors(req) });
        if (u.searchParams.get("dbg") === "1") { const g = await giorniFind(id).catch((e) => "ERR " + e); return new Response(JSON.stringify({ g, mem: [...GIORNI_MEM.entries()].map(([k, v]) => [k, v.m.length]) }), { headers: cors(req) }); }
        const altQ = { l: u.searchParams.get("l"), s: u.searchParams.get("s"), h: u.searchParams.get("h"), a: u.searchParams.get("a"), k: u.searchParams.get("k"), hi: /^\d+$/.test(u.searchParams.get("hi") || "") ? u.searchParams.get("hi") : null, ai: /^\d+$/.test(u.searchParams.get("ai") || "") ? u.searchParams.get("ai") : null };
        const altGo = async () => { if (!altQ.l && !/^dl/.test(id)) { const g0 = await giorniFind(id, altQ.k).catch(() => null); if (g0 && g0.fm) { altQ.l = String(g0.fm); altQ.k = altQ.k || g0.k; altQ.h = altQ.h || g0.h; altQ.a = altQ.a || g0.a; } } const hitA = ALTMEM.get(id); if (hitA && Date.now() - hitA.t < hitA.ttl) return new Response(hitA.b, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "alt-mem" }) }); let o; try { o = await fxAlt(id, altQ, env); } catch (e) { if (!altQ.l) return new Response(JSON.stringify({ errore: "alt " + e }), { status: 502, headers: cors(req) }); o = null; } if (altQ.l && !(o && o.st && !o.fin) && !(Date.parse(altQ.k || "") > Date.now())) { const AR = await fxArch(id, altQ).catch(() => null); if (AR) o = fxArchMerge(o, AR); } if (!o) return null; if (o.h && o.a && (!(o.h.co && o.h.co.n) || !(o.a.co && o.a.co.n))) await coachFill(o, [], env, ctx, altQ.k).catch(() => {}); if (!o.mo && (o.st || o.fin)) { const mo2 = shotMomentum(o.sh, o.hi, o.ai, !!o.fin, o.lc && o.lc.s != null ? Math.floor(o.lc.s / 60) : null); if (mo2) o.mo = mo2; } if (o.ht && htEarly(Date.parse(altQ.k || ""))) { o.ht = false; if (o.clk === "HT") o.clk = null; if (o.lc) o.lc = { ...o.lc, ht: 0 }; } const b = JSON.stringify(o); fxPreSave(id, env, ctx, o, { matchTimeUTCDate: altQ.k || "" }, null, b); ALTMEM.delete(id); ALTMEM.set(id, { t: Date.now(), b, ttl: o.st && !o.fin ? 1500 : o.fin && Date.parse(altQ.k || "") < Date.now() - 4 * 3600000 ? 600000 : 20000 }); while (ALTMEM.size > 80) ALTMEM.delete(ALTMEM.keys().next().value); return new Response(b, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "alt" }) }); };
        if (/^dl/.test(id)) { const x = await altGo().catch(() => null); if (x) return x; if (/^dl/.test(id)) return new Response('{"errore":"nessuna fonte"}', { status: 502, headers: cors(req) }); }
        // partite lontane dal fischio (oltre 1h26): risposta tenuta 5 minuti nella cache di Cloudflare (18/11/2026: con molte partite aperte insieme
        // il worker andava oltre i 10 s e le formazioni sparivano). Dentro la finestra, live e partite finite: sempre fresca.
        const fxKey = new Request("https://fx-cache.scalperlab/fx?id=" + id);
        { const l0 = FXLIVE.get(id); if (l0 && Date.now() - l0.t < 1000) return new Response(l0.b, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "live" }) }); }
        { const m0 = FXMEM.get(id); if (m0 && Date.now() - m0.t < 300000) return new Response(m0.b, { headers: cors(req, { "Cache-Control": "public, max-age=3", "X-Fx-Cache": "mem" }) }); }
        try { const hit = await caches.default.match(fxKey); if (hit) return new Response(hit.body, { headers: cors(req, { "Cache-Control": "public, max-age=3", "X-Fx-Cache": "1" }) }); } catch (e) { /* senza cache si calcola (su workers.dev la cache di Cloudflare puo' non esserci: resta la memoria) */ }
        // Calcolo completo di /fx (FotMob + diretta + altre fonti). Pesante: con molte richieste insieme Cloudflare lo interrompe (limite di CPU,
        // "exceededResources": 22/11/2026 894 interruzioni in 5 minuti), e una richiesta interrotta = nessuna formazione.
        const fxRun = async () => {
          const r = await fetch("https://www.fotmob.com/api/data/matchDetails?matchId=" + id, { headers: FMH, cf: { cacheTtl: 3, cacheEverything: true } });
          if (!r.ok) { if (r.status === 401 || r.status === 403) fmFail(); throw new Error("FotMob " + r.status); }
          const j = await r.json(), c = j.content || {}, lu = c.lineup || {}, rf = c.matchFacts && c.matchFacts.infoBox && c.matchFacts.infoBox.Referee;
          const ph = (pid) => pid ? "https://images.fotmob.com/image_resources/playerimages/" + pid + ".png" : null;
          const team = (t) => {
            if (!t || !(t.starters || []).length) return null;
            // [8] = ruolo FotMob (0 portiere, 1 difesa, 2 centrocampo, 3 attacco): le formazioni "simple" dei campionati minori non hanno coordinate
            const mp = (p) => [p.name, p.shirtNumber != null ? +p.shirtNumber || p.shirtNumber : null, p.horizontalLayout ? p.horizontalLayout.x : null, p.horizontalLayout ? p.horizontalLayout.y : null, !!p.isCaptain, ph(p.id), p.performance && p.performance.rating ? p.performance.rating : null, p.id, p.positionId != null ? p.positionId : p.usualPlayingPositionId != null ? p.usualPlayingPositionId : null];
            const cc = t.coach;
            return { f: t.formation, s: t.starters.map(mp), b: (t.subs || []).map(mp), co: cc ? { id: cc.id, n: cc.name, cc: cc.countryCode } : null };
          };
          let ref = null;
          if (rf && rf.text) {
            const g = (k) => { const x = (rf.stats || []).find((q) => q.type === k); return x || null; };
            const y = g("yellowCards"), fo = g("fouls"), mt = g("matches"), rd = g("redCards"), pe = g("penalties");
            ref = { n: rf.text, cc: rf.countryCode, y: y ? y.value : null, ya: y ? y.average : null, fo: fo ? fo.value : null, foa: fo ? fo.average : null, mt: mt ? mt.value : null, r: rd ? rd.value : null, pen: pe ? pe.value : null };
          }
          const g2 = j.general || {}, hd = j.header || {}, stt = hd.status || {}, tm = hd.teams || [];
          const lt = stt.liveTime || {}, hf = stt.halfs || {};
          const clean = (x) => String(x == null ? "" : x).replace(/[\u200e\u200f]/g, "");
          const live = !!(stt.started && !stt.finished && !stt.cancelled);
          const ht = live && !!hf.firstHalfEnded && !hf.secondHalfStarted;
          const mf = (c.matchFacts && c.matchFacts.events && c.matchFacts.events.events) || [];
          const nm = (x) => (x && x.name) || "";
          let ev = mf.filter((e) => ["Goal", "Card", "Substitution"].includes(e.type) || (e.type === "MissedPenalty" && !e.isPenaltyShootoutEvent)).map((e) => {
            const add = e.overloadTime || 0;
            const o = { ty: e.type, t: e.time, a: add, h: !!e.isHome, ts: e.time * 100 + add };
            if (e.type === "Goal") { Object.assign(o, { n: e.player && e.player.name || e.nameStr, id: e.player && e.player.id || e.playerId, as: e.assistInput || null, aid: e.assistPlayerId || null, og: !!e.ownGoal, pen: /pen/i.test(e.goalDescription || "") || /pen/i.test(e.goalDescriptionKey || ""), sc: e.newScore || null }); }
            else if (e.type === "MissedPenalty") { Object.assign(o, { n: e.player && e.player.name || e.nameStr, id: e.player && e.player.id || e.playerId }); }
            else if (e.type === "Card") { Object.assign(o, { n: e.player && e.player.name || e.nameStr, id: e.player && e.player.id || e.playerId, cd: e.card }); }
            else { const sw = e.swap || []; Object.assign(o, { n: nm(sw[0]), id: sw[0] && +sw[0].id || null, o: nm(sw[1]), oid: sw[1] && +sw[1].id || null }); }
            return o;
          });
          // campionati minori: FotMob a volte non da' matchFacts.events ma i marcatori stanno nell'intestazione (header.events)
          if (!ev.some((x) => x.ty === "Goal") && hd.events) {
            ["homeTeamGoals", "awayTeamGoals"].forEach((k, side) => {
              Object.values(hd.events[k] || {}).forEach((arr) => (Array.isArray(arr) ? arr : []).forEach((g) => {
                const add = g.overloadTime || 0, t = parseInt(g.time, 10);
                if (!Number.isFinite(t)) return;
                ev.push({ ty: "Goal", t, a: add, h: side === 0, ts: t * 100 + add, n: (g.player && g.player.name) || g.fullName || "", id: (g.player && g.player.id) || g.playerId || null, as: g.assistStr || null, aid: g.assistPlayerId || null, og: !!g.ownGoal, pen: /pen/i.test(g.goalDescription || g.type || ""), sc: null });
              }));
            });
          }
          ev.sort((x, y) => x.ts - y.ts);
          const per = (P) => {
            if (!P || !P.stats) return null;
            const seen = {}, out = [];
            P.stats.forEach((grp) => {
              const rows = [];
              (grp.stats || []).forEach((s2) => {
                if (!s2 || s2.type === "title" || !s2.rawStats || s2.rawStats.length < 2) return;
                if (seen[s2.key]) return; seen[s2.key] = 1;
                const a = s2.rawStats[0] || {}, b = s2.rawStats[1] || {};
                rows.push([s2.key, s2.title, a.value, b.value, a.total, b.total, s2.format || null]);
              });
              if (rows.length) out.push([grp.key || grp.title, grp.title, rows]);
            });
            return out;
          };
          const sp = (c.stats && c.stats.Periods) || {};
          const stats = { All: per(sp.All), FirstHalf: per(sp.FirstHalf), SecondHalf: per(sp.SecondHalf) };
          const arr = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : []);
          const pl = {};
          arr(c.playerStats).forEach((q) => {
            if (!q || !q.id) return;
            const groups = arr(q.stats).map((grp) => [grp.key || grp.title || "", grp.title || "", Object.entries(grp.stats || {}).map(([lab, e]) => { const st2 = (e && e.stat) || {}; return [e && e.key, lab, st2.value, st2.total, st2.type]; }).filter((x) => x[0] && x[2] != null)]).filter((g3) => g3[2].length);
            pl[q.id] = [q.name, q.teamId, q.isGoalkeeper ? 1 : 0, groups];
          });
          const shs = ((c.shotmap || {}).shots || []).map((x) => [x.min, x.minAdded, x.teamId, x.playerName, x.x, x.y, x.eventType, x.isBlocked ? 1 : 0, x.isOnTarget ? 1 : 0, x.blockedX, x.blockedY, x.goalCrossedY, x.goalCrossedZ, x.expectedGoals, x.expectedGoalsOnTarget, x.shotType, x.situation, x.isOwnGoal ? 1 : 0, x.period]);
          const mo = ((c.momentum || {}).main || {}).data || null;
          const out = { t: Date.now(), hi: g2.homeTeam && g2.homeTeam.id, ai: g2.awayTeam && g2.awayTeam.id, sh: shs, mo: mo && mo.length ? mo.map((q) => ({ minute: q.minute, value: q.value })) : null, ty: lu.lineupType || null, started: !!g2.started, fin: !!g2.finished, st: live, sc: tm.length > 1 ? [tm[0].score, tm[1].score] : null, clk: clean(lt.short), ht, ev, stats, pl, h: team(lu.homeTeam), a: team(lu.awayTeam), ref };
          // Catena formazioni (regola fissa 14/11/2026): vale la prima fonte che ha i DUE undici UFFICIALI. FotMob ufficiale con le coordinate resta com'e'
          // (e' la piu' ricca); altrimenti (FotMob vuota, "probabile", "ultima formazione" o "simple") si prova ESPN, poi PitchAPI, poi LiveScore: appena una
          // pubblica la formazione ufficiale prende il posto di quella probabile. Nome, foto, voto e id restano di FotMob dove coincide lo stesso giocatore.
          const noXY = (t) => !t || (t.s || []).some((p) => p[2] == null);
          const fmOfficial = /^(standard|official|confirm)/i.test(String(lu.lineupType || ""));
          // diretta.it al primo posto (richiesta utente 15/11/2026, `worker/diretta.js`): ufficiali di diretta prima di ogni altra fonte; a partita iniziata
          // con la formazione FotMob completa non si cambia piu' (il live resta com'era). Le probabili di diretta passano davanti a quelle di FotMob e all'ultima formazione,
          // ma mai davanti a una formazione ufficiale di un'altra fonte. Se diretta non risponde o non e' abbinata, la catena resta quella di prima.
          const fm0 = { h: out.h, a: out.a };
          const fmReady = fmOfficial && !noXY(out.h) && !noXY(out.a);
          // le altre fonti partono subito, insieme a diretta (si usano solo se servono)
          const mkAlt = () => ({ hi: out.hi, ai: out.ai });
          const needAlt = noXY(out.h) || noXY(out.a) || (!fmOfficial && !g2.started);
          const altP = needAlt ? (async () => { const [aE, aP, aL] = [mkAlt(), mkAlt(), mkAlt()]; await Promise.all([espnLineups(aE, g2), pitchLineups(aP, id, env), lsLineups(aL, g2.matchTimeUTCDate || stt.utcTime, !!(g2.started || g2.finished))]); return aE.h ? aE : aP.h ? aP : aL.h ? aL : mkAlt(); })() : null;
          const dl = await dlLineups(g2, stt, id, env);
          out.luDl = dl ? (dl.official && dl.h && dl.h.f && dl.a && dl.a.f ? 2 : 1) : 0; // vedi fxAlt
          let dlDone = false;
          if (dl && dl.official && !fmReady) { // ufficiale: vale la prima fonte che la mostra; FotMob con i posti in campo gia' completa resta com'e'
            [out.h, out.a] = await Promise.all([dlFill(dl.h, fm0.h, out.hi), dlFill(dl.a, fm0.a, out.ai)]);
            out.luSrc = "diretta"; out.ty = "standard"; dlDone = true;
            // ufficiale di diretta in solo elenco (senza modulo, 25/11/2026): i posti in campo da FotMob/ESPN/PitchAPI se hanno gli STESSI 11; se no elenco
            if (noXY(out.h) || noXY(out.a)) {
              const alt = altP ? await altP.catch(() => null) : null;
              const pos = (t, src) => {
                if (!t || !src || noXY(src)) return null;
                const rows = (t.s || []).map((p) => { const q = (src.s || []).find((x) => x[2] != null && samePerson(x[0], p[0])); return q ? [p[0], p[1] != null ? p[1] : q[1], q[2], q[3], p[4] || q[4], p[5] || q[5], p[6] || q[6], p[7] || q[7], p[8] != null ? p[8] : q[8]] : null; });
                return rows.length === 11 && rows.every(Boolean) ? { ...t, f: t.f || src.f, s: rows } : null;
              };
              const H = pos(out.h, dl.ph) || pos(out.h, fm0.h) || pos(out.h, alt && alt.h) , A = pos(out.a, dl.pa) || pos(out.a, fm0.a) || pos(out.a, alt && alt.a);
              if (H && A) { out.h = H; out.a = A; }
              else { [out.h, out.a] = await Promise.all([rosaMark(out.h, out.hi), rosaMark(out.a, out.ai)]); out.luList = 1; }
            }
            if (out.luList) { out.h = { ...out.h, l: 1 }; out.a = { ...out.a, l: 1 }; } // l: elenco senza posti in campo (l'app lo mostra in colonna)
          }
          if (!dlDone && (noXY(out.h) || noXY(out.a) || (!fmOfficial && !g2.started))) {
            const fmH = out.h, fmA = out.a;
            // ESPN, PitchAPI e LiveScore si leggono INSIEME (18/11/2026: in fila arrivavano a 3-9 secondi e con piu' richieste il sito superava i 10 s:
            // partite senza formazione); vale sempre la prima della gerarchia che ce l'ha (ESPN, poi PitchAPI, poi LiveScore)
            const alt = (altP ? await altP : null) || mkAlt();
            // FotMob gia' UFFICIALE (senza posti in campo) e l'altra fonte solo PROBABILE (21/11/2026): mai i titolari probabili al posto di quelli ufficiali.
            // Dall'altra fonte si prendono solo i posti in campo e solo se tutti gli 11 ufficiali ci sono anche li'; se no restano gli 11 ufficiali in elenco.
            const altOff = /^(standard|official|confirm)/i.test(String(alt.ty || ""));
            if (fmOfficial && !altOff && fmH && fmA && alt.h && alt.a) {
              const pos = (fm, t) => {
                const rows = (fm.s || []).map((p) => { const q = (t.s || []).find((x) => x[2] != null && samePerson(x[0], p[0])); return q ? [p[0], p[1], q[2], q[3], p[4], p[5], p[6], p[7], p[8]] : null; });
                return rows.length === 11 && rows.every(Boolean) ? { ...fm, f: fm.f || t.f, s: rows } : null;
              };
              const H = pos(fmH, alt.h), A = pos(fmA, alt.a);
              if (H && A) { out.h = H; out.a = A; }
              else if (noXY(fmH) || noXY(fmA)) { [out.h, out.a] = await Promise.all([rosaMark(fmH, out.hi), rosaMark(fmA, out.ai)]); out.luList = 1; }
            } else if (alt.h && alt.a && !alt.luList) {
              out.h = fmFill(alt.h, fmH, !fmOfficial); out.a = fmFill(alt.a, fmA, !fmOfficial); out.luSrc = alt.luSrc;
              // il tipo e' quello dei giocatori mostrati: titolari probabili dell'altra fonte = "probabile", anche se FotMob diceva "ufficiale" senza giocatori
              if (!out.ty || out.ty === "unavailable" || !fmOfficial || !altOff) out.ty = alt.ty;
            } else if (alt.h && alt.a && !fmH && !fmA) {
              // soli nomi ufficiali (nessuna fonte con i posti in campo): elenco in colonna
              [out.h, out.a] = await Promise.all([rosaMark(alt.h, out.hi), rosaMark(alt.a, out.ai)]);
              out.luSrc = alt.luSrc; out.luList = 1;
              if (!out.ty || out.ty === "unavailable" || !altOff) out.ty = alt.ty;
            }
          }
          // formazione PROBABILE di diretta.it: davanti a ogni altra probabile; ma non a titolari ufficiali gia' presi da un'altra fonte
          // (16/11/2026: diretta vince su QUALSIASI altra probabile, anche ESPN/PitchAPI/LiveScore/ultima formazione; cede solo a una formazione ufficiale gia' presa da un'altra fonte)
          // qualsiasi ufficiale (anche in solo elenco, senza posti in campo) batte ogni probabile (25/11/2026)
          const otherOfficial = /^(standard|official|confirm)/i.test(String(out.ty || "")) && !!out.h && !!out.a && (out.h.s || []).length >= 11 && (out.a.s || []).length >= 11;
          if (!dlDone && dl && !dl.official && !g2.started && !otherOfficial) {
            [out.h, out.a] = await Promise.all([dlFill(dl.h, fm0.h, out.hi), dlFill(dl.a, fm0.a, out.ai)]);
            out.luSrc = "diretta"; out.ty = "predicted";
          }
          // Nessuna fonte ha ancora la formazione (nazionali, amichevoli, campionati minori a giorni dal fischio): formazione PROBABILE = l'ultima formazione
          // iniziale della squadra (FotMob, pagina squadra `overview.lastLineupStats`, la stessa che FotMob usa per "lastStarting11"). Dati veri, mai inventati;
          // niente voti (sono della partita di allora). Ogni squadra a parte: se una ha la sua probabile e l'altra no, solo l'altra si completa.
          if (!g2.started && !g2.finished && (!out.h || !out.a)) {
            const last = async (tid) => {
              if (!tid) return null;
              try {
                const T = await fmTeam(tid);
                const ll = T && T.ll;
                if (!ll || (ll.starters || []).length !== 11 || ll.starters.some((q) => !q.horizontalLayout)) return null;
                const mp2 = (q) => [q.name, q.shirtNumber != null ? +q.shirtNumber || q.shirtNumber : null, q.horizontalLayout.x, q.horizontalLayout.y, false, ph(q.id), null, q.id, q.positionId != null ? q.positionId : q.usualPlayingPositionId != null ? q.usualPlayingPositionId : null];
                return { f: ll.formation || null, s: ll.starters.map(mp2), b: [], co: null };
              } catch (e) { return null; }
            };
            const [lh, la] = await Promise.all([out.h ? null : last(out.hi), out.a ? null : last(out.ai)]);
            if (lh) out.h = lh;
            if (la) out.a = la;
            if ((lh || la) && out.h && out.a) { out.ty = "lastStarting11"; out.luSrc = "ultima"; }
          }
          await lsMerge(out, g2.matchTimeUTCDate || stt.utcTime);
          // statistiche: FotMob prima; se non le ha ancora (primi minuti) o non le ha mai (campionati minori) ESPN
          if ((out.st || out.fin) && !(out.stats && out.stats.All && out.stats.All.length)) await espnStats(out, g2);
          // diretta.it (richiesta utente 16/11/2026): risultato ed eventi (gol, assist, cartellini) appena li pubblica, davanti a FotMob; FotMob resta dove ha gli id dei giocatori
          if (!out.fin && out.st) {
            const D = await dlEvents(g2, stt);
            if (D) {
              if (D.sc && D.live) { const cur = out.sc && out.sc[0] != null ? [+out.sc[0] || 0, +out.sc[1] || 0] : [0, 0]; out.sc = [Math.max(cur[0], D.sc[0]), Math.max(cur[1], D.sc[1])]; out.dls = 1; }
              if (D.ev.length) {
                const have = out.ev || [], used = new Set();
                const add = [];
                D.ev.forEach((d) => {
                  const k = have.findIndex((e, i) => !used.has(i) && e.ty === d.ty && !!e.h === !!d.h && Math.abs(e.t - d.t) <= 1 && (d.ty !== "Card" || e.cd === d.cd));
                  if (k >= 0) { used.add(k); if (d.ty === "Goal" && !have[k].as && d.as) have[k].as = d.as; } else add.push(d);
                });
                // REGOLA FISSA (22/11/2026): i gol aggiunti da diretta non possono mai superare il punteggio della squadra (FotMob/diretta);
              // un gol in piu' (rigore sbagliato letto come gol, gol annullato) si scarta
              if (out.sc && out.sc[0] != null) {
                const lim = [+out.sc[0] || 0, +out.sc[1] || 0];
                const cnt = [0, 0];
                have.forEach((e) => { if (e.ty === "Goal") cnt[e.h ? 0 : 1] += 1; });
                for (let i = add.length - 1; i >= 0; i--) { const d = add[i]; if (d.ty !== "Goal") continue; const s2 = d.h ? 0 : 1; if (cnt[s2] + 1 > lim[s2]) add.splice(i, 1); else cnt[s2] += 1; }
              }
              if (add.length) { out.ev = have.concat(add).sort((x, y) => x.ts - y.ts); out.dlEv = add.length; }
              }
            }
          }
          // cronometro preciso: secondi veri di FotMob (liveTime.long "mm:ss"), recupero annunciato dall'arbitro (evento AddedTime del tempo in corso);
          // se FotMob non ha i secondi si usa il minuto di LiveScore (meno 30 s: il minuto "47'" copre 46:00-46:59)
          if (out.st && !out.fin) {
            const lm = String(lt.long || "").match(/^(\d+):(\d{2})/);
            const pEnd = hf.secondExtraHalfStarted ? 120 : hf.firstExtraHalfStarted ? 105 : hf.secondHalfStarted ? 90 : 45;
            const aev = mf.filter((e) => e.type === "AddedTime" && Number(e.time) === pEnd).pop();
            let cs = lm ? +lm[1] * 60 + +lm[2] : null, src = "fm";
            if (cs == null) { const cm = String(out.clk || "").match(/^(\d+)(?:\+(\d+))?/); if (cm) { cs = Math.max(0, (+cm[1] + (+cm[2] || 0)) * 60 - 30); src = "ls"; } }
            // diretta.it (richiesta utente 16/11/2026): e' la fonte piu' puntuale (FotMob ritardava di ~4 minuti); vale il piu' alto tra le fonti, mai indietro
            const dk = await dlClock(g2, stt);
            if (dk && dk.ht && !hf.secondHalfStarted) out.ht = true;
            else if (dk && dk.s != null && dk.s <= pEnd * 60 + 20 * 60 && (cs == null || dk.s > cs)) { cs = dk.s; src = "dl"; }
            // Il cronometro non resta mai indietro (richiesta utente 16/11/2026: Kazakhstan-Slovakia a 24:30 con un gol al 29'): le fonti (liveTime, LiveScore) possono ritardare,
            // quindi vale il piu' alto tra (1) secondi dall'inizio del tempo in corso (orari di inizio tempo di FotMob in `halfs`), (2) minuto dell'ultimo evento del tempo in corso.
            // Entrambi non possono mai superare il tempo vero; (1) solo se plausibile (fuso o formato strani vengono scartati).
            if (!out.ht) {
              const tsOf = (v) => { const q = String(v == null ? "" : v).match(/^(\d{4})(\d{2})(\d{2})[ T]?(\d{2}):?(\d{2}):?(\d{2})/); return q ? Date.UTC(+q[1], +q[2] - 1, +q[3], +q[4], +q[5], +q[6]) : (v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null); };
              const hs0 = hf.secondExtraHalfStarted ? [tsOf(hf.secondExtraHalfStarted), 105 * 60] : hf.firstExtraHalfStarted ? [tsOf(hf.firstExtraHalfStarted), 90 * 60] : hf.secondHalfStarted ? [tsOf(hf.secondHalfStarted), 45 * 60] : hf.firstHalfStarted ? [tsOf(hf.firstHalfStarted), 0] : null;
              if (hs0 && hs0[0]) {
                const est = Math.floor(hs0[1] + (Date.now() - hs0[0]) / 1000);
                if (est >= hs0[1] && est <= pEnd * 60 + 20 * 60 && (cs == null || est > cs + 5)) { cs = est; src = "hs"; }
              }
              const from = { 45: 0, 90: 45, 105: 90, 120: 105 }[pEnd];
              const fl = mf.filter((e) => ["Goal", "Card", "Substitution"].includes(e.type) && !e.isPenaltyShootoutEvent && Number(e.time) > from && Number(e.time) <= pEnd).reduce((a, e) => Math.max(a, Number(e.time) * 60), 0);
              if (fl && (cs == null || cs < fl)) { cs = fl; src = src + "+ev"; }
            }
            // anche il minuto semplice (pagina partita, scheda giocatore) segue il cronometro corretto, con lo stesso formato di FotMob (45+2’)
            if (cs != null && src !== "fm" && !out.ht) { const mn = Math.floor(cs / 60) + 1; out.clk = (mn > pEnd ? pEnd + "+" + (mn - pEnd) : mn) + "\u2019"; }
            if (cs != null || out.ht) out.lc = { s: cs, mx: pEnd, ad: aev ? Number(aev.minutesAddedInput) || 0 : (dk && dk.ad) || 0, ht: out.ht ? 1 : 0, src };
          }
          if (out.h || out.a) [out.h, out.a] = await Promise.all([out.h ? linkMissing(out.h, out.hi) : out.h, out.a ? linkMissing(out.a, out.ai) : out.a]);
          // REGOLA FISSA (utente 21/11/2026): "Formazione ufficiale" solo da 1h15 prima del fischio in poi. Prima di allora qualunque fonte
          // (LiveScore marcava "standard" la formazione 4 ore e mezza prima di Bournemouth-Forest) vale come probabile.
          { const ko0 = Date.parse(g2.matchTimeUTCDate || (stt && stt.utcTime) || ""); if (!out.st && ko0 && ko0 - Date.now() > 75 * 60000 && /^(standard|official|confirm)/i.test(String(out.ty || ""))) { out.ty = "predicted"; out.tyEarly = 1; } }
          // cartellini rossi per squadra (Home, concept A 17/11/2026): rosso diretto e doppio giallo, dagli eventi gia' uniti (FotMob, LiveScore, diretta.it)
          { const rr = [0, 0]; (out.ev || []).forEach((e) => { if (e.ty === "Card" && (e.cd === "Red" || e.cd === "YellowRed")) rr[e.h ? 0 : 1] += 1; }); if (rr[0] || rr[1]) out.rc = rr; }
          // cartellini (21/11/2026): stesso cartellino da due fonti con 2-3 minuti di differenza = uno solo; allenatore o staff segnati come tali (co: 1 allenatore, 2 staff)
          if (Array.isArray(out.ev) && out.ev.length) {
            const cards = out.ev.filter((e) => e.ty === "Card");
            const drop = new Set();
            cards.forEach((e) => { if (e.id || drop.has(e)) return; const twin = cards.find((x) => x !== e && !drop.has(x) && !!x.h === !!e.h && x.cd === e.cd && Math.abs(x.t - e.t) <= 3 && x.n && e.n && samePerson(x.n, e.n)); if (twin) drop.add(e); });
            if (drop.size) out.ev = out.ev.filter((e) => !drop.has(e));
            const inTeam = (t, n) => !!t && [...(t.s || []), ...(t.b || [])].some((p) => p && p[0] && samePerson(p[0], n));
            out.ev.forEach((e) => {
              if (e.ty !== "Card" || !e.n) return;
              const t = e.h ? out.h : out.a;
              if (t && t.co && t.co.n && ((t.co.id && e.id && String(t.co.id) === String(e.id)) || samePerson(t.co.n, e.n))) e.co = 1;
              else if (t && (t.s || []).length >= 11 && (t.b || []).length >= 5 && !inTeam(out.h, e.n) && !inTeam(out.a, e.n)) e.co = 2;
            });
          }
          // FORMAZIONI PRE-PARTITA MAI PERSE (22/11/2026): se questa lettura arriva senza i due undici (fonte lenta o assente in quel momento)
          // ma il worker li aveva gia' (memoria o KV), restano quelli: anche un telefono appena riaperto li riceve subito
          const pre0 = !out.st && !out.fin && !g2.started ? await fxPreGet(id, env) : null;
          if (pre0 && pre0.lu && !(fxFull(out.h) && fxFull(out.a))) { out.h = pre0.lu.h; out.a = pre0.lu.a; out.ty = pre0.lu.ty; out.luSrc = pre0.lu.luSrc; out.luKeep = 1; }
          if (out.luList && out.h && out.a) { out.h = { ...out.h, l: 1 }; out.a = { ...out.a, l: 1 }; } // elenco senza posti in campo: l'app lo mostra in colonna (mai scheda sparita)
        { const ko0 = Date.parse(g2.matchTimeUTCDate || stt.utcTime || ""); if (out.ht && htEarly(ko0)) { out.ht = false; if (out.clk === "HT") out.clk = null; if (out.lc) out.lc = { ...out.lc, ht: 0 }; } }
        const body = JSON.stringify(out);
          fxPreSave(id, env, ctx, out, g2, stt, body);
          const ko = Date.parse(g2.matchTimeUTCDate || stt.utcTime || "");
          if (!out.st && !out.fin && !g2.started && ko && ko - Date.now() > 86 * 60000 && out.h && out.a) {
            FXMEM.delete(id); FXMEM.set(id, { t: Date.now(), b: body });
            while (FXMEM.size > 150) FXMEM.delete(FXMEM.keys().next().value);
            const put = caches.default.put(fxKey, new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } })).catch(() => {});
            if (ctx && ctx.waitUntil) ctx.waitUntil(put);
          }
          if (out.st && !out.fin) { FXLIVE.delete(id); FXLIVE.set(id, { t: Date.now(), b: body }); while (FXLIVE.size > 100) FXLIVE.delete(FXLIVE.keys().next().value); }
          return new Response(body, { headers: cors(req, { "Cache-Control": out.st && !out.fin ? "no-store" : "public, max-age=3" }) }); // live: mai tenuta dal telefono
        };
        // PARTITE NON INIZIATE (regola fissa 22/11/2026, formazioni sparite dopo il ritorno dal background): si risponde SUBITO con l'ultima
        // risposta completa (memoria del worker o KV `idx:fxpre/<id>`, sopravvive alle interruzioni e ai riavvii) e il calcolo nuovo parte dietro
        // (ctx.waitUntil). Se quel calcolo viene interrotto il telefono ha gia' avuto formazioni e dati; al giro dopo (3 s) riceve quelli nuovi.
        // Ultimo minuto prima del fischio, partite iniziate e risposte piu' vecchie di 6 ore: calcolo normale.
        const pre = await fxPreGet(id, env);
        const now0 = Date.now();
        if (pre && pre.body && pre.ko - now0 > 60000 && now0 - pre.t < 6 * 3600000) {
          if (now0 - pre.t >= 2500 && !FXPRE_RUN.has(id)) {
            FXPRE_RUN.add(id);
            // FotMob giu' (401/403): il rinnovo dietro le quinte passa dalle altre fonti (altGo salva in KV), altrimenti la copia vecchia restava fino a 6 ore
            const job = fxRun().catch((e) => (/FotMob 40[13]/.test(String(e)) ? altGo().catch(() => null) : null)).finally(() => FXPRE_RUN.delete(id));
            if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
          }
          return new Response(pre.body, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "pre" }) });
        }
        try { return await fxRun(); } catch (e) {

          // FotMob non risponde: partita non ancora iniziata con una risposta salvata RECENTE (meno di 30 minuti) = si usa quella (mai "nessuna formazione").
          // 2/12/2026: la copia salvata 40 ore prima (formazione FotMob vecchia) passava davanti a diretta.it e alle altre fonti: ora una copia piu' vecchia
          // cede alle altre fonti (altGo: diretta, ESPN, PitchAPI, LiveScore) e resta solo come ultima risorsa.
          const preOk = pre && pre.body && pre.ko - now0 > -15 * 60000;
          if (preOk && now0 - pre.t < 30 * 60000) return new Response(pre.body, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "pre-err" }) });
          if (/FotMob 40[13]/.test(String(e)) || preOk) { const x = await altGo().catch(() => null); if (x) return x; }
          if (preOk) return new Response(pre.body, { headers: cors(req, { "Cache-Control": "no-store", "X-Fx-Cache": "pre-err" }) });
          throw e;
        }
      }
      if (u.pathname === "/m") {
        const lg = u.searchParams.get("lg"), id = u.searchParams.get("id");
        if (!LEGHE.includes(lg) || !/^\d{5,12}$/.test(id || "")) return new Response("{}", { status: 400, headers: cors(req) });
        const j = await espn("/" + lg + "/summary?event=" + id);
        return new Response(JSON.stringify({ t: Date.now(), ...summary(j) }), { headers: cors(req) });
      }
      if (u.pathname === "/f") {
        const dt = u.searchParams.get("date");
        if (!/^\d{8}$/.test(dt || "")) return new Response("{}", { status: 400, headers: cors(req) });
        let j = null; const OK = [47, 54, 87, 53, 55, 42, 73, 10216];
        if (!fmDown()) {
          try {
            const r = await fetch("https://www.fotmob.com/api/data/matches?date=" + dt + "&timezone=Europe%2FRome&ccode3=ITA", { headers: FMH, cf: { cacheTtl: 3, cacheEverything: true } });
            if (r.ok) j = await r.json(); else fmFail();
          } catch (e) { fmFail(); }
        }
        if (!j) { // FotMob non risponde (1/12/2026: 401): elenco del giorno da diretta.it, stesso formato; torna FotMob appena risponde
          const all = u.searchParams.get("all") === "1";
          // 03/12/2026: questo ramo costa CPU (feed di diretta + abbinamenti) e a volte superava il limite del worker (errore 1102 / 503 una volta su due):
          // senza l'elenco del giorno l'app non trovava l'id FotMob e la scheda Formazioni di TUTTE le partite restava vuota. Risposta condivisa 10 s (cache del colo) e in memoria.
          const fbKey = new Request("https://fbday.cache/" + dt + (all ? "?all=1" : ""));
          const memo = FBDAY.get(dt + (all ? "a" : ""));
          if (memo && Date.now() - memo.t < 10000) return new Response(memo.b, { headers: cors(req, { "Cache-Control": "public, max-age=3", "X-F-Cache": "mem" }) });
          try { const ch = await caches.default.match(fbKey); if (ch) { const b = await ch.text(); return new Response(b, { headers: cors(req, { "Cache-Control": "public, max-age=3", "X-F-Cache": "colo" }) }); } } catch (e) { /* cache facoltativa */ }
          const fb = (await fbDayList(dt)).filter((x) => all || OK.includes(x.l));
          const fbBody = JSON.stringify({ t: Date.now(), m: fb, fb: 1 });
          FBDAY.set(dt + (all ? "a" : ""), { t: Date.now(), b: fbBody }); while (FBDAY.size > 30) FBDAY.delete(FBDAY.keys().next().value);
          { const put = caches.default.put(fbKey, new Response(fbBody, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=10" } })).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(put); }
          return new Response(fbBody, { headers: cors(req, { "Cache-Control": "public, max-age=3" }) });
        }
        const m = [];
        // ?all=1 (22/11/2026): tutte le competizioni del giorno in una risposta sola. La Home nativa lo usa al posto di una richiesta /fx per partita
        // (fino a 36 ogni 3 s: il worker superava il limite di CPU e le richieste delle formazioni venivano interrotte)
        const ALL = u.searchParams.get("all") === "1";
        (j.leagues || []).forEach((l) => { if (!ALL && !OK.includes(l.primaryId || l.id)) return; (l.matches || []).forEach((x) => m.push({ id: x.id, l: l.primaryId || l.id, h: x.home && x.home.name, a: x.away && x.away.name, hi: x.home && x.home.id, ai: x.away && x.away.id, t: x.status && x.status.utcTime, f: !!(x.status && x.status.finished), s: !!(x.status && x.status.started), sc: x.status && x.status.scoreStr || null, lt: x.status && x.status.liveTime ? String(x.status.liveTime.short || "").replace(/[\u200e\u200f]/g, "") : null, rc: (x.home && x.home.redCards) || (x.away && x.away.redCards) ? [(x.home && x.home.redCards) || 0, (x.away && x.away.redCards) || 0] : undefined })); });
        return new Response(JSON.stringify({ t: Date.now(), m }), { headers: cors(req, { "Cache-Control": "public, max-age=3" }) });
      }
      if (u.pathname === "/lt") { // classifica FotMob della competizione (aggiornata ogni 5 s) + partite in corso: ?id=<id FotMob della lega>
        const id = u.searchParams.get("id");
        if (!/^\d{1,6}$/.test(id || "")) return new Response("{}", { status: 400, headers: cors(req) });
        const r = await fetch("https://www.fotmob.com/api/data/leagues?id=" + id + "&ccode3=ITA", { headers: FMH, cf: { cacheTtl: 5, cacheEverything: true } });
        if (!r.ok) {
          const fb = await ltFallback(id).catch(() => null);
          if (fb) return new Response(JSON.stringify(fb), { headers: cors(req, { "Cache-Control": "public, max-age=20" }) });
          throw new Error("FotMob " + r.status);
        }
        const j = await r.json();
        const cut = (x) => (x || []).map((q) => ({ id: q.id, name: q.name, shortName: q.shortName, idx: q.idx, played: q.played, wins: q.wins, draws: q.draws, losses: q.losses, scoresStr: q.scoresStr, goalConDiff: q.goalConDiff, pts: q.pts, qualColor: q.qualColor, og: q.ongoing || null }));
        const groups = [];
        (j.table || []).forEach((tb) => {
          const d = tb.data || {};
          if (d.table && d.table.all) groups.push({ n: d.leagueName || "", t: { all: cut(d.table.all), home: cut(d.table.home), away: cut(d.table.away) } });
          (d.tables || []).forEach((g) => { const t = g.table || {}; if (t.all) groups.push({ n: g.leagueName || "", t: { all: cut(t.all), home: cut(t.home), away: cut(t.away) } }); });
        });
        const live = [];
        ((j.fixtures && j.fixtures.allMatches) || []).forEach((m) => {
          const st = m.status || {};
          if (!st.started || st.finished || st.cancelled) return;
          const sc = String(st.scoreStr || "").split("-").map((v) => parseInt(v, 10));
          if (sc.length !== 2 || sc.some(isNaN)) return;
          const lt = st.liveTime || {};
          live.push([m.id, m.home && m.home.id, m.away && m.away.id, sc[0], sc[1], lt.short || lt.long || ""]);
        });
        // FotMob durante la diretta mette gia' la partita in corso nella tabella (Venezia 11 partite invece di 10, 6 nov) e lo segna con `ongoing`
        // (id, risultato usato, fase "Clausura - Round 16"). L'app la aggiunge col risultato provvisorio (`applyLive`), quindi qui si toglie da ogni
        // riga che la contiene gia', e ogni gruppo riceve solo le sue partite live (`g.live`): Apertura/Clausura, gironi. Vale per ogni competizione
        // e per le tabelle totale, casa e trasferta: la partita live si conta una volta sola e solo nella fase giusta.
        if (live.length) {
          const fin = { all: {}, home: {}, away: {} };
          ((j.fixtures && j.fixtures.allMatches) || []).forEach((m) => {
            const st = m.status || {};
            if (!st.finished || st.cancelled) return;
            const h = String(m.home && m.home.id), a = String(m.away && m.away.id);
            fin.all[h] = (fin.all[h] || 0) + 1; fin.all[a] = (fin.all[a] || 0) + 1;
            fin.home[h] = (fin.home[h] || 0) + 1; fin.away[a] = (fin.away[a] || 0) + 1;
          });
          const stage = {};
          groups.forEach((g) => ["all", "home", "away"].forEach((md) => (g.t[md] || []).forEach((r) => { if (r.og && r.og.id && r.og.stage) stage[String(r.og.id)] = String(r.og.stage); })));
          const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
          // gruppo della partita: quello il cui nome e' l'inizio della fase FotMob (il piu' lungo); senza fase, ogni gruppo con le due squadre
          const owner = {};
          live.forEach((m) => {
            const sg = norm(stage[String(m[0])]);
            let best = null;
            if (sg) groups.forEach((g, gi) => { const n = norm(g.n); if (n && sg.startsWith(n) && (best === null || n.length > norm(groups[best].n).length)) best = gi; });
            owner[String(m[0])] = best;
          });
          const mine = (g, gi, m) => {
            const ids = new Set((g.t.all || []).map((r) => String(r.id)));
            if (!ids.has(String(m[1])) || !ids.has(String(m[2]))) return false;
            const o = owner[String(m[0])];
            return o === null || o === undefined || o === gi;
          };
          const sub = (rows, md, gl) => (rows || []).forEach((r) => {
            const tid = String(r.id);
            const lm = gl.find((x) => (md !== "away" && String(x[1]) === tid) || (md !== "home" && String(x[2]) === tid));
            if (!lm) return;
            const og = r.og && String(r.og.id) === String(lm[0]) ? r.og : null;
            // dentro se FotMob la segna (`ongoing`); se il campo manca, se le partite giocate superano quelle finite
            const inside = r.og !== undefined && r.og !== null ? !!og : (r.played || 0) > (fin[md][tid] || 0);
            if (!inside) return;
            const home = String(lm[1]) === tid;
            const hs = og && og.hScore != null ? Number(og.hScore) : lm[3], as = og && og.aScore != null ? Number(og.aScore) : lm[4];
            const us = home ? hs : as, them = home ? as : hs;
            const sc = /^(\d+)\D+(\d+)$/.exec(String(r.scoresStr || ""));
            const gf = sc ? Number(sc[1]) - us : 0, ga = sc ? Number(sc[2]) - them : 0;
            r.played -= 1;
            if (us > them) { r.wins -= 1; r.pts -= 3; } else if (us === them) { r.draws -= 1; r.pts -= 1; } else r.losses -= 1;
            if (sc) { r.scoresStr = gf + "-" + ga; r.goalConDiff = gf - ga; }
          });
          const cmp = (a, b) => (b.pts || 0) - (a.pts || 0) || (b.goalConDiff || 0) - (a.goalConDiff || 0) || (parseInt(b.scoresStr, 10) || 0) - (parseInt(a.scoresStr, 10) || 0) || (a.idx || 0) - (b.idx || 0);
          groups.forEach((g, gi) => {
            g.live = live.filter((m) => mine(g, gi, m));
            ["all", "home", "away"].forEach((md) => {
              const rows = g.t[md];
              if (!rows || !rows.length) return;
              sub(rows, md, g.live);
              const zones = rows.slice().sort((a, b) => (a.idx || 0) - (b.idx || 0)).map((r) => r.qualColor);
              rows.sort(cmp).forEach((r, i) => { r.idx = i + 1; r.qualColor = zones[i]; });
            });
          });
        }
        groups.forEach((g) => ["all", "home", "away"].forEach((md) => (g.t[md] || []).forEach((r) => { delete r.og; })));
        return new Response(JSON.stringify({ t: Date.now(), groups, live }), { headers: cors(req, { "Cache-Control": "public, max-age=5" }) });
      }
      if (u.pathname === "/fs") {
        const id = u.searchParams.get("id");
        if (!/^\d{5,10}$/.test(id || "")) return new Response("{}", { status: 400, headers: cors(req) });
        const r = await fetch("https://www.fotmob.com/api/data/matchDetails?matchId=" + id, { headers: FMH, cf: { cacheTtl: 15, cacheEverything: true } });
        if (!r.ok) throw new Error("FotMob " + r.status);
        const j = await r.json(), g = j.general || {}, sm = ((j.content || {}).shotmap) || {};
        const sh = (sm.shots || []).map((s) => [s.min, s.minAdded, s.teamId, s.playerName, s.x, s.y, s.eventType, s.isBlocked ? 1 : 0, s.isOnTarget ? 1 : 0, s.blockedX, s.blockedY, s.goalCrossedY, s.goalCrossedZ, s.expectedGoals, s.expectedGoalsOnTarget, s.shotType, s.situation, s.isOwnGoal ? 1 : 0, s.period]);
        const lu = ((j.content || {}).lineup) || {};
        const coach = (t) => { const c = t && t.coach; if (!c) return null; return { id: c.id, n: c.name || c.fullName || null, cc: c.countryCode || c.ccode || c.country || null }; };
        return new Response(JSON.stringify({ t: Date.now(), hi: g.homeTeam && g.homeTeam.id, ai: g.awayTeam && g.awayTeam.id, fin: !!g.finished, st: !!g.started, sh, co: [coach(lu.homeTeam), coach(lu.awayTeam)] }), { headers: cors(req) });
      }
      if (u.pathname === "/fp") {
        const id = u.searchParams.get("id");
        if (!/^\d{5,10}$/.test(id || "")) return new Response("{}", { status: 400, headers: cors(req) });
        const r = await fetch("https://www.fotmob.com/api/data/matchDetails?matchId=" + id, { headers: FMH, cf: { cacheTtl: 15, cacheEverything: true } });
        if (!r.ok) throw new Error("FotMob " + r.status);
        const j = await r.json(), g = j.general || {}, ps = ((j.content || {}).playerStats) || {};
        const arr = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : []);
        const p = arr(ps).map((q) => ({
          i: q.id, n: q.name, t: q.teamId, gk: !!q.isGoalkeeper,
          g: arr(q.stats).map((grp) => [grp.title || grp.key || "", Object.entries(grp.stats || {}).map(([lab, e]) => { const st = (e && e.stat) || {}; return [lab, e && e.key, st.value, st.total, st.type]; })]),
        }));
        return new Response(JSON.stringify({ t: Date.now(), hi: g.homeTeam && g.homeTeam.id, ai: g.awayTeam && g.awayTeam.id, fin: !!g.finished, p }), { headers: cors(req) });
      }
      if (u.pathname === "/diag4") {
        const out = {};
        const H = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "application/json,*/*", "Accept-Language": "en-US,en;q=0.9" };
        const d = u.searchParams.get("date") || new Date().toISOString().slice(0, 10).replace(/-/g, "");
        try {
          const r = await fetch("https://www.fotmob.com/api/data/matches?date=" + d + "&timezone=Europe%2FRome&ccode3=ITA", { headers: H });
          const j = await r.json();
          const L = (j.leagues || []).filter((l) => [47, 55, 87, 54, 53, 42, 73, 77].includes(l.primaryId || l.id));
          out.leghe = (j.leagues || []).length; out.top = L.map((l) => l.name + ":" + (l.matches || []).length);
          let all = []; (L.length ? L : j.leagues || []).forEach((l) => (l.matches || []).forEach((m) => all.push({ l: l.name, m })));
          const fin = all.filter((x) => x.m.status && x.m.status.finished), live = all.filter((x) => x.m.status && x.m.status.started && !x.m.status.finished);
          out.n_finite = fin.length; out.n_live = live.length;
          const pick = (live[0] || fin[0] || all[0]);
          if (pick) {
            out.partita = pick.l + " " + (pick.m.home && pick.m.home.name) + " - " + (pick.m.away && pick.m.away.name) + " id " + pick.m.id + (live[0] ? " LIVE" : "");
            for (const [k, url] of [["det_data", "https://www.fotmob.com/api/data/matchDetails?matchId="], ["det_api", "https://www.fotmob.com/api/matchDetails?matchId="]]) {
              try {
                const r2 = await fetch(url + pick.m.id, { headers: H }); const x = await r2.text();
                out[k] = { status: r2.status, bytes: x.length, shotmap: x.indexOf('"shotmap"') >= 0, head: x.slice(0, 120) };
                const i = x.indexOf('"shotmap"'); if (i >= 0) out[k].sample = x.slice(i, i + 1100);
              } catch (e) { out[k] = { errore: String(e).slice(0, 100) }; }
            }
          }
        } catch (e) { out.errore = String(e).slice(0, 150); }
        return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (u.pathname === "/diag3") {
        const out = {};
        const H = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "text/html,application/json,*/*", "Accept-Language": "en-US,en;q=0.9" };
        const d = u.searchParams.get("date") || new Date().toISOString().slice(0, 10).replace(/-/g, "");
        const get = async (k, url) => { try { const r = await fetch(url, { headers: H }); const x = await r.text(); out[k] = { status: r.status, bytes: x.length, head: x.slice(0, 160) }; return x; } catch (e) { out[k] = { errore: String(e).slice(0, 100) }; return ""; } };
        const page = await get("home", "https://www.fotmob.com/?date=" + d);
        const nd = page.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
        if (nd) { try { const j = JSON.parse(nd[1]); out.next_keys = Object.keys(j.props.pageProps || {}); out.fallback_keys = Object.keys((j.props.pageProps || {}).fallback || {}).slice(0, 12); out.buildId = j.buildId; } catch (e) { out.next_errore = String(e).slice(0, 80); } }
        out.cont_matchId = (page.match(/matchId/g) || []).length; out.cont_pageUrl = (page.match(/pageUrl/g) || []).length;
        const ix = page.indexOf("matchId"); out.snip_matchId = ix >= 0 ? page.slice(Math.max(0, ix - 200), ix + 400) : null;
        await get("api_data_matches", "https://www.fotmob.com/api/data/matches?date=" + d + "&timezone=Europe%2FRome&ccode3=ITA");
        await get("api_matches", "https://www.fotmob.com/api/matches?date=" + d + "&timezone=Europe%2FRome&ccode3=ITA");
        return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (u.pathname === "/diag2") {
        const out = {};
        const H = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "text/html,application/json,*/*", "Accept-Language": "en-US,en;q=0.9" };
        const d = u.searchParams.get("date") || new Date().toISOString().slice(0, 10).replace(/-/g, "");
        try {
          const r = await fetch("https://www.fotmob.com/?date=" + d, { headers: H });
          const x = await r.text();
          out.giorno = { status: r.status, bytes: x.length, nextdata: x.indexOf("__NEXT_DATA__") >= 0 };
          const m = [...x.matchAll(/"pageUrl":"(\/matches\/[^"]+)"/g)].map((q) => q[1]);
          out.n_partite = m.length; out.esempi = m.slice(0, 5);
          const pick = m.find((q) => /torino|inter|milan|juventus|napoli|roma|lazio/.test(q)) || m[0];
          if (pick) {
            const r2 = await fetch("https://www.fotmob.com" + pick, { headers: H });
            const y = await r2.text();
            out.partita = { url: pick, status: r2.status, bytes: y.length, shotmap: y.indexOf('"shotmap"') >= 0, xg: (y.match(/"expectedGoals":/g) || []).length };
            const i = y.indexOf('"shotmap"');
            out.shotmap_sample = i >= 0 ? y.slice(i, i + 900) : null;
            const k = y.indexOf('"onGoalShot"');
            out.shot_sample = k >= 0 ? y.slice(Math.max(0, k - 500), k + 500) : null;
          }
        } catch (e) { out.errore = String(e).slice(0, 150); }
        return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (u.pathname === "/lsdbg") { // diagnosi LiveScore: ?p=<percorso dopo /v1/api/app/> oppure ?day=YYYYMMDD&team=<nome> (trova l'Eid)
        const H = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15", "Accept": "application/json" };
        const out = {};
        const day = u.searchParams.get("day"), team = (u.searchParams.get("team") || "").toLowerCase();
        if (day) {
          const r = await fetch(LSB + "date/soccer/" + day + "/1?countryCode=GB&locale=en&MD=1", { headers: H });
          const j = await r.json().catch(() => ({}));
          out.eventi = [];
          (j.Stages || []).forEach((st) => (st.Events || []).forEach((e) => { const t = ((e.T1 || [{}])[0].Nm || "") + " - " + ((e.T2 || [{}])[0].Nm || ""); if (!team || t.toLowerCase().includes(team)) out.eventi.push({ Eid: e.Eid, T1: (e.T1 || [{}])[0], T2: (e.T2 || [{}])[0], t, lega: st.Snm || st.Cnm, Esd: e.Esd, Eps: e.Eps }); }));
        }
        const pth = u.searchParams.get("p");
        if (pth) {
          const r = await fetch(LSB + pth, { headers: H });
          const x = await r.text();
          out.p = { status: r.status, bytes: x.length, head: x.slice(0, Math.min(9000, +u.searchParams.get("n") || 500)), shot: (x.match(/.{80}(shotmap|shot_map|ShotMap|"xG"|xGot|shotLocation|Shots?Location|coordinates?).{160}/i) || [""])[0] };
        }
        return new Response(JSON.stringify(out, null, 1), { headers: cors(req, { "Cache-Control": "no-store" }) });
      }
      if (u.pathname === "/s365dbg") { // diagnosi 365Scores: ?h=<casa>&a=<ospite>&ko=<ISO> -> chiavi del gioco (cerca momentum / grafici)
        const o0 = { hi: 1, ai: 2 }; const gid = await s365Game(o0, u.searchParams.get("ko"), u.searchParams.get("h"), u.searchParams.get("a"));
        const j = gid ? await s365Get(S365B + "game/?appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1&gameId=" + gid + "&topBookmaker=0", 20) : null;
        const gm = (j && j.game) || {};
        const find = (o, pre, acc, dep) => { if (!o || typeof o !== "object" || dep > 3) return acc; Object.keys(o).forEach((k) => { if (/moment|chart|graph|pressure|attack|dangerous|trend/i.test(k)) acc.push(pre + k + ":" + JSON.stringify(o[k]).slice(0, 300)); find(o[k], pre + k + ".", acc, dep + 1); }); return acc; };
        return new Response(JSON.stringify({ gid, keys: Object.keys(gm), hits: find(j, "", [], 0).slice(0, 20) }, null, 1), { headers: cors(req, { "Cache-Control": "no-store" }) });
      }
      if (u.pathname === "/dldbg") { // diagnosi diretta.it: ?ko=<ISO>&h=<casa FotMob>&a=<ospite FotMob>[&mid=<id diretta>]
        globalThis.__rawNames = (u.searchParams.get("raw") || "").split(",").filter((x) => /^[a-z_0-9]{3,16}$/.test(x)); const o = await dlDebug(u.searchParams.get("ko") || "", u.searchParams.get("h") || "", u.searchParams.get("a") || "", u.searchParams.get("mid") || null);
        return new Response(JSON.stringify(o, null, 1), { headers: cors(req, { "Cache-Control": "no-store" }) });
      }
      if (u.pathname === "/diag") {
        const out = {};
        const H = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15", "Accept": "application/json,text/plain,*/*" };
        const tryf = async (k, url, hd) => {
          try {
            const r = await fetch(url, { headers: { ...H, ...(hd || {}) } });
            const x = await r.text();
            out[k] = { status: r.status, bytes: x.length, head: x.slice(0, 260), coord: /fieldPosition|coordinate|shotmap|"x":\s*\d/i.test(x), sample: (x.match(/.{60}(fieldPosition|shotmap|expectedGoals).{120}/i) || [""])[0] };
            return x;
          } catch (e) { out[k] = { errore: String(e).slice(0, 100) }; return ""; }
        };
        const d = new Date().toISOString().slice(0, 10);
        const sb = await tryf("sofa_oggi", "https://api.sofascore.com/api/v1/sport/football/scheduled-events/" + d);
        let sid = null; try { const e = (JSON.parse(sb).events || []).find((q) => q.status && q.status.type === "finished") || (JSON.parse(sb).events || [])[0]; sid = e && e.id; out.sofa_evento = e && (e.homeTeam.name + " - " + e.awayTeam.name); } catch (e) {}
        if (sid) { await tryf("sofa_shotmap", "https://api.sofascore.com/api/v1/event/" + sid + "/shotmap"); }
        await tryf("fotmob_giorno", "https://www.fotmob.com/api/matches?date=" + d.replace(/-/g, ""));
        let eid = null, elg = "ita.1";
        for (const lg of ["ita.1", "eng.1", "esp.1", "ger.1", "fra.1", "uefa.champions"]) {
          try { const j = await espn("/" + lg + "/scoreboard"); const e = (j.events || []).find((q) => q.status.type.state !== "pre"); if (e) { eid = e.id; elg = lg; break; } } catch (e) {}
        }
        if (eid) { out.espn_evento = elg + " " + eid; await tryf("espn_summary", BASE + "/" + elg + "/summary?event=" + eid); await tryf("espn_plays", "https://site.api.espn.com/apis/site/v2/sports/soccer/" + elg + "/summary?event=" + eid + "&enable=plays"); await tryf("espn_core_plays", "https://sports.core.api.espn.com/v2/sports/soccer/leagues/" + elg + "/events/" + eid + "/competitions/" + eid + "/plays?limit=300"); }
        return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (u.pathname === "/t") {
        const lg = u.searchParams.get("lg");
        if (!CUPS.includes(lg)) return new Response("{}", { status: 400, headers: cors(req) });
        const r = await fetch("https://site.api.espn.com/apis/v2/sports/soccer/" + lg + "/standings", { headers: { "User-Agent": "Mozilla/5.0" }, cf: { cacheTtl: 600, cacheEverything: true } });
        if (!r.ok) throw new Error("ESPN " + r.status);
        const j = await r.json();
        const st = (e, n) => { const x = (e.stats || []).find((q) => q.name === n); return x ? x.value : null; };
        const groups = (j.children && j.children.length ? j.children : [j]).map((c) => ({
          n: c.name || c.abbreviation || "",
          rows: (((c.standings || {}).entries) || []).map((e) => ({
            t: e.team && (e.team.displayName || e.team.name), id: e.team && e.team.id, l: e.team && e.team.logos && e.team.logos[0] && e.team.logos[0].href,
            rk: st(e, "rank"), p: st(e, "gamesPlayed"), w: st(e, "wins"), d: st(e, "ties"), s: st(e, "losses"),
            gf: st(e, "pointsFor"), ga: st(e, "pointsAgainst"), gd: st(e, "pointDifferential"), pt: st(e, "points"),
          })).sort((a, b) => (a.rk || 99) - (b.rk || 99)),
        }));
        return new Response(JSON.stringify({ t: Date.now(), groups }), { headers: cors(req, { "Cache-Control": "public, max-age=600" }) });
      }
      return new Response("{}", { status: 404, headers: cors(req) });
    } catch (e) {
      return new Response(JSON.stringify({ errore: String(e).slice(0, 120) }), { status: 502, headers: cors(req) });
    }
  },
};
