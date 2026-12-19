// Partite: elenco da aurora_indice.json (finite) + partite.json (oggi e prossimi giorni) +
// calendario squadra da teams.json. Il dettaglio (eventi, statistiche, tiri, formazioni)
// si scarica solo quando si apre la partita.
import { rememberFeedRow } from './feedRows';
import { momentumMinutes } from '../lib/momentum';
import { RAW, loadDetail } from './load';
import { ensureTeam, teamById, teamByName, TEAMS, setTeamFm, setTeamCrest } from './teams';
import { findAppTeam } from './teamMatch';
import { LEAGUES, leagueById, CUP_IDS } from './leagues';
import { romeDay, romeTime, slug } from './util';
import { realName, renameEvents } from './realNames';

export const DAY_MS = 86400000;
const OFFSETS = [-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7];

const midday = (iso) => new Date(`${iso}T12:00:00Z`);
export const isoDate = (d) => romeDay(d.getTime());

export const TODAY_ISO = romeDay(Date.now());
export const TODAY = midday(TODAY_ISO);
export const DATES = OFFSETS.map((o) => new Date(TODAY.getTime() + o * DAY_MS));
export const TODAY_INDEX = OFFSETS.indexOf(0);

export const MATCHES = [];
export const MATCH_BY_ID = {};
export const TEAM_FORM = {};

const LIVE_WINDOW = 135 * 60000;

const finalize = (m) => {
  const home = teamById(m.homeId);
  m.kickoff = romeTime(m.ts);
  if (m.status !== 'finished' && m.status !== 'live') {
    // stato in base all'orologio: la partita in corso è "live" finché non arriva il risultato
    const now = Date.now();
    // orario non ancora noto (calendario squadra): oggi e nei giorni futuri resta "da giocare" finché la fonte non dice live/finita,
    // cosi' la partita di oggi non sparisce a meta' pomeriggio a favore della successiva (si chiude da sola solo dal giorno dopo)
    if (m.timeKnown === false && m.date >= romeDay(now)) return finalizeRest(m, home);
    if (m.ts <= now && now - m.ts < LIVE_WINDOW) m.status = 'live';
    else if (m.ts <= now) m.status = 'finished';
  }
  return finalizeRest(m, home);
};
function finalizeRest(m, home) {
  if (!m.stadium && home && RAW.stadi && RAW.stadi[home.name]) m.stadium = RAW.stadi[home.name].s;
  return m;
}

const baseMatch = (o) => ({
  id: null,
  leagueId: null,
  homeId: null,
  awayId: null,
  date: null,
  offset: 0,
  kickoff: '',
  ts: 0,
  status: 'scheduled',
  minute: null,
  score: null,
  stadium: null,
  weather: null,
  refereeId: null,
  stats: null,
  statGroups: null,
  events: [],
  momentum: [],
  shots: [],
  lineup: null,
  detail: false,
  ...o,
});

