import { lruSet } from '@/lib/lru';
import { momentumMinutes } from '../lib/momentum';
// Dettaglio partita in diretta da FotMob (tramite il Worker): cronologia, statistiche per tempo,
// mappa tiri, momentum e formazioni. Vale per partite live, di oggi e anche per quelle passate.
import { playerFace } from './faces';
import { dayFile, FM_ID } from './archive';
import { WORKER, BASE } from './load';
import { buildLineup, MATCHES, withRoleXY } from './matches';
import { romeTime } from './util';
import { teamById } from './teams';
import { same } from './live';
import { slug } from './util';
import { applyRefExtra } from './archiveMatch';
import { lineupWindowMs, lineupIsOfficial } from './lineupWindow';
import { realName, renameEvents } from './realNames';
import { sheetDataChanged } from './sheetTick';
import { publishLive, peekLive } from './feedRows';

// Coppe europee: la formazione ufficiale esce prima dal sito UEFA (worker /lu) che da FotMob; FotMob la sostituisce appena la pubblica
const UEFA_LG = { 'champions-league': 'ucl', 'europa-league': 'uel', 'conference-league': 'uecl' };

const dayCache = {};
// dettagli FotMob (pesanti): solo gli ultimi 12
const fxCache = {};
const LU_KEEP = new Map(); // ultima formazione completa per partita (id FotMob), vedi "BLOCCO FORMAZIONI" in loadFm
// 11/12/2026 (regola utente: una formazione mostrata non sparisce piu'): l'ultima formazione completa resta anche sul telefono (ultime 40 partite),
// cosi' sopravvive a chiusura dell'app, ritorno dal background e risposte vuote del server
const LU_STORE = 'sl_lukeep_v1';
const LU_STORE_MAX = 40;
try {
  const st = JSON.parse(localStorage.getItem(LU_STORE) || '[]');
  if (Array.isArray(st)) st.forEach(([k, v]) => { if (k && v && v.h && v.a) LU_KEEP.set(String(k), v); });
} catch (e) { /* memoria del telefono non disponibile */ }
let luSaveT = 0;
const luSave = () => {
  clearTimeout(luSaveT);
  luSaveT = setTimeout(() => {
    try { localStorage.setItem(LU_STORE, JSON.stringify([...LU_KEEP.entries()].slice(-LU_STORE_MAX))); } catch (e) { /* pieno o non disponibile: resta in memoria */ }
  }, 800);
};
const fxOrder = [];
const fxKeep = (id) => { const i = fxOrder.indexOf(id); if (i >= 0) fxOrder.splice(i, 1); fxOrder.push(id); while (fxOrder.length > 12) delete fxCache[fxOrder.shift()]; };

// al massimo 10 s: una richiesta ferma non deve tenere chiusa la pagina della partita (chi chiama gia' gestisce l'errore)
const jget0 = async (url) => {
  const r = await Promise.race([fetch(url, { cache: 'no-store' }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 10000))]);
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};
// worker occupato (503, errore 1102 di Cloudflare): un secondo tentativo dopo 0,8 s invece di restare senza formazione (18/11/2026)
const jget = async (url) => {
  try { return await jget0(url); } catch (e) {
    if (!/^(50[0-4]|timeout)$/.test(String(e && e.message))) throw e; // anche 500/502/504 e attesa scaduta: altri tentativi (03/12/2026: /f dava 503 una volta su due)
    for (let i = 1; i <= 3; i += 1) {
      await new Promise((ok) => setTimeout(ok, 500 * i));
      try { return await jget0(url); } catch (e2) { if (i === 3 || !/^(50[0-4]|timeout)$/.test(String(e2 && e2.message))) throw e2; }
    }
    return jget0(url);
  }
};

const dayFly = {};
// una sola richiesta per giorno anche se partono insieme (la preparazione della partita la avvia in anticipo)
// /fx con nomi e orario della partita: se FotMob non risponde (401 del 1/12/2026) il worker trova la partita su diretta.it / ESPN; con FotMob attivo i dati sono i suoi
export function fxUrl(id, m) {
  const h = m && teamById(m.homeId), a = m && teamById(m.awayId);
  // competizione (id FotMob) e stagione: senza FotMob il worker ricostruisce la partita finita dal nostro archivio (formazioni, voti, statistiche, tiri)
  const lg = m && (m.archive ? m.archive.fm : FM_ID[m.leagueId] || m.fmLg);
  const ex = lg ? `&l=${lg}${m.archive && m.archive.sk ? `&s=${encodeURIComponent(m.archive.sk)}` : ''}` : '';
  // senza orario ma con la data (partite passate aperte da liste di squadra/giocatore): la data fa trovare la stagione giusta nell'archivio (05/12/2026)
  const kd = m && !m.ts && m.date ? `&k=${encodeURIComponent(`${m.date}T12:00:00.000Z`)}` : '';
  if (!h || !a || !m.ts) return `${WORKER}/fx?id=${id}${kd}${ex}`;
  return `${WORKER}/fx?id=${id}&h=${encodeURIComponent(h.name)}&a=${encodeURIComponent(a.name)}&k=${encodeURIComponent(new Date(m.ts).toISOString())}${m.homeId && m.awayId ? `&hi=${m.homeId}&ai=${m.awayId}` : ''}${ex}`;
}
export async function fmDay(iso) {
  const key = iso.replace(/-/g, '');
  if (dayCache[key] && Date.now() - dayCache[key].at < 25000) return dayCache[key].list;
  if (dayFly[key]) return dayFly[key];
  dayFly[key] = (async () => {
    try {
      const d = await jget(`${WORKER}/f?date=${key}`);
      dayCache[key] = { at: Date.now(), list: d.m || [] };
      return dayCache[key].list;
    } finally { delete dayFly[key]; }
  })();
  return dayFly[key];
}

