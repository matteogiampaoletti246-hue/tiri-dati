// Dati del Calcolatore di Affidabilità: medie tiri per squadra e per campionato (data.json),
// con le stesse regole dell'app originale (handicap dei campionati minori, coppe = media
// tra campionato e coppa) e riquadri casa / trasferta da squadre.json.
import { RAW } from './load';
import { comma } from '@/lib/format';
import { teamById, teamByName } from './teams';
import { leagueById } from './leagues';
import { romeDay } from './util';

// Campionati disponibili nel calcolatore, nell'ordine in cui compaiono nei menu.
// Campionati aggiunti (dall'archivio FotMob, calc_extra.py): hanno Affidabilita' in partita, Migliori giocatori e Calcolatore come i top 5
export const EXTRA_KEYS = ['eredivisie', 'pro-league', 'fm-46', 'gre-super-league-1', 'liga-portugal', 'super-lig', 'fm-9806', 'fm-9807', 'fm-9808', 'fm-9809', 'fm-114'];
export const CALC_KEYS = ['serie-a', 'premier-league', 'bundesliga', 'la-liga', 'ligue-1', ...EXTRA_KEYS, 'champions-league', 'europa-league'];
// Nations League (leghe A-D): le squadre sono nazionali, il giocatore di club ha un profilo collegato con le sole statistiche della nazionale
export const NATIONS_KEYS = ['fm-9806', 'fm-9807', 'fm-9808', 'fm-9809', 'fm-114'];
export const CUPS = ['champions-league', 'europa-league', 'conference-league'];
// handicap del campionato di una squadra (null = nessuno): serve alle Previste delle partite di coppa (08/12/2026)
export const leagueHcap = (key) => (key && LD[key] && LD[key].hcap) || null;
// Coppe nazionali che entrano in Migliori Giocatori e Migliori Matchup (02/12/2026): Coppa Italia, DFB Pokal, EFL Cup, FA Cup. Copa del Rey fuori (turni con squadre di serie bassissime senza statistiche)
export const NAT_CUP_KEYS = ['coppa-italia', 'dfb-pokal', 'efl-cup', 'fm-132'];
export const DOMESTIC_KEYS = CALC_KEYS.filter((k) => !CUPS.includes(k));
// Tutte le competizioni con statistiche tiri (calc_tutte.json): Affidabilita' in partita e nelle formazioni, Calcolatore, ricerca.
// CALC_KEYS / DOMESTIC_KEYS restano quelli di prima: Migliori Giocatori usa solo quelli (regola dell'utente, non si tocca).
// Ordine: campionati prima delle coppe (domesticKey e pickLeagueKey cercano la prima competizione che contiene la squadra).
export const ALL_KEYS = [...CALC_KEYS];
const LABELS = { 'serie-a': 'Serie A', 'premier-league': 'Premier League', bundesliga: 'Bundesliga', 'la-liga': 'LaLiga', 'ligue-1': 'Ligue 1', 'champions-league': 'Champions League', 'europa-league': 'Europa League', eredivisie: 'Eredivisie', 'pro-league': 'Pro League', 'fm-46': 'Superliga Danimarca', 'gre-super-league-1': 'Super League Grecia', 'liga-portugal': 'Primeira Liga', 'super-lig': 'Süper Lig', 'fm-9806': 'Nations League A', 'fm-9807': 'Nations League B', 'fm-9808': 'Nations League C', 'fm-9809': 'Nations League D', 'fm-114': 'Amichevoli' };

const LD = {};
// nome della competizione: per le nuove quello dell'app (italiano, con il paese tra parentesi se il nome e' uguale ad altri), altrimenti quello dei dati
const nameOfKey = (k) => {
  if (LABELS[k]) return LABELS[k];
  const l = leagueById(k);
  return (l && l.arch && l.name) || (LD[k] && LD[k].label) || '';
};
export const calcLeagues = () => ALL_KEYS.filter((k) => LD[k]).map((k) => ({ id: k, name: nameOfKey(k), cup: CUPS.includes(k) }));
// nome corto del campionato per i chip (Premier League -> Premier)
export const shortLeague = (key) => (leagueName(key) || 'Camp.').replace(/^Premier League$/, 'Premier');
export const leagueName = (leagueId) => (LD[leagueId] ? nameOfKey(leagueId) : LABELS[leagueId] || '');
export const calcTeamsOf = (leagueId) => (LD[leagueId] ? Object.keys(LD[leagueId].teams) : []);
// coppa europea della squadra (Champions o Europa League): tasto Prossima partita con Competizione = Coppa europea
export const cupOf = (team) => (team ? CUPS.find((c) => calcTeamsOf(c).some((n) => n === team.name || (teamByName(n) || {}).id === team.id)) || null : null);

