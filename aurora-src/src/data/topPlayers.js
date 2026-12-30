// Migliori giocatori del giorno: stessa formula dell'app originale (Poisson sulla media tiri attesa).
import { isQualified } from './qualify';
import { FALLI_KEYS, ROLE_KEYS, autoDuel, falliKeysFor, indexRoles, loadFalli } from './calcRoles';
import { RAW } from './load';
import { PLAYERS } from './players';
import { teamById, teamByName } from './teams';
import { TOP5 } from './leagues';
import { blendTeam, cupPref, domesticKey, pickLeagueKey, CUPS, DOMESTIC_KEYS, NATIONS_KEYS, NAT_CUP_KEYS } from './calcData';
import { romeDay } from './util';
import { calcReliability, fillFrom, hitFromValues, hitRows, initialForm, resultFromFouls } from './calcPlayer';
import { fmTeamIn, foulKeysFor, foulSeasonOf, loadFouls, playerFoulsOf, teamFoulStats } from './calcFouls';
import { resolvePid } from './playerPid';
import { comma } from '@/lib/format';
import { parseDash } from '@/lib/calc';
import { isOutOn } from './injuries';
import { lruGet, lruSet } from '@/lib/lru';

export const THRESHOLDS = [
  { key: '0.5', label: 'Over 0,5' },
  { key: '1.5', label: 'Over 1,5' },
  { key: '2.5', label: 'Over 2,5' },
];

// Statistiche della classifica (tendina in alto): tiri e tiri in porta col calcolo dei tiri, falli col calcolo dei falli del Calcolatore
export const TOP_STATS = [
  { key: 'tiri', label: 'Tiri', short: 'Tiri', icon: 'shots' },
  { key: 'porta', label: 'Tiri in porta', short: 'In porta', icon: 'sot' },
  { key: 'fc', label: 'Falli commessi', short: 'Commessi', icon: 'fc' },
  { key: 'fs', label: 'Falli subiti', short: 'Subiti', icon: 'fs' },
];
export const isFoulStat = (s) => s === 'fc' || s === 'fs';
// stato della pagina: resta tornando da un giocatore o dal calcolatore aperti da una riga
export const TOP_KEEP = { day: null, thr: '0.5', stat: 'tiri', stamp: '', child: 0 };

const MIN_VOTE = 7.75;
const MAX_PER_DAY = 80;
// Nations League C e D (fm-9808, fm-9809) restano fuori da Migliori Giocatori (solo A e B)
const NAT_HIDDEN = ['fm-9808', 'fm-9809', 'fm-114']; // Nations League C e D e amichevoli: mai in Migliori Giocatori (l'Affidabilita' delle amichevoli resta solo dentro la partita)
const DOMESTIC = [...DOMESTIC_KEYS, ...CUPS, ...NAT_CUP_KEYS].filter((k) => !NAT_HIDDEN.includes(k)); // top 5 + campionati aggiunti con Affidabilita' + Champions ed Europa League
// Falli commessi/subiti: solo top 5 campionati, coppe europee, coppe nazionali e competizioni delle nazionali (= le competizioni coi dati dei falli, `FALLI_KEYS`);
// niente campionati minori (Eredivisie, Pro League, Super Lig...). Le coppe e le nazionali entrano quando le loro partite sono nelle prossime partite (`fix` di giocatori.json).
const FOUL_COMPS = FALLI_KEYS.filter((k) => !NAT_HIDDEN.includes(k));

const pois = (k, l) => {
  let s = 0;
  let t = Math.exp(-l);
  for (let i = 0; i <= k; i++) {
    s += t;
    t = (t * l) / (i + 1);
  }
  return s;
};

const pickKey = pickLeagueKey;

// stesse partite dell'Hit Rate del Calcolatore (almeno 48', stagione in corso poi passata)
const lastRows = (p, col = 0) => hitRows(p, col);