export async function findFmId(m) {
  if (m.fmId) return m.fmId;
  const home = teamById(m.homeId);
  const away = teamById(m.awayId);
  if (!home || !away) return null;
  const list = await fmDay(m.date);
  const hit = list.find((x) => same(home.name, x.h) && same(away.name, x.a));
  if (hit) { m.fmId = hit.id; if (hit.l) m.fmLg = hit.l; }
  else {
    // 03/12/2026: FotMob fermo (401) e l'elenco del giorno del worker non ha i giorni passati: id FotMob e campionato dal calendario archiviato
    // (giorni/, giorni_arch/), cosi' ogni partita passata chiede il suo dettaglio (formazioni, statistiche giocatori, mappa tiri) e non resta con i soli dati base
    const r = await archDayRow(m.date, home.name, away.name);
    if (r) { m.fmId = String(r[0]); m.fmLg = r[1]; }
  }
  return m.fmId || null;
}
const ARCH_DAYS = new Map();
function archDay(iso) {
  const hit = ARCH_DAYS.get(iso);
  if (hit) return hit;
  const p = fetch(`${BASE}giorni_arch/${iso}.json`).then((r) => (r.ok ? r.json() : null)).then((d) => (d && d.m) || []).catch(() => []);
  ARCH_DAYS.set(iso, p);
  while (ARCH_DAYS.size > 12) ARCH_DAYS.delete(ARCH_DAYS.keys().next().value);
  return p;
}
async function archDayRow(iso, hn, an) {
  if (!iso) return null;
  const find = (rows) => (rows || []).find((x) => same(hn, x[5]) && same(an, x[6])) || null;
  const a = await dayFile(iso).catch(() => null);
  return find(a && a.m) || find(await archDay(iso));
}

// ───── traduzioni ─────
const GROUP = {
  top_stats: 'Statistiche principali', shots: 'Tiri', expected_goals: 'Expected goals (xG)', passes: 'Passaggi',
  defense: 'Difesa', duels: 'Duelli', discipline: 'Disciplina', physical_metrics: 'Prestazione fisica', attack: 'Attacco',
};
const LABEL = {
  BallPossesion: 'Possesso palla', expected_goals: 'Expected goals (xG)', total_shots: 'Tiri totali', ShotsOnTarget: 'Tiri in porta',
  touches_opp_box: 'Tocchi in area avversaria', big_chance: 'Occasioni nitide', big_chance_missed_title: 'Occasioni nitide sbagliate',
  accurate_passes: 'Passaggi riusciti', yellow_cards: 'Ammonizioni', red_cards: 'Espulsioni', corners: 'Calci d\'angolo',
  ShotsOffTarget: 'Tiri fuori', blocked_shots: 'Tiri bloccati', shots_woodwork: 'Legni colpiti', shots_inside_box: 'Tiri da dentro l\'area',
  shots_outside_box: 'Tiri da fuori area', expected_goals_open_play: 'xG da azione', expected_goals_set_play: 'xG da palla inattiva',
  expected_goals_non_penalty: 'xG senza rigori', expected_goals_on_target: 'xG sui tiri in porta (xGOT)',
  physical_metrics_distance_covered: 'Distanza percorsa', physical_metrics_running: 'Distanza in corsa', physical_metrics_sprinting: 'Distanza in sprint',
  physical_metrics_number_of_sprints: 'Numero di sprint', passes: 'Passaggi', own_half_passes: 'Nella propria metà campo',
  opposition_half_passes: 'Nella metà campo avversaria', long_balls_accurate: 'Lanci lunghi riusciti', accurate_crosses: 'Cross riusciti',
  player_throws: 'Rimesse laterali', Offsides: 'Fuorigioco', 'matchstats.headers.tackles': 'Contrasti', interceptions: 'Intercetti',
  shot_blocks: 'Blocchi', clearances: 'Respinte', keeper_saves: 'Parate del portiere', duel_won: 'Duelli vinti',
  ground_duels_won: 'Duelli a terra vinti', aerials_won: 'Duelli aerei vinti', dribbles_succeeded: 'Dribbling riusciti',
  fouls: 'Falli commessi',
};
export const labelIt = (key, fallback) => LABEL[key] || fallback;

const ptsFmt = (fmt, v, tot) => {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string' && /\(\d+%\)/.test(v)) return v; // gia' "353 (81%)" (archivio)
  const n = typeof v === 'number' ? v : parseFloat(v);
  const f = (x) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100).replace('.', ','));
  if (fmt === 'integerWithPercentage' || fmt === 'fractionWithPercentage') {
    if (tot) return `${f(n)}/${f(tot)} (${Math.round((n / tot) * 100)}%)`;
    return f(n);
  }
  if (fmt === 'percent') return `${f(n)}%`;
  return f(n);
};

function buildStats(periodGroups) {
  if (!periodGroups) return null;
  return periodGroups.map(([key, title, rows]) => ({
    key,
    title: GROUP[key] || title,
    rows: rows.map(([k, lab, a, b, ta, tb, fmt]) => ({
      key: k,
      label: LABEL[k] || lab,
      home: parseFloat(a) || 0,
      away: parseFloat(b) || 0,
      homeText: key === 'top_stats' && k === 'BallPossesion' ? `${a}%` : ptsFmt(fmt, a, ta),
      awayText: key === 'top_stats' && k === 'BallPossesion' ? `${b}%` : ptsFmt(fmt, b, tb),
    })),
  }));
}