// squadre che PitchAPI (giocatori.json) chiama in un modo e FotMob (medie del campionato) in un altro: stessa squadra, nome del giocatore -> nome del campionato.
// Senza questo le sue medie tiri non si trovano e i suoi giocatori restano senza affidabilita'. Se compare una squadra nuova senza campionato, si aggiunge qui.
const TEAM_ALIAS = { 'DAC 1904': 'DAC 1904 Dunajska Streda', 'Heart of Midlothian': 'Hearts', Hamarkameratene: 'HamKam', 'Maccabi Petah Tikva': 'Maccabi Petach Tikva' };

export function buildCalcData() {
  Object.keys(LD).forEach((k) => delete LD[k]);
  const L = (RAW.data && RAW.data.leagues) || {};
  Object.values(L).forEach((src) => {
    const T = src && src.teams;
    if (!T) return;
    Object.entries(TEAM_ALIAS).forEach(([a, b]) => { if (T[b] && !T[a]) { T[a] = T[b]; if (src.logos && src.logos[b] && !src.logos[a]) src.logos[a] = src.logos[b]; } });
  });
  ((RAW.calcTutte && RAW.calcTutte.order) || []).forEach((k) => { if (!ALL_KEYS.includes(k)) ALL_KEYS.push(k); });
  Object.entries(L).forEach(([k, src]) => {
    // le medie restano quelle vere (stesse del pannello statistiche squadra): l'handicap dei campionati minori vale SOLO nelle coppe europee
    // (squadre di campionati diversi, peso diverso) e si applica in blend(); scegliendo il campionato non c'e' mai
    const h = src.handicap || null;
    const teams = {};
    Object.entries(src.teams || {}).forEach(([n, t]) => {
      teams[n] = { totalFor: t.totalFor, totalAgainst: t.totalAgainst, sotFor: t.sotFor, sotAgainst: t.sotAgainst, cs: t.cs || null };
    });
    // dcup = coppa (anche internazionale, fuori dai campionati); dom = coppa NAZIONALE di un paese: media tra campionato e coppa (29/11/2026, vedi blendDomCup)
    LD[k] = { label: src.label || src.name || k, teams, avg: h ? src.league_avg : null, strength: 1, hcap: h, cup: CUPS.includes(k), dcup: !!src.cup, dom: !!(src.cup && src.country && src.country !== 'INT') };
  });
}

// stesso campionato e stessa voce: si calcola una volta (si chiamano per ogni giocatore di ogni giorno); si rifa' se cambiano le squadre del campionato
const perLeague = (fn) => {
  const M = new Map();
  return (key, field) => {
    const L = LD[key];
    if (!L) return fn(key, field);
    const ck = `${key}|${field}`;
    const n = L.teams ? Object.keys(L.teams).length : 0;
    const h = M.get(ck);
    if (h && h.t === L.teams && h.n === n) return h.v;
    const v = fn(key, field);
    M.set(ck, { t: L.teams, n, v });
    return v;
  };
};
const lgAvg = perLeague((k, field) => {
  const L = LD[k];
  if (!L) return null;
  if (L.avg) return L.avg[field];
  const v = Object.values(L.teams).map((t) => t[field]);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
});
const adj = (v, avg, s) => (s < 1 && avg > 0 ? avg + (v - avg) * s : v);

// campionato nazionale della squadra (tra quelli del menu, esclusa la coppa)
const domesticKey = (name) => ALL_KEYS.find((k) => !CUPS.includes(k) && LD[k] && !LD[k].dcup && LD[k].teams[name]) || null;