export function buildMatches() {
  DAY_IDX = null;
  // ricostruzione (ritorno dal background con dati a meta', 21/11/2026): le partite gia' aperte non perdono cio' che e' arrivato dopo
  // (formazioni, statistiche, live, eventi); le partite aggiunte al volo (archivio, campionati aggiunti) restano registrate
  const OLD = { ...MATCH_BY_ID };
  const OLD_LIST = new Set(MATCHES);
  MATCHES.length = 0;
  Object.keys(MATCH_BY_ID).forEach((k) => delete MATCH_BY_ID[k]);
  const seen = new Set();
  const key = (d, h, a) => `${d}|${h}|${a}`;

  // 1) partite finite (indice)
  ((RAW.indice && RAW.indice.m) || []).forEach((r) => {
    const [id, lg, d, h, a, sh, sa, ref, stad, round] = r;
    const home = ensureTeam(h, lg);
    const away = ensureTeam(a, lg);
    const m = baseMatch({
      id,
      leagueId: lg,
      homeId: home.id,
      awayId: away.id,
      date: d,
      ts: midday(d).getTime(),
      timeKnown: false,
      status: 'finished',
      minute: 90,
      score: [sh, sa],
      stadium: stad || null,
      refereeId: ref ? slug(ref) : null,
      refereeName: ref || null,
      round: round || null,
    });
    MATCHES.push(m);
    MATCH_BY_ID[id] = m;
    seen.add(key(d, h, a));
  });

  // 2) partite di oggi e dei prossimi giorni
  ((RAW.partite && RAW.partite.matches) || []).forEach((p) => {
    if (MATCH_BY_ID[p.id]) return;
    const home = ensureTeam(p.h, p.lg, p.hl);
    const away = ensureTeam(p.a, p.lg, p.al);
    const ts = new Date(p.t).getTime();
    const d = romeDay(ts);
    const m = baseMatch({ id: p.id, leagueId: p.lg, homeId: home.id, awayId: away.id, date: d, ts, timeKnown: true, status: 'scheduled' });
    const lin = RAW.partite.lin && RAW.partite.lin[p.id];
    if (lin) m.lineupRaw = lin;
    MATCHES.push(m);
    MATCH_BY_ID[p.id] = m;
    seen.add(key(d, p.h, p.a));
    seen.add(key(p.d, p.h, p.a));
  });

  // 3) calendario delle squadre (risultati non ancora nell'indice e partite future)
  const RES = (RAW.teams && RAW.teams.res) || {};
  Object.entries(RES).forEach(([lg, teams]) => {
    Object.entries(teams).forEach(([name, rows]) => {
      rows.forEach((r) => {
        const [d, opp, isHome, gf, ga] = r;
        if (!isHome) return;
        if (seen.has(key(d, name, opp))) return;
        const home = ensureTeam(name, lg);
        const away = ensureTeam(opp, lg);
        const played = gf !== null && gf !== undefined;
        const m = baseMatch({
          id: `f-${d}-${home.id}-${away.id}`,
          leagueId: lg,
          homeId: home.id,
          awayId: away.id,
          date: d,
          ts: midday(d).getTime() + 3600000,
          timeKnown: false,
          status: played ? 'finished' : 'scheduled',
          minute: played ? 90 : null,
          score: played ? [gf, ga] : null,
          placeholder: true,
        });
        MATCHES.push(m);
        MATCH_BY_ID[m.id] = m;
        seen.add(key(d, name, opp));
      });
    });
  });

  // 4) campionati extra (solo Home): nomi allineati alle squadre gia' note, stemma FotMob
  const X = RAW.extra;
  {
    const nn = (n) => String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    const lgOf = {};
    LEAGUES.filter((l) => l.extra).forEach((l) => { lgOf[l.fm] = l.id; });
    const byNorm = {};
    TEAMS.forEach((t) => { byNorm[nn(t.name)] = t; });
    const byFm = {}; // id FotMob -> squadra: la stessa squadra e' sempre la stessa scheda, in qualunque competizione compaia
    // prima di tutto l'id FotMob anche per le squadre gia' note (dallo stemma teamlogo/<id>.png): mai un abbinamento per nome sbagliato
    TEAMS.forEach((t) => { const fid = t.fmId || (/teamlogo\/(\d+)\.png/.exec(String(t.crest || '')) || [])[1]; if (fid && !byFm[fid]) byFm[fid] = t; });
    const team = (name, fmId, lg, fm, sk, uidFm = false) => {
      if (fmId && byFm[fmId]) return byFm[fmId];
      const cb = leagueById(lg) && leagueById(lg).country;
      const intl = !cb || cb === 'Europa' || /mondo|internaz|sud america|nord/i.test(cb);
      const sameCountry = intl ? null : (t) => { const L = t.leagueId && leagueById(t.leagueId); return !!L && L.country === cb; };
      const crest = `https://images.fotmob.com/image_resources/logo/teamlogo/${fmId}.png`;
      let hit = byNorm[nn(name)];
      // stesso nome ma squadra di un altro paese (es. "Arsenal" in Coupe de France): non e' l'Arsenal inglese
      if (hit) {
        const ca = hit.leagueId && leagueById(hit.leagueId) && leagueById(hit.leagueId).country;
        if (ca && cb && ca !== cb && ca !== 'Europa' && cb !== 'Europa') hit = null;
      }
      // nomi diversi tra le fonti ("Eintracht Frankfurt" = "Frankfurt"): stessa squadra, stessa scheda
      if (!hit) hit = findAppTeam(name, TEAMS, sameCountry);
      // squadre delle competizioni dell'archivio: id fm-<id FotMob> (la scheda si ricostruisce anche aprendo il link da zero)
      const t = hit || ensureTeam(name, lg, crest, fmId, uidFm && fmId ? `fm-${fmId}` : byNorm[nn(name)] ? `${slug(name)}-${fmId}` : undefined);
      if (t && !t.crest) setTeamCrest(t, crest);
      // una squadra che compare prima in una coppa prende come campionato quello nazionale
      if (t && !hit && CUP_IDS.has(t.leagueId) && !CUP_IDS.has(lg)) t.leagueId = lg;
      if (t && CUP_IDS.has(t.leagueId) && !CUP_IDS.has(lg) && hit) t.leagueId = lg;
      if (t && fmId) { byFm[fmId] = t; if (!t.fmId) setTeamFm(t, fmId); }
      return t;
    };
    extraTeam = team;
    if (X && X.m) X.m.forEach(([mid, fm, utc, hn, an, hid, aid, gh, ga, st]) => {
      const lg = lgOf[fm];
      if (!lg || !hn || !an) return;
      const ts = new Date(utc).getTime();
      const d = romeDay(ts);
      const sk = (X.sk && X.sk[String(fm)]) || '';
      const home = team(hn, hid, lg, fm, sk);
      const away = team(an, aid, lg, fm, sk);
      const id = `x-${fm}-${mid}`;
      const fin = st === 'f' && gh !== null && ga !== null;
      const m = baseMatch({
        id, leagueId: lg, homeId: home.id, awayId: away.id, date: d, ts, timeKnown: true,
        status: fin ? 'finished' : st === 'l' ? 'live' : 'scheduled', minute: fin ? 90 : null,
        score: gh !== null && ga !== null ? [gh, ga] : null, liveScore: st === 'l' && gh !== null ? [gh, ga] : null,
        extra: true, fmId: mid, archive: sk ? { fm, sk, mid, hid, aid } : null,
      });
      MATCHES.push(m);
      MATCH_BY_ID[id] = m;
    });
  }

  MATCHES.forEach(finalize);
  Object.keys(OLD).forEach((id) => {
    const o = OLD[id], n = MATCH_BY_ID[id];
    if (!n) { MATCH_BY_ID[id] = o; if (OLD_LIST.has(o)) MATCHES.push(o); return; }
    if (n === o) return;
    const RK = { scheduled: 0, live: 1, finished: 2 };
    const ahead = (RK[o.status] || 0) > (RK[n.status] || 0); // stato piu' avanti nella vecchia (live arrivato dopo l'avvio); mai indietro
    if (!(o.fm || o.detail || o.lineup || o.archReady || ahead)) return;
    for (const k of Object.keys(o)) if (o[k] !== undefined && (n[k] === undefined || n[k] === null || (ahead && (k === 'status' || k === 'score' || k === 'minute' || /^live|^lineup|^stats|^events/.test(k))))) n[k] = o[k];
  });
  // 19/12/2026 (regola fissa): il calendario delle squadre (`teams.json`, segnaposto `f-`) tiene le date vecchie delle partite spostate (es. Betis-Racing 13/12 invece
  // del 12, Athletic-Betis 20/12 invece del 21): il controllo per data identica non le riconosceva e comparivano due partite. Un segnaposto con la stessa coppia
  // (stessa casa e ospite) di una partita vera entro 3 giorni non e' una partita in piu': si toglie.
  {
    const real = new Map();
    MATCHES.forEach((m) => { if (!m.placeholder) { const k = `${m.homeId}|${m.awayId}`; (real.get(k) || real.set(k, []).get(k)).push(m.ts); } });
    for (let i = MATCHES.length - 1; i >= 0; i -= 1) {
      const m = MATCHES[i];
      if (!m.placeholder) continue;
      const ts = real.get(`${m.homeId}|${m.awayId}`);
      if (ts && ts.some((t) => Math.abs(t - m.ts) <= 3 * DAY_MS)) { delete MATCH_BY_ID[m.id]; MATCHES.splice(i, 1); }
    }
  }
  MATCHES.sort((a, b) => a.ts - b.ts);
  MATCHES.forEach((m) => {
    m.offset = Math.round((midday(m.date).getTime() - TODAY.getTime()) / DAY_MS);
  });

  // forma: ultime partite finite di ogni squadra, dalla più vecchia alla più recente
  Object.keys(TEAM_FORM).forEach((k) => delete TEAM_FORM[k]);
  MATCHES.filter((m) => m.status === 'finished' && m.score).forEach((m) => {
    const [sh, sa] = m.score;
    const push = (id, res) => (TEAM_FORM[id] = TEAM_FORM[id] || []).push(res);
    push(m.homeId, sh > sa ? 'V' : sh === sa ? 'P' : 'S');
    push(m.awayId, sa > sh ? 'V' : sh === sa ? 'P' : 'S');
  });
  DAY_IDX = null;
}