// Partita live: la mappa tiri (`d.sh`) arriva prima delle statistiche a barre. Le righe che derivano dai tiri non scendono mai sotto
// quello che mostra la mappa, cosi' mappa, barre e risultato (`fxScore`) cambiano nello stesso momento. `half`: 1 = primo tempo, 2 = secondo, null = tutta la partita.
function syncShotRows(groups, d, half) {
  if (!groups || !d || !(d.sh || []).length) return groups;
  const live = !!d.st;
  const tot = { h: 0, a: 0, po: { h: 0, a: 0 }, t: { h: 0, a: 0 }, off: { h: 0, a: 0 }, bl: { h: 0, a: 0 }, xg: { h: 0, a: 0 }, all: { h: 0, a: 0 } };
  (d.sh || []).forEach((x) => {
    if (x[17] || (x[6] === 'Goal' && x[4] != null && x[4] < 30)) return; // autogol: non e' un tiro
    if (half) { const pr = String(x[18] || ''); if (half === 1 ? !/first|1/i.test(pr) : !/second|2/i.test(pr)) return; }
    const k = x[2] === d.hi ? 'h' : 'a';
    tot.all[k] += 1;
    tot.xg[k] += Number(x[13]) || 0;
    if (x[7]) tot.bl[k] += 1;
    else if (x[6] === 'Post') { tot.off[k] += 1; tot.po[k] += 1; } // palo/traversa: pallino pieno in mappa, ma NON e' un tiro in porta nelle statistiche (11/12/2026)
    else if (x[8]) tot.t[k] += 1;
    else tot.off[k] += 1;
  });
  // mappa completa (tanti tiri quanti dice la riga "Tiri totali") con almeno un palo: i tiri in porta sono quelli veri della mappa, anche a partita finita
  // e anche se la fonte delle statistiche conta il palo come tiro in porta; i tiri in piu' tolti dalla riga passano ai "fuori" (totale invariato)
  const rowsOf = (k) => { const f = []; groups.forEach((g) => g.rows.forEach((r) => { if (r.key === k) f.push(r); })); return f; };
  const rt = rowsOf('total_shots')[0];
  if (rt) ['h', 'a'].forEach((k) => {
    const side = k === 'h' ? 'home' : 'away';
    if (!tot.po[k] || tot.all[k] < Number(rt[side])) return;
    rowsOf('ShotsOnTarget').forEach((rs) => {
      if (Number(rs[side]) <= tot.t[k]) return;
      const diff = Number(rs[side]) - tot.t[k];
      rs[side] = tot.t[k]; rs[side + 'Text'] = String(tot.t[k]);
      rowsOf('ShotsOffTarget').forEach((ro) => { ro[side] = Number(ro[side]) + diff; ro[side + 'Text'] = String(ro[side]); });
    });
  });
  if (!live) return groups;
  const want = { total_shots: tot.all, ShotsOnTarget: tot.t, ShotsOffTarget: tot.off, blocked_shots: tot.bl, expected_goals: tot.xg };
  groups.forEach((g) => g.rows.forEach((r) => {
    const w = want[r.key];
    if (!w) return;
    const dec = r.key === 'expected_goals';
    if (w.h > r.home + (dec ? 0.004 : 0)) { r.home = dec ? Math.round(w.h * 100) / 100 : w.h; r.homeText = dec ? r.home.toFixed(2) : String(w.h); }
    if (w.a > r.away + (dec ? 0.004 : 0)) { r.away = dec ? Math.round(w.a * 100) / 100 : w.a; r.awayText = dec ? r.away.toFixed(2) : String(w.a); }
  }));
  return groups;
}

const bucket = (mo) => momentumMinutes(mo);

const OUT = { Goal: 'Gol', AttemptSaved: 'Parato', Miss: 'Fuori', Post: 'Palo', Blocked: 'Murato' };
const BODY = { RightFoot: 'Destro', LeftFoot: 'Sinistro', Header: 'Testa', OtherBodyParts: 'Altro' };

// Risultato dal dettaglio FotMob. Nelle partite live l'intestazione (header.teams) arriva a volte DOPO gli eventi e la mappa tiri:
// il punteggio e' il piu' alto tra intestazione, ultimo evento gol (`sc` cumulativo) e gol della mappa tiri (autogol all'altra squadra).
// riga "partita giocata" di un giocatore dalla partita appena finita (/fx): serve alla lista Partite finche' l'archivio non ha ancora la partita
export async function livePlayerRow(m, fmPid) {
  const id = m.fmId || await findFmId(m);
  if (!id) return null;
  const d = await jget(fxUrl(id, m));
  const r = d && d.pl && d.pl[fmPid];
  if (!r || !d.fin) return null;
  const v = {};
  (r[3] || []).forEach((g) => (g[2] || []).forEach((q) => { v[q[0]] = q[2]; }));
  const mins = Math.round(v.minutes_played || 0);
  if (!(mins > 0)) return null;
  return { minutes: mins, goals: v.goals || 0, assists: v.assists || 0, rating: v.rating_title || null };
}