// valore squadra per un campo: in coppa è la media tra campionato (corretto per la forza del
// campionato) e coppa, come nell'app originale.
// Coppa NAZIONALE (Coppa Italia, DFB-Pokal, FA Cup...; regola fissa 29/11/2026): valore squadra = media tra il suo campionato (con l'handicap del ranking del
// campionato, anche per le divisioni minori: Serie B, Championship...) e la sua media nella coppa; la media della COMPETIZIONE e' quella della coppa stessa.
// Squadra senza partite in coppa (ancora non l'ha giocata): solo il campionato, sempre con la media della coppa come riferimento.
function blendDomCup(key, name, field) {
  const L = LD[key];
  const t = L.teams[name];
  const cupVal = t ? t[field] : null;
  const cupAvg = lgAvg(key, field);
  const dk = domesticKey(name);
  if (!dk) return cupVal == null ? null : { v: cupVal, avg: cupAvg, str: 1, cup: true, domKey: null, cupVal };
  const hc = LD[dk].hcap;
  const dv0 = LD[dk].teams[name][field];
  const dv = hc ? (/Against$/.test(field) ? dv0 / hc : dv0 * hc) : dv0;
  const da = lgAvg(dk, field);
  const domAdj = adj(dv, da, LD[dk].strength || 1);
  return { v: cupVal == null ? domAdj : (domAdj + cupVal) / 2, avg: cupAvg > 0 ? cupAvg : da, str: 1, cup: true, domKey: dk, domVal: dv, cupVal };
}

function blend(key, name, field) {
  const L = LD[key];
  if (L && L.dom) return blendDomCup(key, name, field);
  if (!L || !L.teams[name]) return null;
  const t = L.teams[name];
  const avg = lgAvg(key, field);
  if (!L.cup) return { v: t[field], avg, str: L.strength || 1, cup: false };
  const dk = domesticKey(name);
  if (!dk) return { v: t[field], avg, str: 1, cup: true, domKey: null, cupVal: t[field] };
  const hc = LD[dk].hcap;
  const dv0 = LD[dk].teams[name][field];
  // handicap in coppa: campionato minore = tiri fatti ridotti, subiti aumentati (stessa regola di prima, ora solo qui)
  const dv = hc ? (/Against$/.test(field) ? dv0 / hc : dv0 * hc) : dv0;
  const da = lgAvg(dk, field);
  const domAdj = adj(dv, da, LD[dk].strength || 1);
  return { v: (domAdj + t[field]) / 2, avg: (da + avg) / 2, str: 1, cup: true, domKey: dk, domVal: dv, cupVal: t[field] };
}

const dec = (v) => Math.round(v * 100) / 100;

const ranks = perLeague((key, field) => {
  const entries = Object.entries(LD[key].teams).map(([name, t]) => ({ name, val: t[field] }));
  entries.sort((a, b) => b.val - a.val);
  const out = {};
  let rank = 0;
  let prev = null;
  entries.forEach((e, i) => {
    if (e.val !== prev) {
      rank = i + 1;
      prev = e.val;
    }
    out[e.name] = rank;
  });
  return out;
});

// split casa / trasferta dalla pagina squadre (squadre.json): [[totale,partite],[casa],[trasferta]]
const split = (team, leagueKey, field, side) => {
  const e = RAW.squadre && RAW.squadre.lg && RAW.squadre.lg[leagueKey] && RAW.squadre.lg[leagueKey][team] && RAW.squadre.lg[leagueKey][team][field];
  if (!e || !e[side]) return null;
  return { casa: e[side][1] ? e[side][1][0] : null, trasferta: e[side][2] ? e[side][2][0] : null };
};

// split casa / trasferta di una competizione da squadre_ex.json (coppe europee): [[totale,partite],[casa],[trasferta]] per fatti (0) e subiti (1)
const splitEx = (team, compKey, field, side) => {
  const e = RAW.squadreEx && RAW.squadreEx.lg && RAW.squadreEx.lg[compKey] && RAW.squadreEx.lg[compKey][team] && RAW.squadreEx.lg[compKey][team][field];
  if (!e) {
    // Conference League (17/12/2026): niente squadre_ex.json, Casa/Trasferta dalle sue partite in calc_tutte.json (`cs`)
    const cs = LD[compKey] && LD[compKey].teams[team] && LD[compKey].teams[team].cs;
    const i = field === 'total_shots' ? 1 + side : field === 'ShotsOnTarget' ? 3 + side : -1;
    if (!cs || i < 0 || !(cs.c || cs.t)) return null;
    return { casa: cs.c ? cs.c[i] : null, trasferta: cs.t ? cs.t[i] : null };
  }
  if (!e[side]) return null;
  return { casa: e[side][1] ? e[side][1][0] : null, trasferta: e[side][2] ? e[side][2][0] : null };
};