// media di tiri attesa del giocatore in quella partita; idx 0 = tiri totali, 1 = tiri in porta
const MIN_SEASON_MIN = 180;
// campione minimo per dare un voto (28/12/2026, Pedro Goncalves: 1 partita da 76' = voto 10,0): almeno 3 partite, 180 minuti in stagione e 3 partite valide per l'Hit Rate
const enoughSample = (p, idx) => {
  const g = p.l[0] + p.c[0];
  const mi = p.l[3] + p.c[3];
  return isQualified(mi, g) && lastRows(p, idx).slice(0, 5).length >= 3;
};
function lambdaOf(p, f, idx) {
  const g = p.l[0] + p.c[0];
  const mi = p.l[3] + p.c[3];
  // stesso limite delle classifiche giocatori (docs/regole/giocatori-dati.md): almeno 180 minuti in stagione
  if (g < 3 || mi < MIN_SEASON_MIN) return null;
  const lr = lastRows(p, idx).slice(0, 5);
  if (lr.length < 3) return null;
  let sh = 0;
  let mn = 0;
  lr.forEach((x) => {
    sh += x[idx];
    mn += x[2];
  });
  if (mn / lr.length < 35 || mn <= 0) return null;
  const season = ((p.l[1 + idx] + p.c[1 + idx]) / mi) * 90;
  const l5 = (sh / mn) * 90;
  const rate = (season + l5) / 2;
  const comp = f[3];
  const cup = CUPS.includes(comp);
  const fo = idx ? 'sotFor' : 'totalFor';
  const ag = idx ? 'sotAgainst' : 'totalAgainst';
  const pref = cupPref({ comp, cup });
  const ownKey = pickKey(p.teamName, pref);
  const oppKey = pickKey(f[1], pref);
  const own = ownKey && blendTeam(ownKey, p.teamName, fo);
  const opp = oppKey && blendTeam(oppKey, f[1], ag);
  if (!own || !opp) return null;
  let ro = opp.v > 0 && opp.avg > 0 ? opp.v / opp.avg : 1;
  if (opp.str > 0 && opp.str < 1) ro = 1 + (ro - 1) * opp.str;
  let rc = own.v > 0 && own.avg > 0 ? own.v / own.avg : 1;
  if (own.str > 0 && own.str < 1) rc = 1 + (rc - 1) * own.str;
  const lam = rate * Math.pow(ro, 0.85) * Math.pow(rc, 0.35) * (f[2] === 1 ? 1.06 : 0.94);
  return lam > 0 ? { lam, sea: season, l5, mn: mn / lr.length } : null;
}

let INDEX = null;
export function fixturesByDay() {
  if (INDEX) return INDEX;
  const today = romeDay(Date.now());
  const lim = romeDay(Date.now() + 7 * 864e5);
  const set = {};
  const byDay = {};
  const fix = (RAW.giocatori && RAW.giocatori.fix) || {};
  Object.entries(fix).forEach(([team, list]) => {
    list.forEach((f) => {
      const d = romeDay(new Date(f[0]).getTime());
      if (d < today || d > lim) return;
      set[d] = 1;
      (byDay[d] = byDay[d] || {})[team] = f;
    });
  });
  INDEX = { keys: Object.keys(set).sort(), byDay };
  return INDEX;
}

export const bestDays = () => fixturesByDay().keys;