export function fxScore(d) {
  if (!d || !d.sc || d.sc[0] == null) return null;
  let h = Number(d.sc[0]) || 0;
  let a = Number(d.sc[1]) || 0;
  if (d.st) {
    const last = [...(d.ev || [])].reverse().find((e) => e.ty === 'Goal' && Array.isArray(e.sc));
    if (last) { h = Math.max(h, Number(last.sc[0]) || 0); a = Math.max(a, Number(last.sc[1]) || 0); }
    let sh = 0;
    let sa = 0;
    (d.sh || []).forEach((x) => { if (x[6] !== 'Goal') return; if ((x[2] === d.hi) !== !!x[17]) sh += 1; else sa += 1; });
    h = Math.max(h, sh);
    a = Math.max(a, sa);
  }
  return [h, a];
}

// Mappa tiri dal formato del worker (`sh`): usata dalla pagina partita live/recente e dalle partite d'archivio con tiri da altre fonti
export function mapShots(sh, hi) {
  let out = (sh || []).map((s) => ({
    side: s[2] === hi ? 'home' : 'away',
    outcome: s[7] ? 'Murato' : OUT[s[6]] || 'Fuori',
    // un tiro murato non e' un tiro in porta (FotMob lo segna comunque "on target"): non arriva alla porta
    onTarget: (!!s[8] || s[6] === 'Post') && !s[7], // palo/traversa = pallino pieno come un tiro in porta
    bx: s[9] == null ? null : s[9],
    by: s[10] == null ? null : 68 - s[10],
    playerName: s[3],
    // LiveScore non da' il minuto dei tiri non gol: vuoto (mai inventato)
    minute: s[0] == null ? '' : s[1] ? `${s[0]}+${s[1]}` : s[0],
    min: s[0] == null ? 0 : s[0],
    body: s[15] ? BODY[s[15]] || 'Altro' : null,
    situation: s[16],
    xg: s[13] || 0,
    xgot: s[14] || 0,
    // fonti senza il campo periodo (365Scores, LiveScore, ESPN): si ricava dal minuto, il recupero del 1T (45+x) resta nel 1T; senza minuto resta vuoto
    period: s[18] === 1 || s[18] === '1' ? 'FirstHalf' : s[18] === 2 || s[18] === '2' ? 'SecondHalf' : typeof s[18] === 'string' && s[18] ? s[18] : (s[0] == null ? null : s[0] <= 45 ? 'FirstHalf' : s[0] <= 90 ? 'SecondHalf' : null),
    // autogol: il tiro e' registrato a favore del difensore ma sta nella sua area, non e' un tiro della squadra
    own: !!s[17] || (OUT[s[6]] === 'Gol' && s[4] != null && s[4] < 30),
    px: s[4],
    // FotMob misura la larghezza al contrario di come la guarda chi vede il campo da sopra: si specchia (campo e porta)
    py: s[5] == null ? s[5] : 68 - s[5],
    gy: s[11] == null ? s[11] : 68 - s[11],
    gz: s[12],
    x: Math.max(0, Math.min(1, s[4] / 105)),
    y: Math.max(0, Math.min(1, 1 - s[5] / 68)),
  }));
  // autogol: e' un gol della squadra avversaria. Si mostra nell'area di chi lo subisce (specchiato), con il nome del difensore
  out = out.map((s) => (s.own ? {
    ...s, own: false, og: true, side: s.side === 'home' ? 'away' : 'home',     px: s.px == null ? s.px : 105 - s.px, py: s.py == null ? s.py : 68 - s.py, gy: s.gy == null ? s.gy : 68 - s.gy,
    x: 1 - s.x, y: 1 - s.y, xg: 0, xgot: 0,
  } : s));
  return out;
}