// [campionato (con handicap), coppa] dei due riquadri grandi; solo se la squadra ha entrambe le parti (altrimenti niente chip)
const tileParts = (t, o) => ({
  totali: t && t.domKey && t.domVal != null && t.cupVal != null ? [t.domVal, t.cupVal] : null,
  inPorta: o && o.domKey && o.domVal != null && o.cupVal != null ? [o.domVal, o.cupVal] : null,
});

// Statistiche di una squadra per il calcolo, nel campionato scelto.
export function teamShots(teamId, leagueId) {
  const team = teamById(teamId);
  if (!team || !leagueId || !LD[leagueId]) return null;
  const name = team.name;
  const fTot = blend(leagueId, name, 'totalFor');
  if (!fTot) return null;
  const fSot = blend(leagueId, name, 'sotFor');
  const aTot = blend(leagueId, name, 'totalAgainst');
  const aSot = blend(leagueId, name, 'sotAgainst');
  const dom = domesticKey(name);
  const domCup = !!LD[leagueId].dom;
  const own = LD[leagueId].cup || domCup ? dom : leagueId;
  // Casa / Trasferta della COMPETIZIONE scelta (06/12/2026, richiesta utente): in Champions / Europa League vengono dalle partite di coppa (squadre_ex.json,
  // stesse partite delle medie); se la squadra non ha ancora partite in quel lato il riquadro non si mostra. Le altre competizioni restano come prima.
  const cupSplit = CUPS.includes(leagueId);
  const sTot = cupSplit ? splitEx(name, leagueId, 'total_shots', 0) : own ? split(name, own, 'sh', 0) : null;
  const sSot = cupSplit ? splitEx(name, leagueId, 'ShotsOnTarget', 0) : own ? split(name, own, 'st', 0) : null;
  const aSplitTot = cupSplit ? splitEx(name, leagueId, 'total_shots', 1) : own ? split(name, own, 'sh', 1) : null;
  const aSplitSot = cupSplit ? splitEx(name, leagueId, 'ShotsOnTarget', 1) : own ? split(name, own, 'st', 1) : null;
  const cup = LD[leagueId].cup || domCup;
  // Casa / Trasferta = media tra campionato (con handicap) e coppa, come le medie (14/12/2026, richiesta utente): `parts` = [campionato, coppa] per i chip del concept B
  const mixed = (mode) => {
    const against = mode === 'against';
    const hc = dom && LD[dom] ? LD[dom].hcap : null;
    const f = against ? 1 : 0;
    const out = { casa: {}, trasferta: {}, parts: { casa: {}, trasferta: {} } };
    [['casa', 'casa', 1], ['trasferta', 'trasferta', 2]].forEach(([side, sk, ci]) => {
      [['totali', 'sh', 'total_shots', against ? 2 : 1, 'totalFor'], ['inPorta', 'st', 'ShotsOnTarget', against ? 4 : 3, 'sotFor']].forEach(([fam, lf, ef, cIdx]) => {
        const lg = dom ? split(name, dom, lf, f) : null;
        const lv0 = lg ? lg[sk] : null;
        const lv = lv0 == null ? null : hc ? (against ? lv0 / hc : lv0 * hc) : lv0;
        let cv = null;
        if (domCup) {
          const c = LD[leagueId].teams[name] && LD[leagueId].teams[name].cs;
          const e = c && c[ci === 1 ? 'c' : 't'];
          cv = e ? e[cIdx] : null;
        } else {
          const sp = splitEx(name, leagueId, ef, f);
          cv = sp ? sp[sk] : null;
        }
        // coppa nazionale senza split del campionato (squadre fuori dai top 5): niente riquadro, come prima (la sola coppa sono 1-2 partite)
        if (domCup && lv == null) { out[sk][fam] = null; out.parts[sk][fam] = null; return; }
        out[sk][fam] = lv == null ? cv : cv == null ? lv : (lv + cv) / 2;
        out.parts[sk][fam] = lv == null && cv == null ? null : [lv, cv];   // lato senza partite in coppa (o senza split del campionato): resta un solo chip
      });
    });
    return out;
  };
  const mixFor = cup && dom ? mixed('for') : null;
  const mixAg = cup && dom ? mixed('against') : null;
  // coppa nazionale: posizione e dimensione sono quelle del campionato della squadra (nella coppa le squadre hanno 1-3 partite)
  const rl = domCup && dom ? dom : leagueId;
  const size = Object.keys(LD[rl].teams).length;

  return {
    leagueId,
    cup,
    domKey: cup && dom ? dom : null,
    strength: fTot.str,
    size,
    for: { totali: fTot.v, inPorta: fSot.v, casa: mixFor ? mixFor.casa : { totali: sTot && sTot.casa, inPorta: sSot && sSot.casa }, trasferta: mixFor ? mixFor.trasferta : { totali: sTot && sTot.trasferta, inPorta: sSot && sSot.trasferta }, parts: mixFor ? { ...mixFor.parts, ...tileParts(fTot, fSot) } : null },
    against: { totali: aTot.v, inPorta: aSot.v, casa: mixAg ? mixAg.casa : { totali: aSplitTot && aSplitTot.casa, inPorta: aSplitSot && aSplitSot.casa }, trasferta: mixAg ? mixAg.trasferta : { totali: aSplitTot && aSplitTot.trasferta, inPorta: aSplitSot && aSplitSot.trasferta }, parts: mixAg ? { ...mixAg.parts, ...tileParts(aTot, aSot) } : null },
    avg: { for: { totali: fTot.avg, inPorta: fSot.avg }, against: { totali: aTot.avg, inPorta: aSot.avg } },
    // posizione nella statistica DENTRO la competizione scelta, anche in coppa (Champions/Europa: tra le squadre della coppa) — 23/11/2026
    rankFor: ranks(rl, 'totalFor')[name],
    rankAgainst: ranks(rl, 'totalAgainst')[name],
    rankSotFor: ranks(rl, 'sotFor')[name],
    rankSotAgainst: ranks(rl, 'sotAgainst')[name],
    breakdown: cup ? { for: fTot, against: aTot } : null,
    raw: { for: LD[rl].teams[name], against: LD[rl].teams[name] },
  };
}