// giocatori per squadra: ogni giorno si guardano solo quelli delle squadre che giocano, non tutti i ~6000
let BY_TEAM = null;
let BY_TEAM_N = -1;
const playersOf = (team) => {
  if (BY_TEAM_N !== PLAYERS.length) {
    BY_TEAM = new Map();
    BY_TEAM_N = PLAYERS.length;
    PLAYERS.forEach((p) => { const l = BY_TEAM.get(p.teamName); if (l) l.push(p); else BY_TEAM.set(p.teamName, [p]); });
  }
  return BY_TEAM.get(team) || [];
};
let ORDER = null;
let ORDER_N = -1;
const playerOrder = () => { if (ORDER_N !== PLAYERS.length) { ORDER = new Map(PLAYERS.map((p, i) => [p, i])); ORDER_N = PLAYERS.length; } return ORDER; };
const CACHE = new Map();
const fxOf = (f) => ({ ts: new Date(f[0]).getTime(), opp: f[1], home: f[2] === 1, comp: f[3], cup: CUPS.includes(f[3]) });
const rowOf = (p, f, voto, lam, t) => {
  const opp = teamByName(f[1]);
  const own = teamById(p.teamId);
  return {
    player: p,
    voto,
    mediaAttesa: lam,
    minutiMedi: t ? t.mn : null,
    ultime5: t ? t.l5 : null,
    stagione90: t ? t.sea : null,
    match: { ts: new Date(f[0]).getTime(), homeId: f[2] === 1 ? own?.id : opp?.id, awayId: f[2] === 1 ? opp?.id : own?.id, oppName: f[1], home: f[2] === 1, comp: f[3] },
  };
};
const topSide = (p, f) => { const a = teamById(p.teamId), b = teamByName(f[1]); return !!((a && TOP5.includes(a.leagueId)) || (b && TOP5.includes(b.leagueId))); };
// giocatori del giorno che possono entrare in classifica (stesse regole di sempre: presenze, minuti, dati delle squadre)
const candidates = (day, fouls = false) => {
  const bd = fixturesByDay().byDay[day] || {};
  const out = [];
  Object.keys(bd).forEach((teamName) => playersOf(teamName).forEach((p) => {
    const f = bd[p.teamName];
    if (!(fouls ? FOUL_COMPS : DOMESTIC).includes(f[3])) return;
    // coppe nazionali (Coppa Italia, DFB-Pokal, EFL Cup, Coppa di Francia...): solo se una delle due squadre e' di un top campionato (3/12/2026, regola dell'utente)
    if (NAT_CUP_KEYS.includes(f[3]) && !topSide(p, f)) return;
    if (isOutOn(p.id, day)) return; // infortunato fino al rientro
    out.push([p, f]);
  }));
  return out;
};
const finish = (out) => {
  // a parita' di voto e media vale l'ordine dell'elenco giocatori (come quando si scorrevano tutti)
  const pos = playerOrder();
  out.sort((a, b) => b.voto - a.voto || (b.mediaAttesa || 0) - (a.mediaAttesa || 0) || pos.get(a.player) - pos.get(b.player));
  return out.slice(0, MAX_PER_DAY);
};

// Tiri (totali) e tiri in porta: sincrono, stesso voto del Calcolatore
export function bestPlayers(day, threshold, stat = 'tiri') {
  if (isFoulStat(stat)) return lruGet(CACHE, `${day}|${parseFloat(threshold)}|${stat}`) || null;
  const line = parseFloat(threshold);
  const ck = `${day}|${line}|${stat}`;
  const hit = lruGet(CACHE, ck);
  if (hit) return hit;
  const porta = stat === 'porta';
  const out = [];
  candidates(day).forEach(([p, f]) => {
    const t = lambdaOf(p, f, porta ? 1 : 0);
    if (!t) return;
    const rr = calcReliability(p, fxOf(f), line, 'over', porta ? 'inPorta' : 'totali');
    const voto = rr ? Math.max(0, Math.min(10, rr.voto)) : 0;
    if (voto < MIN_VOTE) return;
    out.push(rowOf(p, f, voto, t.lam, t));
  });
  const top = finish(out);
  lruSet(CACHE, ck, top, 40);
  return top;
}