export function applyFm(m, d, playerLookup) {
  if (!d) return m;
  const home = teamById(m.homeId);
  const away = teamById(m.awayId);

  // eventi
  const events = [];
  (d.ev || []).forEach((e) => {
    const team = e.h ? 'home' : 'away';
    const minute = e.a ? `${e.t}+${e.a}` : e.t;
    if (e.ty === 'Goal') events.push({ minute, type: 'goal', team, name: e.n, assist: e.as, pen: !!e.pen, og: !!e.og, score: e.sc ? [e.sc[0], e.sc[1]] : null });
    else if (e.ty === 'Card') events.push({ minute, type: /red/i.test(e.cd || '') ? 'red' : 'yellow', team, name: cardName(e), staff: e.co || 0, second: /yellowred|second/i.test(e.cd || '') });
    else if (e.ty === 'MissedPenalty') events.push({ minute, type: 'misspen', team, name: e.n });
    else if (e.ty === 'Substitution') events.push({ minute, type: 'sub', team, name: e.o, inName: e.n });
  });
  if (events.length || d.started) m.events = events;

  // stato e risultato
  if (d.sc && d.sc[0] != null) {
    if (d.st && !d.fin) { // finita = mai "in corso" (il ripiego senza FotMob manda st anche a partita finita)
      m.liveScore = fxScore(d);
      if (m.fmId) publishLive(m.fmId, m.liveScore, d.ht ? 'HT' : Number.isFinite(parseInt(String(d.clk), 10)) ? String(parseInt(String(d.clk), 10)) : undefined); // la Home nativa applica lo stesso risultato all'istante
      { const sh = peekLive(m.fmId); if (sh && sh.score[0] + sh.score[1] > m.liveScore[0] + m.liveScore[1]) m.liveScore = sh.score; } // se la Home l'ha gia' avuto piu' alto (stessa funzione), vale quello
      const mm = parseInt(String(d.clk), 10);
      if (Number.isFinite(mm)) m.liveMinute = mm;
      m.liveHalf = !!d.ht;
      // cronometro con i secondi + recupero annunciato (data/liveClock.js)
      // cronometro fluido (21/11/2026, aggiornamenti ogni secondo): le fonti arrivano con qualche secondo di ritardo diverso a ogni risposta;
      // se il nuovo valore e' entro 5 s da quello che sta scorrendo si continua senza salti (si riaggancia all'istante attuale), altrimenti si corregge
      if (d.lc) {
        const now = Date.now();
        const nc = { s: d.lc.s, mx: d.lc.mx, ad: d.lc.ad || 0, ht: !!d.lc.ht, src: d.lc.src, at: now };
        const pc = m.liveClock;
        if (pc && !pc.ht && !nc.ht && pc.s != null && nc.s != null && pc.mx === nc.mx && now - pc.at < 120000) {
          const cur = pc.s + (now - pc.at) / 1000;
          const diff = nc.s - cur;
          if (diff > -10 && diff < 5) { nc.s = cur; } // fonti in ritardo fino a 10 s: mai indietro; avanti oltre 5 s: si corregge
        }
        m.liveClock = nc;
      }
      m.status = 'live';
      m.liveAt = Date.now();
    } else if (d.fin) {
      m.score = [Number(d.sc[0]), Number(d.sc[1])];
      m.status = 'finished';
      m.minute = 90;
      m.liveScore = null;
      m.liveHalf = false;
      m.liveClock = null;
    }
  }

  // statistiche per tempo
  const all = syncShotRows(buildStats(d.stats && d.stats.All), d, null);
  if (all) {
    m.statPeriods = { all, first: syncShotRows(buildStats(d.stats.FirstHalf), d, 1), second: syncShotRows(buildStats(d.stats.SecondHalf), d, 2) };
    m.statGroups = all.map((g) => ({ title: g.title, rows: g.rows }));
    const flat = {};
    all.forEach((g) => g.rows.forEach((r) => { flat[r.key] = [r.home, r.away]; }));
    m.stats = {
      possesso: flat.BallPossesion, xg: flat.expected_goals, tiri: flat.total_shots, tiriInPorta: flat.ShotsOnTarget,
      occasioni: flat.big_chance, corner: flat.corners, falli: flat.fouls, cartellini: flat.yellow_cards, passaggi: flat.passes, fuorigioco: flat.Offsides,
    };
    Object.keys(m.stats).forEach((k) => !m.stats[k] && delete m.stats[k]);
  }

  m.momentum = bucket(d.mo);

  // mappa tiri
  m.shots = mapShots(d.sh, d.hi);
  m.shotsFm = true;
  if (d.pl) m.playerStats = d.pl;

  // formazioni
  if ((d.h && d.h.s && d.h.s.length) || (d.a && d.a.s && d.a.s.length)) {
    const evRows = [];
    (d.ev || []).forEach((e) => {
      const side = e.h ? 'h' : 'a';
      if (e.ty === 'Card' && !e.co) evRows.push([/red/i.test(e.cd || '') ? 'redcard' : 'yellowcard', e.t, 0, '', side, e.n]); // allenatori e staff: mai nei numeri dei giocatori
      if (e.ty === 'Substitution') evRows.push(['substitution', e.t, 0, '', side, e.o, 0, 0, 0, 0, e.n]);
    });
    const goalsBy = {};
    const assistsBy = {};
    // Nome dell'evento ("R. Kolo Muani", fonti senza id) e nome della formazione ("Randal Kolo Muani") differiscono: abbinamento esatto, poi iniziale + cognome (19/12/2026:
    // senza questo mancavano pallone, scarpino e cartellino sui giocatori quando la fonte e' diretta/LiveScore invece di FotMob)
    const nk2 = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const evCount = (map, sd, name) => {
      const ex = map[`${sd}|${name}`];
      if (ex != null) return ex;
      const full = ' ' + nk2(name); const fi = full.trim()[0];
      let tot = 0;
      Object.keys(map).forEach((k) => {
        if (!k.startsWith(sd + '|')) return;
        const kk = nk2(k.slice(2)); const m = kk.match(/^([a-z])( |$)(.*)$/);
        const rest = m && kk.length > 1 && /^[a-z] /.test(kk) ? m[3] : kk;
        if (rest && full.endsWith(' ' + rest) && (rest === kk || kk[0] === fi)) tot += map[k];
      });
      return tot;
    };
    (d.ev || []).forEach((e) => {
      if (e.ty !== 'Goal') return;
      const sd = e.h ? 'h' : 'a';
      if (e.og) return; // l'autogol non e' un gol del giocatore
      if (e.n) goalsBy[`${sd}|${e.n}`] = (goalsBy[`${sd}|${e.n}`] || 0) + 1;
      if (e.as) assistsBy[`${sd}|${e.as}`] = (assistsBy[`${sd}|${e.as}`] || 0) + 1;
    });
    const make = (side, raw, team) => {
      if (!raw || !raw.s || !raw.s.length) return null;
      const pl = [];
      [...raw.s, ...(raw.b || [])].forEach((p) => pl.push([p[0], side, p[6] == null ? null : Math.round(p[6] * 10) / 10, null, evCount(goalsBy, side, p[0]) || 0, evCount(assistsBy, side, p[0]) || 0]));
      const pseudo = { ev: evRows, pl };
      const lu = buildLineup(side, { f: raw.f, s: withRoleXY(raw.s).map((p) => [p[0], p[1], p[2], p[3], p[4], null]), b: (raw.b || []).map((p) => [p[0], p[1], 0, 0, false, null]), co: raw.co && raw.co.n, c: /^(standard|official|confirm)/i.test(String(d.ty || '')) || !!d.started || !!d.fin }, pseudo, team, playerLookup);
      const byName = {};
      [...raw.s, ...(raw.b || [])].forEach((p) => { byName[p[0]] = p; });
      const fix = (e) => {
        const src = byName[e.rawName || e.name];
        if (src) {
          if (!e.photo) e.photo = src[7] ? playerFace(src[7]) : src[5];
          e.fmId = src[7];
          e.captain = !!src[4];
          e.name = realName(src[7], e.name);
          e.initials = e.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
        }
        return e;
      };
      if (raw.co) {
        lu.coach = raw.co.n;
        lu.coachId = raw.co.id;
        lu.coachCc = raw.co.cc;
      }
      lu.xi = lu.xi.map(fix);
      lu.bench = lu.bench.map(fix);
      // solo i nomi ufficiali, senza posti in campo: elenco in colonna, portiere (p[8] === 0, segnato dal worker con la rosa) per primo
      if ((raw.l || d.luList) && raw.s.length === 11) {
        const rows = raw.s.map((p) => ({ name: realName(p[7], p[0]), number: p[1], gk: p[8] === 0, photo: p[5] || null, fmId: p[7] || null }));
        lu.list = [...rows.filter((r) => r.gk), ...rows.filter((r) => !r.gk)];
      }
      return lu;
    };
    const nl = { home: make('h', d.h, home), away: make('a', d.a, away) };
    // una risposta con una squadra sola non cancella mai una formazione completa gia' mostrata (la scheda Formazioni non sparisce)
    const full = (l) => !!(l && l.home && l.away);
    if (full(nl) || !full(m.lineup)) m.lineup = nl;
  }

  if (d.ref && d.ref.n) {
    m.refereeName = d.ref.n;
    m.refereeId = slug(d.ref.n);
    m.refFm = d.ref;
    // campionati aggiunti: medie degli arbitri della stagione per la barra di confronto
    if (m.archive && m.det) applyRefExtra(m);
  }
  if (d.stad && !m.stadium) m.stadium = d.stad;
  m.lineupType = d.ty || null;
  m.lineupList = !!d.luList; // ufficiale in solo elenco (senza posti in campo): si continua ad aggiornare finche' arrivano
  m.lineupDlPend = d.luDl === 1; // diretta c'e' ma non ha ancora la sua formazione ruolo per ruolo: si continua a chiedere (regola 05/12/2026)
  renameEvents(m);
  m.detail = true;
  m.fm = true;
  m.fmAt = Date.now();
  return m;
}