// Competizioni dell'archivio in Home (giorni/<data>.json di risultati.py), solo per i giorni che si aprono.
// Riga: [id, fm, utc, idCasa, idOspite, casa, ospite, punteggio (solo a partita finita), stato n|l|f|c, eliminata].
// lgOf(fm) -> id campionato dell'app (null = la competizione e' gia' coperta da altre fonti); skOf(fm) -> stagione in corso.
let extraTeam = null;
const nnT = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const sameTeam = (t, fid, name) => !!t && ((fid && String(t.fmId || (/teamlogo\/(\d+)\.png/.exec(String(t.crest || '')) || [])[1] || '') === String(fid)) || nnT(t.name) === nnT(name));
function fixTime(ts, hid, aid, hn, an) {
  if (!Number.isFinite(ts)) return false;
  const d = romeDay(ts);
  let hit = false;
  const cand = MATCHES.filter((m) => m.timeKnown === false && m.date === d && m.status !== 'finished');
  // tutte e due le squadre riconosciute; oppure una sola (nomi diversi tra le fonti: "PSG" = "Paris Saint-Germain") se in quel giorno ha una sola partita
  let pick = cand.filter((m) => sameTeam(teamById(m.homeId), hid, hn) && sameTeam(teamById(m.awayId), aid, an));
  if (!pick.length) {
    const one = cand.filter((m) => sameTeam(teamById(m.homeId), hid, hn) || sameTeam(teamById(m.awayId), aid, an));
    if (one.length === 1) pick = one;
  }
  pick.forEach((m) => { m.ts = ts; m.timeKnown = true; m.kickoff = romeTime(ts); hit = true; });
  if (hit) DAY_IDX = null;
  return hit;
}
// Segnaposto del calendario squadre (`teams.json`, fermo al 26/10/2026, id `f-`) per i 7 campionati/coppe che copre.
const PH_FM = { 'serie-a': 55, 'premier-league': 47, 'la-liga': 87, bundesliga: 54, 'ligue-1': 53, 'champions-league': 42, 'europa-league': 73 };
// 19/12/2026 (regola fissa): il calendario delle squadre e' una fotografia vecchia, le partite spostate avevano due date (partita vera + segnaposto), anche in Home.
// Il file del giorno e' la fonte vera: (1) un segnaposto della stessa coppia entro 3 giorni da una riga del file si sposta li' (o si toglie se la partita vera c'e' gia');
// (2) un segnaposto in un giorno e competizione che il file elenca, ma senza quella coppia, e' vecchio: si toglie.
const PH_LG = Object.fromEntries(Object.entries(PH_FM).map(([k, v]) => [v, k]));
function reconcilePlaceholders(rows) {
  const ph = MATCHES.filter((m) => m.placeholder);
  if (!ph.length) return 0;
  let n = 0;
  const drop = (m) => { delete MATCH_BY_ID[m.id]; const i = MATCHES.indexOf(m); if (i >= 0) MATCHES.splice(i, 1); n += 1; };
  const cover = new Set();
  rows.forEach(([mid, fm, utc]) => { const ts = Date.parse(utc); if (Number.isFinite(ts)) cover.add(`${fm}|${romeDay(ts)}`); });
  const pairOf = (m, hid, aid, hn, an) => sameTeam(teamById(m.homeId), hid, hn) && sameTeam(teamById(m.awayId), aid, an);
  const found = new Set();
  rows.forEach(([mid, fm, utc, hid, aid, hn, an, sc, st]) => {
    const ts = Date.parse(utc);
    if (!Number.isFinite(ts) || !hn || !an) return;
    const d = romeDay(ts);
    ph.filter((m) => MATCH_BY_ID[m.id] === m && pairOf(m, hid, aid, hn, an) && Math.abs(m.ts - ts) <= 3.5 * DAY_MS).forEach((m) => {
      if (m.date === d) { found.add(m.id); return; }
      const real = MATCHES.some((x) => !x.placeholder && x !== m && pairOf(x, hid, aid, hn, an) && Math.abs(x.ts - ts) <= 3.5 * DAY_MS);
      if (real || st === 'c') { drop(m); return; }
      m.date = d; m.ts = ts; m.timeKnown = true; m.kickoff = romeTime(ts); m.fmId = String(mid); found.add(m.id); n += 1; // la partita vera e' li'
    });
  });
  ph.forEach((m) => {
    if (found.has(m.id) || MATCH_BY_ID[m.id] !== m) return;
    const fm = PH_FM[m.leagueId];
    if (fm && cover.has(`${fm}|${m.date}`)) drop(m);
  });
  if (n) DAY_IDX = null;
  return n;
}
export function addFeedRows(rows, lgOf, skOf) {
  if (!extraTeam) return 0;
  let n = 0;
  n += reconcilePlaceholders(rows);
  rows.forEach((row) => {
    const [mid, fm, utc, hid, aid, hn, an, sc, st] = row;
    rememberFeedRow(row);
    if (st === 'c' || !hn || !an || !utc) return; // annullate/rinviate: non in Home (come partite_extra.json)
    // ORARIO VERO (26/11/2026): le partite dei top campionati oltre i prossimi giorni arrivano dal calendario delle squadre SENZA orario
    // (segnaposto alle 14:00 in Home e in Migliori Matchup). Il file del giorno ha l'orario vero: si mette sulla partita gia' presente.
    if (fixTime(Date.parse(utc), hid, aid, hn, an)) n += 1;
    let lg = lgOf(fm);
    if (!lg) {
      // top campionato/coppa europea (coperti da altre fonti): se in memoria non c'e' ne' la partita vera ne' il segnaposto (partita spostata, segnaposto tolto),
      // la riga del file del giorno la aggiunge, cosi' non sparisce dalla Home (19/12/2026)
      const lgPh = PH_LG[fm];
      const tsr = Date.parse(utc);
      if (!lgPh || !Number.isFinite(tsr)) return;
      const has = MATCHES.some((x) => Math.abs(x.ts - tsr) <= 3.5 * DAY_MS && sameTeam(teamById(x.homeId), hid, hn) && sameTeam(teamById(x.awayId), aid, an));
      if (has) return;
      lg = lgPh;
    }
    const id = `x-${fm}-${mid}`;
    const g = /(\d+)\s*-\s*(\d+)/.exec(sc || '');
    const old = MATCH_BY_ID[id];
    if (old) {
      if (st === 'f' && g && (old.status !== 'finished' || !old.score)) {
        old.status = 'finished'; old.score = [Number(g[1]), Number(g[2])]; old.minute = 90; old.liveScore = null; n += 1;
      }
      return;
    }
    const ts = new Date(utc).getTime();
    if (!Number.isFinite(ts)) return;
    const sk = skOf(fm) || '';
    const home = extraTeam(hn, hid, lg, fm, sk, true);
    const away = extraTeam(an, aid, lg, fm, sk, true);
    if (!home || !away) return;
    const fin = st === 'f' && !!g;
    const m = baseMatch({
      id, leagueId: lg, homeId: home.id, awayId: away.id, date: romeDay(ts), ts, timeKnown: true,
      status: fin ? 'finished' : st === 'l' ? 'live' : 'scheduled', minute: fin ? 90 : null,
      score: fin ? [Number(g[1]), Number(g[2])] : null, liveScore: null,
      extra: true, feed: true, fmId: String(mid), archive: sk ? { fm, sk, mid: String(mid), hid, aid } : null,
    });
    finalize(m);
    m.offset = Math.round((midday(m.date).getTime() - TODAY.getTime()) / DAY_MS);
    MATCHES.push(m);
    MATCH_BY_ID[id] = m;
    n += 1;
  });
  if (n) { DAY_IDX = null; MATCHES.sort((a, b) => a.ts - b.ts); }
  return n;
}