// Falli commessi / subiti: stesso calcolo del Calcolatore (PlayerTab) con il duello avversario automatico (data/calcRoles.js).
// I dati arrivano dalle partite della stagione (calcFouls), quindi la classifica si prepara a parte e si ricorda (LRU).
const PENDING = new Map();
const pause = () => new Promise((r) => setTimeout(r, 0));
// un calcolo alla volta (i giorni vicini non si sommano al giorno aperto: 7 calcoli insieme riempivano la memoria dell'iPhone), quello del giorno aperto passa avanti
const QUEUE = [];
let BUSY = false;
const pump = () => {
  if (BUSY || !QUEUE.length) return;
  BUSY = true;
  const it = QUEUE.shift();
  it.fn().then(it.ok, it.ko).then(() => { BUSY = false; pump(); });
};
export function loadBestFouls(day, threshold, stat, urgent = false) {
  const line = parseFloat(threshold);
  const ck = `${day}|${line}|${stat}`;
  const hit = lruGet(CACHE, ck);
  if (hit) return Promise.resolve(hit);
  const run = lruGet(PENDING, ck);
  if (run) {
    const q = QUEUE.findIndex((x) => x.ck === ck);
    if (urgent && q > 0) QUEUE.unshift(...QUEUE.splice(q, 1)); // gia' in coda: ora serve subito
    return run;
  }
  const compute = async () => {
    const lineStr = String(line).replace('.', ',');
    const oppStat = stat === 'fc' ? 'fs' : 'fc';
    // stessi filtri dei tiri: almeno 3 presenze e minuti medi sufficienti
    const list = candidates(day, true).filter(([p, f]) => lambdaOf(p, f, 0)).map(([p, f]) => {
      const base = fillFrom({ ...initialForm(), line: lineStr, lineType: 'over' }, p, 'totali', fxOf(f));
      const team = teamById(base.team.id);
      const opp = teamById(base.opp.id);
      return { p, f, base, team, opp, keys: foulKeysFor(p, [team && team.name, opp && opp.name], [base.team.leagueId, base.opp.leagueId]) };
    });
    const all = [...new Set(list.flatMap((x) => x.keys))];
    const loaded = await Promise.all(all.map(loadFouls));
    const DATA = {};
    all.forEach((k, i) => { if (loaded[i]) DATA[k] = loaded[i]; });
    const out = [];
    // ruoli e duello: club e nazionali a gruppi separati, ognuno con i soli archivi che gli servono (come `loadPlayerFouls`). Tutti i ~30 archivi insieme
    // (file enormi, cache 16) riempivano la memoria: su iPhone il calcolo falliva e Falli commessi/subiti restavano vuoti.
    for (const nation of [false, true]) {
      const part = list.filter(({ f }) => NATIONS_KEYS.includes(f[3]) === nation);
      if (!part.length) continue;
      const roleKeys = falliKeysFor(nation);
      const loadedFl = await Promise.all(roleKeys.map(loadFalli));
      const FLD = {};
      roleKeys.forEach((k, i) => { if (loadedFl[i]) FLD[k] = loadedFl[i]; });
    for (let i = 0; i < part.length; i += 1) {
      if (i % 25 === 24) await pause(); // la pagina resta reattiva mentre si calcola
      const { p, f, base, team, opp, keys } = part[i];
      const fd = {};
      keys.forEach((k) => { if (DATA[k]) fd[k] = DATA[k]; });
      const fmPid = await resolvePid(p).catch(() => null);
      if (!fmPid) continue;
      const pf = playerFoulsOf(fd, fmPid, p, stat, hitRows);
      if (!pf || !pf.last5.length) continue;
      const ownStats = teamFoulStats(fd, fmTeamIn(fd, team), base.team.leagueId, team && team.name, stat);
      const oppStats = teamFoulStats(fd, fmTeamIn(fd, opp), base.opp.leagueId, opp && opp.name, oppStat);
      if (!ownStats || !oppStats) continue;
      const season = foulSeasonOf(pf);
      const natVals = p.nat && p.club ? pf.natVals : [];
      const last5 = pf.last5.join('-');
      const fo = {
        last5, min5: pf.min5.join('-'), season, duel: [], natVals,
        team: comma(ownStats.v, 2), opp: comma(oppStats.v, 2),
        hitRate: hitFromValues(parseDash(last5), line, 'over'),
      };
      // duello automatico: i 2 avversari con la media piu' alta nei ruoli con la % piu' alta
      const du = autoDuel(fd, FLD, falliKeysFor(NATIONS_KEYS.includes(f[3])), fmPid, stat, opp && domesticKey(opp.name), fmTeamIn(fd, opp));
      const r = resultFromFouls({ ...base, stat, f: fo }, du ? du.avg : null, du ? du.leagueAvg : null, ownStats.avg, oppStats.avg);
      if (r.score === null || r.score === undefined) continue;
      const voto = Math.max(0, Math.min(10, r.score));
      if (voto < MIN_VOTE) continue;
      out.push(rowOf(p, f, voto, r.lambda, null));
    }
    }
    const top = finish(out);
    lruSet(CACHE, ck, top, 40);
    PENDING.delete(ck);
    return top;
  };
  const job = new Promise((ok) => {
    const it = { ck, fn: compute, ok, ko: () => { PENDING.delete(ck); ok([]); } };
    if (urgent) QUEUE.unshift(it); else QUEUE.push(it);
    pump();
  });
  lruSet(PENDING, ck, job, 40);
  return job;
}

export { domesticKey };