const FX_ERR = []; // ultimi errori di applyFm (al massimo 5), per capire cosa non va senza fermare la pagina
const liveErr = (e) => { FX_ERR.push(String((e && e.message) || e).slice(0, 200)); while (FX_ERR.length > 5) FX_ERR.shift(); };
export const fxErrors = () => FX_ERR.slice();
// solo risultato, minuto, intervallo e stato live/finita: la parte che deve arrivare sempre
export function applyLiveCore(m, d) {
  if (!m || !d || !d.sc || d.sc[0] == null) return;
  const sc = [Number(d.sc[0]), Number(d.sc[1])];
  if (d.st && !d.fin) {
    m.liveScore = sc; m.status = 'live'; m.liveHalf = !!d.ht;
    const mm = parseInt(String(d.clk), 10); if (Number.isFinite(mm)) m.liveMinute = mm;
    if (d.ht && m.liveClock) m.liveClock = { ...m.liveClock, ht: true };
  } else if (d.fin) { m.score = sc; m.status = 'finished'; m.liveScore = null; m.liveHalf = false; m.liveClock = null; }
  m.liveAt = Date.now();
}

// cartellino ad allenatore o staff (worker: co 1/2): segnato come tale nel riassunto, mai confuso con un giocatore (21/11/2026)
const cardName = (e) => (e.n ? (e.co === 1 ? `${e.n} (all.)` : e.co === 2 ? `${e.n} (staff)` : e.n) : e.n);