export const rankNote = (stats, mode) => {
  if (!stats) return '';
  if (stats.cup) {
    const b = stats.breakdown[mode];
    if (!b.domKey) return `Campionato non presente nel database: uso la sola media di coppa (${comma(b.cupVal, 2)})`;
    if (b.cupVal == null) return `Media di campionato (${comma(b.domVal, 2)}): la squadra non ha ancora partite in coppa`;
    return 'Media tra campionato e coppa (nel calcolo)';
  }
  const rank = mode === 'against' ? stats.rankAgainst : stats.rankFor;
  const metric = mode === 'against' ? 'tiri subiti' : 'tiri fatti';
  return `${rank}° su ${stats.size} in ${leagueName(stats.leagueId)} per ${metric} a partita`;
};

export const prefillShots = (stats, mode) =>
  stats ? { totali: comma(dec(stats[mode].totali), 2), inPorta: comma(dec(stats[mode].inPorta), 2) } : { totali: '', inPorta: '' };

export const splitBoxes = (stats, mode, family) => {
  if (!stats) return [];
  const s = stats[mode];
  const out = [];
  const add = (label, side) => {
    const v = s[side][family];
    if (v === null || v === undefined) return;
    out.push({ label, value: comma(v, 1), parts: s.parts && s.parts[side] && s.parts[side][family] ? chipParts(stats, s.parts[side][family], 1) : null });
  };
  add('Casa', 'casa');
  add('Trasferta', 'trasferta');
  return out;
};

// chip del concept B (14/12/2026): [{ k: 'camp' | 'coppa', label, value }]; etichetta del campionato = nome corto del campionato della squadra
export const chipParts = (stats, pair, dp = 2) => {
  if (!pair || !stats || !stats.domKey) return null;
  const out = [];
  if (pair[0] != null) out.push({ k: 'camp', label: shortLeague(stats.domKey), value: comma(pair[0], dp) });
  if (pair[1] != null) out.push({ k: 'coppa', label: 'Coppa', value: comma(pair[1], dp) });
  return out.length ? out : null;
};
export const tileChips = (stats, mode, family) => (stats && stats[mode] && stats[mode].parts ? chipParts(stats, stats[mode].parts[family], 2) : null);

// valore corretto per la forza del campionato (campionati minori pesano meno)
export const adjustedValue = (value, avg, strength) => (value > 0 && strength < 1 && avg > 0 ? adj(value, avg, strength) : value);