// Affidabilità di un giocatore in una partita (tiri totali, soglia over): stesso calcolo del Calcolatore.
export function playerReliability(p, dateIso, line = 0.5, keepInjured = false, family = 'totali') {
  if (!p) return null;
  if (!keepInjured && isOutOn(p.id, dateIso)) return null;
  if (!enoughSample(p, family === 'inPorta' ? 1 : 0)) return null; // pochi dati: nessun voto, mai un 10 da una sola partita
  const list = ((RAW.giocatori && RAW.giocatori.fix) || {})[p.teamName] || [];
  const f = list.find((x) => romeDay(new Date(x[0]).getTime()) === dateIso);
  if (!f) return null;
  const opp = teamByName(f[1]);
  const r = calcReliability(p, { ts: new Date(f[0]).getTime(), opp: f[1], home: f[2] === 1, comp: f[3], cup: CUPS.includes(f[3]) }, line, 'over', family);
  if (!r) return null;
  const t = lambdaOf(p, f, family === 'inPorta' ? 1 : 0);
  return { voto: Math.max(0, Math.min(10, r.voto)), lam: r.lam, minuti: t ? t.mn : null, opp };
}

// Scheda giocatore (Statistiche): voti Over di un giocatore per la sua prossima partita, per falli commessi / subiti.
// Stesso calcolo di `loadBestFouls` e del Calcolatore (con duello automatico); ricordato in LRU. Restituisce un voto (0-10) per linea, null se mancano i dati.
const PFOULS = new Map();
const FD_MEMO = new Map();
// fase di caricamento (file dei falli e dei ruoli, partita, squadre): uguale per le due statistiche e per tutti i giocatori della partita.
// Si puo' fare in anticipo (`warmFouls`) a pagina ferma: poi scegliendo Falli commessi/subiti restano solo i calcoli, che sono veloci.
const PREP = new Map();
function foulPrep(p, dateIso) {
  const pk = `${p && p.id}|${dateIso}`;
  const hit = lruGet(PREP, pk);
  if (hit) return hit;
  const job = (async () => {
    const list = ((RAW.giocatori && RAW.giocatori.fix) || {})[p.teamName] || [];
    const f = list.find((x) => romeDay(new Date(x[0]).getTime()) === dateIso);
    if (!f) return null;
    const base = fillFrom({ ...initialForm(), line: '0,5', lineType: 'over' }, p, 'totali', fxOf(f));
    const team = teamById(base.team.id);
    const opp = teamById(base.opp.id);
    const keys = foulKeysFor(p, [team && team.name, opp && opp.name], [base.team.leagueId, base.opp.leagueId]);
    // stessi oggetti per le stesse chiavi: le memorie di calcRoles/calcFouls (WeakMap sull'oggetto dati) funzionano per tutti i giocatori della partita,
    // non si rifanno i calcoli sui ruoli e sulle rose 40 volte (erano blocchi di 1-2 s che fermavano il tocco)
    const loaded = await Promise.all(keys.map(loadFouls));
    const fdSig = keys.join('|');
    let fd = FD_MEMO.get(fdSig);
    if (!fd || keys.some((k, i) => fd[k] !== (loaded[i] || undefined))) {
      fd = {};
      keys.forEach((k, i) => { if (loaded[i]) fd[k] = loaded[i]; });
      lruSet(FD_MEMO, fdSig, fd, 40);
    }
    // ruoli e duello: con una nazionale solo gli archivi delle nazionali, con un club solo quelli dei club (come `loadBestFouls`). Con tutti i 26 archivi insieme la cache (16)
    // espelleva e ricaricava file enormi a ogni giocatore: su iPhone l'app si chiudeva scegliendo Falli commessi/subiti nelle Formazioni
    const roleKeys = falliKeysFor(NATIONS_KEYS.includes(f[3]));
    const rsig = `@roles|${roleKeys.length}|${roleKeys[0]}`;
    const loadedFl = await Promise.all(roleKeys.map(loadFalli));
    let fl = FD_MEMO.get(rsig);
    if (!fl || roleKeys.some((k, i) => fl[k] !== (loadedFl[i] || undefined))) {
      fl = {};
      roleKeys.forEach((k, i) => { if (loadedFl[i]) fl[k] = loadedFl[i]; });
      lruSet(FD_MEMO, rsig, fl, 40);
    }
    return { f, base, team, opp, fd, fl, roleKeys };
  })().catch(() => { PREP.delete(pk); return null; });
  lruSet(PREP, pk, job, 120);
  return job;
}
// `all`: tutti i giocatori della partita; i loro ruoli si leggono una volta sola dagli archivi (invece di una scansione completa per giocatore)
export const warmFouls = (p, dateIso, all = []) => (p
  ? foulPrep(p, dateIso).then(async (prep) => {
    if (!prep || !all.length) return null;
    const ids = await Promise.all(all.map((x) => resolvePid(x).catch(() => null)));
    indexRoles(prep.fl, prep.roleKeys, ids.filter(Boolean));
    return null;
  }).catch(() => null)
  : Promise.resolve(null));