// Richiesta /fx unica per partita (11/12/2026): la pagina la avvia appena si tocca la riga (`prefetchFx`) e `loadFm` si unisce a quella in corso invece di
// aspettare il resto della preparazione e rifarla; il risultato entra subito in `fxCache`.
const FX_FLY = new Map();
function fxFetch(id, m) {
  let p = FX_FLY.get(String(id));
  if (!p) {
    p = jget(fxUrl(id, m)).then((d) => { fxCache[id] = { at: Date.now(), d }; fxKeep(id); return d; });
    FX_FLY.set(String(id), p);
    const done = () => FX_FLY.delete(String(id));
    p.then(done, done);
  }
  return p;
}
export function prefetchFx(m) {
  try {
    if (!m || !m.fmId || m.placeholder) return;
    if (m.status === 'scheduled' && m.ts - Date.now() > 7 * 86400000) return;
    const c = fxCache[m.fmId];
    if (c && Date.now() - c.at < 3000) return;
    fxFetch(m.fmId, m).catch(() => {});
  } catch (e) { /* prefetch facoltativo */ }
}
// true finche' le formazioni della partita sono in arrivo: la scheda mostra lo scheletro, mai "non disponibili" (11/12/2026)
export const lineupPending = (m) => !!m && !m.fmSettled && !(m.lineup && m.lineup.home && m.lineup.away);
export async function loadFm(m, playerLookup, force = false) {
  try { return await loadFm0(m, playerLookup, force); } finally { if (m) m.fmSettled = true; }
}
async function loadFm0(m, playerLookup, force = false) {
  if (!m || m.placeholder && !m.date) return m;
  if (m.status === 'scheduled' && m.ts - Date.now() > 7 * 86400000) return m; // formazioni da 7 giorni prima (prima 96 ore: le partite del venerdi' restavano senza)
  if (!force && m.fm && m.status !== 'live' && m.status !== 'scheduled' && Date.now() - (m.fmAt || 0) < 300000) return m;
  try {
    const id = await findFmId(m);
    if (!id) return m;
    const c = fxCache[id];
    let d;
    if (c && Date.now() - c.at < (m.status === 'scheduled' ? 1500 : m.status === 'live' ? 800 : m.ts && m.ts < Date.now() - 4 * 3600000 ? 120000 : 3000)) d = c.d; // live: aggiornamento ogni secondo
    else {
      const home = teamById(m.homeId);
      const away = teamById(m.awayId);
      const wantUefa = UEFA_LG[m.leagueId] && home && away && m.status === 'scheduled' && m.ts - Date.now() <= lineupWindowMs(m);
      const lu = wantUefa
        ? jget(`${WORKER}/lu?lg=${UEFA_LG[m.leagueId]}&h=${encodeURIComponent(home.name)}&a=${encodeURIComponent(away.name)}&ko=${encodeURIComponent(new Date(m.ts).toISOString())}&id=${id}`).catch(() => null)
        : null;
      // un errore del worker (502, 1102 senza intestazioni CORS, rete) non deve lasciare la scheda Formazioni vuota: 3 tentativi veloci prima di arrendersi (10/12/2026)
      for (let tr = 0; ; tr++) {
        try { d = await fxFetch(id, m); break; } catch (e) { if (tr >= 2) throw e; await new Promise((r) => setTimeout(r, tr ? 1500 : 500)); }
      }
      if (lu && !lineupIsOfficial({ lineupType: d.ty })) {
        const u = await lu;
        if (u && u.ok && u.h && u.a) d = { ...d, h: u.h, a: u.a, ty: 'standard' };
      }
      fxCache[id] = { at: Date.now(), d };
      fxKeep(id);
    }
    // BLOCCO FORMAZIONI (regola fissa 21/11/2026): una formazione completa gia' ricevuta per una partita non iniziata non sparisce mai
    // perche' una risposta successiva arriva senza (fonte lenta o assente in quel momento): si tiene l'ultima completa (al massimo 400 partite)
    {
      const full = (t) => !!(t && Array.isArray(t.s) && t.s.length >= 11);
      if (d && full(d.h) && full(d.a)) {
        const prev = LU_KEEP.get(String(id));
        // un cambio di formazione si salva; la stessa formazione no (scritture rare)
        if (!prev || prev.ty !== d.ty || prev.h.s.length !== d.h.s.length || prev.a.s.length !== d.a.s.length || JSON.stringify(prev.h.s.map((q) => q[0])) !== JSON.stringify(d.h.s.map((q) => q[0])) || prev.luSrc !== d.luSrc) {
          lruSet(LU_KEEP, String(id), { h: d.h, a: d.a, ty: d.ty, luSrc: d.luSrc }, 400); luSave();
        }
      }
      // anche a partita iniziata o finita (11/12/2026): una risposta senza formazioni non cancella quella gia' vista
      else if (d && LU_KEEP.has(String(id))) { const k = LU_KEEP.get(String(id)); d = { ...d, h: k.h, a: k.a, ty: k.ty, luSrc: k.luSrc }; }
    }
    try { applyFm(m, d, playerLookup); } catch (e) {
      // una parte dei dati con un formato inatteso non deve fermare risultato, minuto e stato (21/11/2026: partita aperta ferma all'intervallo)
      liveErr(e);
      applyLiveCore(m, d);
    }
    sheetDataChanged(); // tendina giocatore gia' aperta: si ricalcola con statistiche e tiri appena arrivati
  } catch {
    /* dettaglio non raggiungibile: si resta con i dati già presenti */
  }
  return m;
}

// Orari reali (ora italiana) delle partite di un giorno, da FotMob.
const synced = {};
export async function syncDayTimes(iso, force = false) {
  if (!force && synced[iso] && Date.now() - synced[iso] < 120000) return 0;
  let list;
  try {
    list = await fmDay(iso);
  } catch {
    return 0;
  }
  synced[iso] = Date.now();
  let changed = 0;
  MATCHES.forEach((m) => {
    if (m.date !== iso) return;
    const home = teamById(m.homeId);
    const away = teamById(m.awayId);
    if (!home || !away) return;
    const hit = list.find((x) => same(home.name, x.h) && same(away.name, x.a));
    if (!hit || !hit.t) return;
    const ts = new Date(hit.t).getTime();
    if (!Number.isFinite(ts)) return;
    if (!hit.fb || !m.fmId) m.fmId = hit.id; // id di ripiego (diretta.it) mai al posto di un id FotMob gia' noto
    if (m.ts !== ts || m.timeKnown === false) {
      m.ts = ts;
      m.kickoff = romeTime(ts);
      m.timeKnown = true;
      changed += 1;
    }
    // stato e risultato dalla stessa fonte della pagina partita: in Home mai un "live" gia' finito o un punteggio vecchio
    if (applyStatus(m, { fin: hit.f, st: hit.s && !hit.f, sc: scoreOf(hit.sc), clk: hit.lt })) changed += 1;
  });
  return changed;
}