// campionato in cui cercare una squadra (prima quello indicato, poi i nazionali, poi le coppe)
export function pickLeagueKey(name, prefer) {
  // coppa nazionale della partita: vale sempre (anche per la squadra senza partite in coppa, purche' abbia un campionato)
  if (prefer && LD[prefer] && LD[prefer].dom && (LD[prefer].teams[name] || domesticKey(name))) return prefer;
  const order = [];
  if (prefer) order.push(prefer);
  ALL_KEYS.forEach((k) => {
    if (!order.includes(k) && !CUPS.includes(k)) order.push(k);
  });
  ALL_KEYS.forEach((k) => {
    if (!order.includes(k)) order.push(k);
  });
  return order.find((k) => LD[k] && LD[k].teams[name]) || null;
}

// competizione preferita per le medie squadra di una partita: coppa europea o coppa nazionale (con i suoi dati), altrimenti nessuna (campionato)
export const cupPref = (fx) => (fx && (fx.cup || (LD[fx.comp] && LD[fx.comp].dom)) ? fx.comp : null);

// handicap dei campionati minori applicato alla media del GIOCATORE (solo nel calcolo, solo per la riga del suo campionato, a meta' forza): 1 = nessuno
export const playerLeagueHcap = (teamName) => {
  const k = pickLeagueKey(teamName);
  const h = k && LD[k] && LD[k].hcap;
  return h && h < 1 ? Math.round((1 - (1 - h) * 0.5) * 1000) / 1000 : 1;
};

// prossima partita di una squadra (da giocatori.json → fix): [data ISO, avversario, 1 se in casa, competizione]
// afterToday: salta quella di oggi (gia' finita)
export function nextFixture(teamName, afterToday = false) {
  const list = (RAW.giocatori && RAW.giocatori.fix && RAW.giocatori.fix[teamName]) || [];
  const today = romeDay(Date.now());
  const f = list.find((x) => (afterToday ? romeDay(new Date(x[0]).getTime()) > today : romeDay(new Date(x[0]).getTime()) >= today));
  if (!f) return null;
  return { ts: new Date(f[0]).getTime(), opp: f[1], home: f[2] === 1, comp: f[3], cup: CUPS.includes(f[3]) };
}

// prossima partita di una squadra IN UNA COMPETIZIONE dal calendario del Calcolatore (fino a 6 partite avanti, anche oltre i 12 giorni dei calendari caricati):
// solo dal giorno dopo (quella di oggi e' gia' nei calendari caricati). `campionato` generico = campionato nazionale della squadra.
export function nextFixtureIn(teamName, comp, afterToday = true) {
  const list = (RAW.giocatori && RAW.giocatori.fix && RAW.giocatori.fix[teamName]) || [];
  const today = romeDay(Date.now());
  const dom = domesticKey(teamName);
  const f = list.find((x) => {
    const d = romeDay(new Date(x[0]).getTime());
    return (afterToday ? d > today : d >= today) && (!comp || x[3] === comp || (x[3] === 'campionato' && dom === comp));
  });
  if (!f) return null;
  return { ts: new Date(f[0]).getTime(), opp: f[1], home: f[2] === 1, comp: f[3], cup: CUPS.includes(f[3]) };
}

// partita di una squadra a un certo istante (per aprire il Calcolatore dalla lista dei migliori giocatori)
export function fixtureAt(teamName, ts) {
  const list = (RAW.giocatori && RAW.giocatori.fix && RAW.giocatori.fix[teamName]) || [];
  const f = list.find((x) => new Date(x[0]).getTime() === ts);
  if (!f) return null;
  return { ts: new Date(f[0]).getTime(), opp: f[1], home: f[2] === 1, comp: f[3], cup: CUPS.includes(f[3]) };
}

// per le liste di giocatori (stessa logica dell'app originale)
export { lgAvg as leagueAvgOf, domesticKey, domesticKey as domesticKeyOf, blend as blendTeam, LD as CALC_DATA };

// coppa europea del Calcolatore (Champions / Europa League) giocata dalla squadra in questa stagione, altrimenti null.
// Senza coppa la riga "coppa" delle Medie stagione non si mostra e non entra nel calcolo (es. Conference League: niente medie nel Calcolatore).
export const teamCupKey = (teamName, teamId = null) => CUPS.find((c) => calcTeamsOf(c).some((n) => n === teamName || (teamId && ((teamByName(n) || {}).id === teamId)))) || null;