export function loadPlayerFouls(p, dateIso, lines, stat) {
  const ck = `${p && p.id}|${dateIso}|${stat}|${lines.join(',')}`;
  const hit = lruGet(PFOULS, ck);
  if (hit) return hit;
  const job = (async () => {
    const prep = await foulPrep(p, dateIso);
    if (!prep) return lines.map(() => null);
    const { f, base, team, opp, fd, fl, roleKeys } = prep;
    const fmPid = await resolvePid(p).catch(() => null);
    if (!fmPid) return lines.map(() => null);
    const pf = playerFoulsOf(fd, fmPid, p, stat, hitRows);
    if (!pf || pf.last5.length < 3) return lines.map(() => null); // sotto 3 partite nessun voto (come l'Hit Rate)
    let ownStats = teamFoulStats(fd, fmTeamIn(fd, team), base.team.leagueId, team && team.name, stat);
    let oppStats = teamFoulStats(fd, fmTeamIn(fd, opp), base.opp.leagueId, opp && opp.name, stat === 'fc' ? 'fs' : 'fc');
    // una squadra senza dati sui falli (26/11/2026: Ararat-Armenia in Europa League -> nessun voto per tutto il Salzburg): quella squadra conta
    // come una squadra MEDIA della competizione (fattore neutro), cosi' il voto dipende solo dai numeri veri del giocatore e dell'altra squadra
    if (!ownStats && oppStats) ownStats = { v: oppStats.avg, avg: oppStats.avg };
    if (!oppStats && ownStats) oppStats = { v: ownStats.avg, avg: ownStats.avg };
    if (!ownStats || !oppStats) return lines.map(() => null);
    const season = foulSeasonOf(pf);
    const natVals = p.nat && p.club ? pf.natVals : [];
    const last5 = pf.last5.join('-');
    const du = autoDuel(fd, fl, roleKeys, fmPid, stat, opp && domesticKey(opp.name), fmTeamIn(fd, opp));
    return lines.map((line) => {
      const fo = { last5, min5: pf.min5.join('-'), season, duel: [], natVals, team: comma(ownStats.v, 2), opp: comma(oppStats.v, 2), hitRate: hitFromValues(parseDash(last5), line, 'over') };
      const r = resultFromFouls({ ...base, line: String(line).replace('.', ','), stat, f: fo }, du ? du.avg : null, du ? du.leagueAvg : null, ownStats.avg, oppStats.avg);
      return r.score === null || r.score === undefined ? null : Math.max(0, Math.min(10, r.score));
    });
  })().catch(() => lines.map(() => null));
  lruSet(PFOULS, ck, job, 120);
  return job;
}

// Affidabilita' partite non iniziate: solo i giocatori con voto >= 7,00
export const MIN_VOTO = 7;
export const okVoto = (v) => v != null && Math.round(v * 100) / 100 >= MIN_VOTO;

export function matchReliability(match, line = 0.5) {
  const out = [];
  // solo i giocatori delle due squadre (con decine di migliaia di giocatori non si scorre l'elenco intero a ogni disegno)
  const ht = teamById(match.homeId);
  const at = teamById(match.awayId);
  [...(ht ? playersOf(ht.name) : []), ...(at && (!ht || at.name !== ht.name) ? playersOf(at.name) : [])].forEach((p) => {
    if (p.teamId !== match.homeId && p.teamId !== match.awayId) return;
    if ((p.l ? p.l[0] : 0) + (p.c ? p.c[0] : 0) < 3) return; // almeno 3 presenze
    const r = playerReliability(p, match.date, line);
    if (r && okVoto(r.voto)) out.push({ player: p, side: p.teamId === match.homeId ? 'home' : 'away', ...r });
  });
  return out.sort((a, b) => b.voto - a.voto);
}