export const matchById = (id) => MATCH_BY_ID[id] || null;
// indice per giorno: una sola passata su tutte le partite (migliaia) invece di un filtro completo a ogni ridisegno della Home
let DAY_IDX = null;
let DAY_LEN = -1;
const dayIndex = () => {
  if (DAY_IDX && DAY_LEN === MATCHES.length) return DAY_IDX;
  const ix = new Map();
  MATCHES.forEach((m) => { const a = ix.get(m.date); if (a) a.push(m); else ix.set(m.date, [m]); });
  DAY_IDX = ix;
  DAY_LEN = MATCHES.length;
  return ix;
};
export const matchesByDate = (dateStr) => (dayIndex().get(dateStr) || []).slice().sort((a, b) => a.ts - b.ts);
export const matchesForLeague = (leagueId) => MATCHES.filter((m) => m.leagueId === leagueId).sort((a, b) => a.ts - b.ts);
export const liveMatches = () => MATCHES.filter((m) => m.status === 'live');
export const teamForm = (teamId) => (TEAM_FORM[teamId] || []).slice(-5);

export const currentMinute = (m) => {
  if (m.status !== 'live') return 90;
  const elapsed = Math.floor((Date.now() - m.ts) / 60000);
  // intervallo di 15' dopo il 45'
  const min = elapsed <= 45 ? elapsed : elapsed <= 60 ? 45 : elapsed - 15;
  return Math.max(1, Math.min(90, min));
};