const scoreOf = (s) => { const x = String(s || '').match(/(\d+)\s*-\s*(\d+)/); return x ? [Number(x[1]), Number(x[2])] : null; };

// Applica stato/punteggio/minuto (FotMob). Ritorna true se qualcosa e' cambiato.
function applyStatus(m, { fin, st, sc, clk, ht }) {
  const before = `${m.status}|${m.score}|${m.liveScore}|${m.liveMinute}`;
  if (fin && sc) {
    m.status = 'finished'; m.score = sc; m.minute = 90; m.liveScore = null; m.liveHalf = false;
  } else if (st) {
    m.status = 'live';
    if (sc) {
      // la lista del giorno e' piu' lenta del dettaglio: un risultato appena salito non torna indietro per 45 s (poi un gol annullato dal VAR si corregge)
      const cur = m.liveScore;
      const lower = cur && sc[0] + sc[1] < cur[0] + cur[1] && Date.now() - (m.scUp || 0) < 45000;
      if (!lower) {
        if (!cur || sc[0] + sc[1] > cur[0] + cur[1]) m.scUp = Date.now();
        m.liveScore = sc;
      }
    }
    const mm = parseInt(String(clk || ''), 10);
    if (Number.isFinite(mm)) m.liveMinute = mm;
    m.liveHalf = !!ht || /^HT$/i.test(String(clk || ''));
  } else if (!fin && !st && (m.status === 'live' || (m.status === 'finished' && !m.score))) {
    // FotMob dice "non iniziata" (rinvio, ritardo o "finita" solo per l'orologio senza risultato): e' ancora da giocare
    m.status = 'scheduled'; m.liveScore = null; m.minute = null;
  }
  m.statusAt = Date.now();
  return before !== `${m.status}|${m.score}|${m.liveScore}|${m.liveMinute}`;
}

// Partite "sospette" (live, iniziate senza risultato): si chiede lo stato a FotMob prima di mostrarle.
// Top campionati e coppe europee: una richiesta per giorno; gli altri (campionati e coppe aggiunti): una per partita (/fx, la stessa
// che usa la pagina partita, salvata nella sua cache cosi' aprendo la partita i dati sono gli stessi).
const suspect = (m, now) => m.status === 'live' || (m.status === 'scheduled' && m.ts < now) || (m.status === 'finished' && !m.score && now - m.ts < 2 * 86400000);
let refreshing = null;
export function refreshStatus() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const now = Date.now();
    const sus = MATCHES.filter((m) => suspect(m, now) && now - (m.statusAt || 0) > 4000);
    let changed = 0;
    const days = [...new Set(sus.filter((m) => !m.extra).map((m) => m.date))];
    await Promise.all(days.map((iso) => syncDayTimes(iso, true).then((n) => { changed += n; }).catch(() => 0)));
    // solo quelle iniziate nelle ultime 5 ore (le piu' vecchie le corregge partite_extra.json): poche richieste anche su iPhone
    // competizioni dell'archivio (feed del giorno): tante partite insieme, al massimo 24 richieste per giro (prima quelle senza punteggio live)
    const one0 = sus.filter((m) => m.extra && m.fmId && (m.status === 'live' || now - m.ts < 5 * 3600000));
    const feed = one0.filter((m) => m.feed).sort((a, b) => (a.liveScore ? 1 : 0) - (b.liveScore ? 1 : 0) || (a.statusAt || 0) - (b.statusAt || 0)).slice(0, 24);
    // top campionati e coppe europee live: oltre alla lista del giorno anche il dettaglio (lo stesso della pagina partita: gol e risultato arrivano insieme), max 12 per giro
    const liveTop = sus.filter((m) => !m.extra && m.status === 'live').sort((a, b) => (a.statusAt || 0) - (b.statusAt || 0)).slice(0, 12);
    const one = one0.filter((m) => !m.feed).concat(feed, liveTop);
    let i = 0;
    const worker = async () => {
      while (i < one.length) {
        const m = one[i++];
        try {
          const fid = m.fmId || await findFmId(m);
          if (!fid) continue;
          const c = fxCache[fid];
          const d = c && Date.now() - c.at < 3000 ? c.d : await jget(fxUrl(fid, m));
          fxCache[fid] = { at: Date.now(), d };
          fxKeep(fid);
          if (applyStatus(m, { fin: d.fin, st: d.st, sc: fxScore(d), clk: d.clk, ht: d.ht })) changed += 1;
        } catch { /* si riprova al prossimo giro */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    // iniziate da piu' di 5 ore e ancora senza risultato: feed del giorno di tutte le competizioni (giorni/<data>.json, ogni 10 minuti)
    const old = sus.filter((m) => m.extra && m.fmId && m.status !== 'finished' && now - m.ts >= 5 * 3600000 && now - m.ts < 4 * 86400000);
    const oldDays = [...new Set(old.map((m) => m.date))];
    const files = await Promise.all(oldDays.map((iso) => dayFile(iso)));
    const by = {};
    files.forEach((f) => ((f && f.m) || []).forEach((x) => { by[String(x[0])] = x; }));
    old.forEach((m) => {
      const x = by[String(m.fmId)];
      if (x && x[8] === 'f' && applyStatus(m, { fin: true, sc: scoreOf(x[7]) })) changed += 1;
    });
    return changed;
  })().finally(() => { refreshing = null; });
  return refreshing;
}