export function viewMatch(m) {
  if (m.status !== 'live') return { ...m, minute: m.status === 'finished' ? 90 : null, live: false };
  return { ...m, live: true, minute: m.liveMinute || currentMinute(m), score: m.liveScore || m.score || [0, 0] };
}

/* ───────────── dettaglio partita ───────────── */

const num = (v) => {
  if (v === null || v === undefined) return 0;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

const STAT_MAP = {
  possesso: ['BallPossesion'],
  xg: ['expected_goals'],
  tiri: ['total_shots'],
  tiriInPorta: ['ShotsOnTarget'],
  occasioni: ['big_chance'],
  corner: ['corners'],
  falli: ['fouls'],
  cartellini: ['yellow_cards'],
  passaggi: ['passes', 'accurate_passes'],
  fuorigioco: ['Offsides'],
};

const POS_BY_ROW = (rowIdx, rowsCount) => (rowIdx === 0 ? 'DEF' : rowIdx === rowsCount - 1 ? 'ATT' : 'MID');

const initials = (name) =>
  String(name)
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

// Righe del campo dai giocatori: stessa "profondita'" (x) = una fila. Se le file cosi' ottenute non coincidono col modulo scritto (es. 5-4-1 con i due esterni
// a una profondita' diversa dai tre centrali = finto 3-2-4-1), si seguono i numeri del modulo come fa FotMob: i giocatori di movimento in ordine di profondita'
// riempiono le file del modulo (difesa a 5 tutta su una riga), ogni fila da sinistra a destra.
export function lineupRows(list, label) {
  const depths = [...new Set(list.map((p) => p.x))].sort((a, b) => a - b);
  const gk = list.filter((p) => p.x === depths[0]);
  let rows = depths.slice(1).map((x) => list.filter((p) => p.x === x).sort((a, b) => a.y - b.y)); // sinistra->destra come in campo (FotMob: y cresce verso destra)
  const nums = String(label || '').split('-').map(Number);
  // Coordinate senza profondita' (tutti o piu' giocatori alla stessa x del portiere): il campo restava con il solo portiere e le altre file sparivano (Nice-Lens, 12/12/2026).
  // Con undici giocatori e un modulo valido si segue l'ordine della fonte (portiere per primo, poi le file del modulo, come per le formazioni "simple").
  if (list.length === 11 && gk.length !== 1 && nums.length >= 3 && nums.every((n) => n > 0) && nums.reduce((a, b) => a + b, 0) === 10) {
    const rest = list.slice(1);
    let k = 0;
    return { gk: [list[0]], rows: nums.map((n) => { const r = rest.slice(k, k + n).sort((a, b) => a.y - b.y); k += n; return r; }) };
  }
  const outfield = rows.reduce((a, r) => a + r.length, 0);
  const valid = nums.length >= 3 && nums.every((n) => n > 0) && nums.reduce((a, b) => a + b, 0) === outfield;
  if (valid && (rows.length !== nums.length || rows.some((r, i) => r.length !== nums[i]))) {
    const sorted = rows.flat();
    let i = 0;
    rows = nums.map((n) => { const r = sorted.slice(i, i + n).sort((a, b) => a.y - b.y); i += n; return r; });
  }
  return { gk, rows };
}

// Formazioni "simple" di FotMob (Ligue 3, Serie C brasiliana, Regionalliga...): titolari senza coordinate ma col ruolo in p[8]
// (0 portiere, 1 difesa, 2 centrocampo, 3 attacco). Le file del campo vengono dal ruolo, nell'ordine della fonte; niente modulo inventato.
// Senza coordinate e senza ruolo per tutti = nessun campo (meglio nessuna formazione che una sbagliata).
export function withRoleXY(starters) {
  if (!starters || !starters.length || starters.every((p) => p[2] != null)) return starters || [];
  const role = (p) => (p[8] == null ? null : Number(p[8]));
  if (starters.some((p) => role(p) == null || !(role(p) >= 0 && role(p) <= 3))) return [];
  const by = [0, 1, 2, 3].map((r) => starters.filter((p) => role(p) === r));
  if (by[0].length !== 1) return [];
  const out = [];
  by.forEach((grp, r) => grp.forEach((p, i) => { const q = p.slice(); q[2] = [0.05, 0.3, 0.55, 0.82][r]; q[3] = (i + 1) / (grp.length + 1); out.push(q); }));
  return out;
}

export function buildLineup(side, raw, detail, team, playerLookup) {
  if (!raw) return null;
  const starters = raw.st || raw.s || [];
  const bench = raw.su || raw.b || [];
  const isOld = !!raw.st; // dettaglio partita: [nome, n°, ?, x, y, flag]; formazione prevista: [nome, n°, x, y, flag, id]
  const norm = (e) => (isOld ? { name: e[0], number: e[1], x: e[3], y: e[4], pid: null } : { name: e[0], number: e[1], x: e[2], y: e[3], pid: e[5] || null });

  // titolari senza coordinate (fonte incompleta): nessun campo, mai un campo con il solo portiere
  const list = starters.length === 11 && starters.map(norm).every((p) => p.x != null && p.y != null) ? starters.map(norm) : [];
  const { gk, rows } = lineupRows(list, raw.f);
  const ordered = [...gk, ...rows.flat()];

  const ratingOf = {};
  const goalsOf = {};
  const assistsOf = {};
  if (detail && detail.pl) {
    detail.pl.forEach((r) => {
      if (r[1] === side) {
        ratingOf[r[0]] = r[2];
        goalsOf[r[0]] = r[4] || 0;
        assistsOf[r[0]] = r[5] || 0;
      }
    });
  }
  const evs = (detail && detail.ev) || [];
  const cardOf = {};
  const subOut = {};
  const subIn = {};
  evs.forEach((e) => {
    if (e[4] !== side) return;
    if (e[0] === 'yellowcard') cardOf[e[5]] = cardOf[e[5]] || 'yellow';
    if (e[0] === 'redcard') cardOf[e[5]] = 'red';
    if (e[0] === 'substitution') {
      subOut[e[5]] = e[1];
      if (e[10]) subIn[e[10]] = e[1];
    }
  });

  // Nome della formazione ("Simone Pontisso") e nome dell'evento ("S. Pontisso", senza accenti) possono differire: abbinamento per iniziale + cognome (02/12/2026)
  const nk = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const byName = (map, name) => {
    if (map[name] != null) return map[name];
    const full = ' ' + nk(name);
    const fi = full.trim()[0];
    for (const k of Object.keys(map)) {
      const kk = nk(k), m = kk.match(/^([a-z])( |$)(.*)$/);
      const rest = m && kk.length > 1 && /^[a-z] /.test(kk) ? m[3] : kk;
      if (rest && full.endsWith(' ' + rest) && (rest === kk || kk[0] === fi)) return map[k];
    }
    return null;
  };

  const toEntry = (p, position) => {
    const found = p.pid ? playerLookup.byId(p.pid) : playerLookup.byName(p.name, team);
    const rating = ratingOf[p.name];
    return {
      playerId: (found && found.id) || p.pid || slug(`${team.id}-${p.name}`),
      linkable: !!found,
      // nome vero al posto del soprannome (nomi.json); rawName = nome della fonte, per gli abbinamenti
      name: found && found.nick === p.name ? found.name : realName((found && found.fmId) || p.pid, p.name),
      rawName: p.name,
      initials: initials(found && found.nick === p.name ? found.name : realName((found && found.fmId) || p.pid, p.name)),
      number: p.number,
      photo: (found && found.photo) || null,
      position,
      rating: rating === null || rating === undefined ? null : rating,
      captain: false,
      card: cardOf[p.name] || byName(cardOf, p.name) || null,
      goals: goalsOf[p.name] || 0,
      assists: assistsOf[p.name] || 0,
      subOut: byName(subOut, p.name) || null,
      subIn: byName(subIn, p.name) || null,
    };
  };

  const xi = [
    ...gk.map((p) => toEntry(p, 'GK')),
    ...rows.flatMap((row, i) => row.map((p) => toEntry(p, POS_BY_ROW(i, rows.length)))),
  ];
  const benchEntries = bench.map((e) => {
    const p = isOld ? { name: e[0], number: e[1], pid: null } : { name: e[0], number: e[1], pid: e[5] || null };
    return toEntry({ ...p, x: 0, y: 0 }, 'SUB');
  });

  return {
    formation: { label: raw.f || '', rows: rows.map((r) => r.length), groups: rows.map((_, i) => POS_BY_ROW(i, rows.length)) },
    xi: ordered.length ? xi : [],
    bench: benchEntries,
    coach: raw.co || null,
    confirmed: raw.c !== false,
  };
}

const bucketMomentum = (mo) => momentumMinutes(mo);

const OUTCOME = { Goal: 'Gol', AttemptSaved: 'Parato', Miss: 'Fuori', Post: 'Palo' };
const BODY = { RightFoot: 'Destro', LeftFoot: 'Sinistro', Header: 'Testa', OtherBodyParts: 'Altro' };

export function applyDetail(m, detail, playerLookup) {
  if (!detail) return m;
  const home = teamById(m.homeId);
  const away = teamById(m.awayId);

  // risultato e luogo
  if (detail.sh !== null && detail.sh !== undefined) m.score = [detail.sh, detail.sa];
  if (detail.stad) m.stadium = detail.stad;
  if (detail.ref) {
    m.refereeName = detail.ref;
    m.refereeId = slug(detail.ref);
  }
  m.round = detail.round || m.round || null;

  // eventi (con punteggio progressivo; i gol duplicati dal feed vengono scartati)
  const events = [];
  let gh = 0;
  let ga = 0;
  let last = null;
  (detail.ev || []).forEach((e) => {
    const [type, minute, , , side, name, ph, pa, , , inName] = e;
    const team = side === 'h' ? 'home' : 'away';
    if (type === 'goal') {
      const sig = `${side}|${name}|${ph}|${pa}`;
      if (last === sig) return;
      last = sig;
      if (team === 'home') gh += 1;
      else ga += 1;
      events.push({ minute, type: 'goal', team, name, score: [gh, ga] });
    } else if (type === 'yellowcard') events.push({ minute, type: 'yellow', team, name });
    else if (type === 'redcard') events.push({ minute, type: 'red', team, name });
    else if (type === 'substitution') events.push({ minute, type: 'sub', team, name, inName });
  });
  m.events = events;

  // statistiche
  const flat = {};
  const groups = [];
  const st = detail.st && detail.st.all;
  if (st) {
    st.forEach((g) => {
      const rows = [];
      g.i.forEach((it) => {
        flat[it[3]] = [it[1], it[2]];
        rows.push({ key: it[3], label: it[0], home: num(it[1]), away: num(it[2]), homeText: it[1], awayText: it[2] });
      });
      groups.push({ title: g.t || null, rows });
    });
  }
  const stats = {};
  Object.entries(STAT_MAP).forEach(([k, keys]) => {
    const src = keys.find((x) => flat[x]);
    if (!src) return;
    stats[k] = [num(flat[src][0]), num(flat[src][1])];
  });
  if (flat.red_cards && stats.cartellini) stats.cartellini = [stats.cartellini[0] + num(flat.red_cards[0]), stats.cartellini[1] + num(flat.red_cards[1])];
  m.stats = stats;
  m.statGroups = groups;

  m.momentum = bucketMomentum(detail.mo);

  // autogol (gol nell'area di chi lo fa): e' un gol della squadra avversaria, mostrato specchiato
  m.shots = (detail.tr || []).map((r) => {
    const og = r[11] === 'Goal' && r[3] < 30;
    const t = og ? [r[0], r[1] === 'h' ? 'a' : 'h', r[2], 105 - r[3], 68 - r[4], 0, ...r.slice(6)] : r;
    return {
      og,
      side: t[1] === 'h' ? 'home' : 'away',
      outcome: OUTCOME[t[11]] || 'Fuori',
      onTarget: t[11] === 'Post',
      playerName: t[2],
      minute: t[0],
      body: BODY[t[10]] || 'Altro',
      situation: t[12],
      xg: t[5] || 0,
      x: Math.max(0, Math.min(1, t[3] / 105)),
      y: Math.max(0, Math.min(0.6, (t[4] / 68) * 0.6)),
    };
  });

  if (detail.lu) {
    m.lineup = {
      home: buildLineup('h', detail.lu.h, detail, home, playerLookup),
      away: buildLineup('a', detail.lu.a, detail, away, playerLookup),
    };
    renameEvents(m);
  }
  m.detail = true;
  return m;
}

export function applyPlannedLineup(m, playerLookup) {
  if (!m.lineupRaw || m.lineup) return;
  const home = teamById(m.homeId);
  const away = teamById(m.awayId);
  const h = buildLineup('h', m.lineupRaw.h, null, home, playerLookup);
  const a = buildLineup('a', m.lineupRaw.a, null, away, playerLookup);
  if ((h && h.xi.length) || (a && a.xi.length)) m.lineup = { home: h, away: a };
}

export async function ensureDetail(id, playerLookup) {
  const m = MATCH_BY_ID[id];
  if (!m) return null;
  if (m.status === 'scheduled' || m.status === 'live') {
    applyPlannedLineup(m, playerLookup);
    return m;
  }
  if (m.detail || m.placeholder || m.archive) return m;
  const d = await loadDetail(id);
  if (d) applyDetail(m, d, playerLookup);
  return m;
}
