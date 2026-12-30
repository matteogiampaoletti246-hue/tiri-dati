import { isQualified } from './qualify';
import { lruGet, lruSet } from '@/lib/lru';
// Archivio storico (FotMob): classifiche, calendari, statistiche stagionali e dettaglio partite dal 2010.
// I file stanno nel repository dati (arch/ e partite/) e si scaricano solo quando servono.
import { BASE, RAW, WORKER } from './load';
import { LEAGUES, leagueById, PALETTE, friendlyFix } from './leagues';
import { isWomenComp, isWomenName, womenName } from './teamMatch';
import { logoFm } from './util';

// file scaricati una volta sola; quelli grandi (partite della stagione .gz, statistiche) con capienza fissa: la memoria non cresce all'infinito
const cache = new Map();
const cap = (key) => (/\.gz$/.test(key) ? 10 : /_s\.json$|^(sfm|tps|lts)\//.test(key) ? 30 : 0);
const BIG = new Map();
const once = (key, fn) => {
  const c = cap(key);
  if (c) { const hit = lruGet(BIG, key); if (hit) return hit; const p = fn().catch(() => null); lruSet(BIG, key, p, c); return p; }
  if (!cache.has(key)) cache.set(key, fn().catch(() => null));
  return cache.get(key);
};
const json = (path) => once(path, () => fetch(`${BASE}${path}`).then((r) => (r.ok ? r.json() : null)));
const gz = (path) => once(path, async () => {
  const r = await fetch(`${BASE}${path}`);
  if (!r.ok) return null;
  // app nativa (Hermes): niente flusso ne' DecompressionStream; la decompressione la fornisce `native/shared/shim.js` (globalThis.__gunzip)
  if (!r.body || typeof DecompressionStream === 'undefined') {
    const g = globalThis.__gunzip;
    if (!g) return null;
    return g(new Uint8Array(await r.arrayBuffer()));
  }
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
});

// id dell'app → id FotMob
export const FM_ID = { 'serie-a': 55, 'premier-league': 47, 'la-liga': 87, bundesliga: 54, 'ligue-1': 53, 'champions-league': 42, 'europa-league': 73, 'conference-league': 10216, eredivisie: 57, 'super-lig': 71, 'liga-portugal': 61, 'pro-league': 40, 'scottish-premiership': 64, 'aut-bundesliga': 38, 'nor-eliteserien': 59, 'gre-super-league-1': 135, 'championship': 48, 'serie-b': 86, 'bundesliga-2': 146, 'laliga-2': 140, 'ligue-2': 110, 'liga-portugal-2': 185, 'eerste-divisie': 111, 'turchia-1-lig': 165, 'brasileirao': 268, 'arg-liga-profesional': 112, 'mls': 130, 'liga-mx': 230, 'coppa-italia': 141, 'dfb-pokal': 209, 'coupe-de-france': 134, 'taca-de-portugal': 186, 'efl-cup': 133, 'belgian-cup': 149, 'austrian-cup': 278, 'scottish-league-cup': 180, 'copa-do-brasil': 9067 };

let IDX = null; // indice gia' caricato (per le letture sincrone)
export const archIndex = () => once('index', async () => {
  const [a, b] = await Promise.all([json('arch/index.json'), json('arch/index_top.json')]);
  const out = { ...(a || {}) };
  Object.entries(b || {}).forEach(([k, v]) => {
    const o = out[k];
    out[k] = o ? { ...o, ...v, s: [...new Set([...(o.s || []), ...(v.s || [])])] } : v;
  });
  IDX = out;
  addArchiveLeagues(out);
  return out;
});
// id FotMob -> id app (anche per le competizioni aggiunte dall'archivio)
export const LID_BY_FM = {};
Object.keys(FM_ID).forEach((k) => { LID_BY_FM[FM_ID[k]] = k; });
// Tutte le competizioni scaricate in arch/ sono raggiungibili: quelle che non sono gia' nell'app diventano campionati "dell'archivio"
// (id fm-<id FotMob>): scheda campionato, tendine di squadra e giocatore, ricerca. In Home nei giorni in cui giocano (data/dayFeed.js).
// paesi dell'indice (inglese) -> italiano, come nel resto dell'app
const PAESE = { Algeria: 'Algeria', Azerbaijan: 'Azerbaigian', Belarus: 'Bielorussia', Belgium: 'Belgio', Bosnia: 'Bosnia', 'Bosnia-Herzegovina': 'Bosnia ed Erzegovina', Brazil: 'Brasile', Chile: 'Cile', China: 'Cina', Croatia: 'Croazia', Cyprus: 'Cipro', Czechia: 'Repubblica Ceca', Denmark: 'Danimarca', Ecuador: 'Ecuador', Egypt: 'Egitto', England: 'Inghilterra', Estonia: 'Estonia', 'Faroe Islands': 'Isole Faroe', Finland: 'Finlandia', France: 'Francia', Germany: 'Germania', Greece: 'Grecia', Hungary: 'Ungheria', Iceland: 'Islanda', Ireland: 'Irlanda', Israel: 'Israele', Italy: 'Italia', Japan: 'Giappone', Kazakhstan: 'Kazakistan', Latvia: 'Lettonia', Lithuania: 'Lituania', Luxembourg: 'Lussemburgo', Moldova: 'Moldavia', Mexico: 'Messico', Morocco: 'Marocco', Netherlands: 'Paesi Bassi', 'North Macedonia': 'Macedonia del Nord', 'Northern Ireland': 'Irlanda del Nord', Norway: 'Norvegia', Peru: 'Perù', Poland: 'Polonia', Portugal: 'Portogallo', Romania: 'Romania', Russia: 'Russia', 'Saudi Arabia': 'Arabia Saudita', Scotland: 'Scozia', Serbia: 'Serbia', Slovakia: 'Slovacchia', Slovenia: 'Slovenia', 'South Africa': 'Sudafrica', 'South Korea': 'Corea del Sud', Spain: 'Spagna', Sweden: 'Svezia', Switzerland: 'Svizzera', Tunisia: 'Tunisia', Turkiye: 'Turchia', Ukraine: 'Ucraina', 'United Arab Emirates': 'Emirati Arabi Uniti', 'United States': 'Stati Uniti', Wales: 'Galles' };
// nomi uguali tra paesi diversi ("Premier League" d'Egitto, "Ligue 1" d'Algeria, "Super League"...): il paese tra parentesi,
// cosi' in Home, ricerca e tendine non si confondono con i top campionati
const uniqueName = (idx) => {
  const norm = (x) => String(x || '').trim().toLowerCase();
  const app = new Set(LEAGUES.filter((l) => !l.arch).map((l) => norm(l.name)));
  const cnt = {};
  Object.entries(idx || {}).forEach(([k, e]) => { if (e && e.n && !LID_BY_FM[Number(k)]) cnt[norm(e.n)] = (cnt[norm(e.n)] || 0) + 1; });
  return (e, country) => {
    const n = e.n || '';
    return n && country && e.c !== 'INT' && (app.has(norm(n)) || cnt[norm(n)] > 1) ? `${n} (${country})` : n;
  };
};
// competizioni della stessa famiglia (qualificazioni, gironi, playoff) con i colori del torneo principale
const familyOf = (n) => (/nations league/i.test(n || '') ? 'fm-9806' : /world cup/i.test(n || '') ? 'fm-77' : '');
function addArchiveLeagues(idx) {
  const nameOf = uniqueName(idx);
  Object.entries(idx || {}).forEach(([k, e]) => {
    const fm = Number(k);
    // id dell'app senza scheda propria (es. 'conference-league' fuori da LEAGUES): diventa campionato d'archivio, mai una scheda che non si apre
    if (!e || !e.s || !e.s.length || (LID_BY_FM[fm] && leagueById(LID_BY_FM[fm])) || e.skip) return;
    // id dell'app senza scheda (es. 'conference-league'): la scheda d'archivio prende quell'id, cosi' Home, ricerca e tendine la aprono
    const id = LID_BY_FM[fm] && !leagueById(LID_BY_FM[fm]) ? LID_BY_FM[fm] : `fm-${fm}`;
    if (!leagueById(id)) {
      const col = /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '#38A2FF';
      const country = PAESE[e.cn] || e.cn || '';
      LEAGUES.push(friendlyFix({ id, fm, extra: true, arch: true, cc: e.c || '', name: nameOf(e, country) || `Competizione ${fm}`, country, countryUpper: country.toUpperCase(), colors: ['#0E1626', col], tint: col,
        logo: `https://images.fotmob.com/image_resources/logo/leaguelogo/${logoFm(fm)}.png`, logoDark: `https://images.fotmob.com/image_resources/logo/leaguelogo/dark/${logoFm(fm)}.png`, season: '', ...(PALETTE[id] || PALETTE[familyOf(e.n)] || {}) }));
    }
    FM_ID[id] = fm;
    LID_BY_FM[fm] = id;
  });
}
// stagione in corso senza attese (null se l'indice non e' ancora arrivato)
export const curSeasonSync = (fm) => {
  const e = IDX && IDX[String(fm)];
  return e && e.s && e.s.length ? [...e.s].sort((a, b) => String(b).localeCompare(String(a)))[0] : null;
};
export const loadColors = () => json('arch/colors.json');
export const loadColors2 = () => json('arch/colors2.json');
// Classifica ricostruita dalle partite giocate, per le stagioni in cui FotMob non ha la tabella (solo campionati nazionali).
const CUPS = new Set([42, 73, 10216]);
function tableFromFix(season, lid) {
  const fix = (season && season.fix) || [];
  if (CUPS.has(Number(lid)) || !fix.length) return null;
  const names = season.teams || {};
  const mk = () => ({});
  const T = { all: mk(), home: mk(), away: mk() };
  let played = 0;
  const add = (tab, id, gf, ga) => {
    const r = tab[id] || (tab[id] = { id, played: 0, wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, pts: 0 });
    r.played += 1; r.gf += gf; r.ga += ga;
    if (gf > ga) { r.wins += 1; r.pts += 3; } else if (gf === ga) { r.draws += 1; r.pts += 1; } else r.losses += 1;
  };
  fix.forEach((m) => {
    if (!m[6] || m[8]) return;
    const sc = String(m[5] || '').split(' - ').map(Number);
    if (sc.length !== 2 || sc.some(Number.isNaN)) return;
    played += 1;
    add(T.all, m[2], sc[0], sc[1]); add(T.all, m[3], sc[1], sc[0]);
    add(T.home, m[2], sc[0], sc[1]); add(T.away, m[3], sc[1], sc[0]);
  });
  const n = Object.keys(T.all).length;
  if (!played || n < 8 || n > 30) return null;
  const out = {};
  Object.keys(T).forEach((k) => {
    out[k] = Object.values(T[k])
      .sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || String(names[a.id]).localeCompare(String(names[b.id])))
      .map((r, i) => ({ name: names[r.id] || '', shortName: names[r.id] || '', id: r.id, played: r.played, wins: r.wins, draws: r.draws, losses: r.losses, scoresStr: `${r.gf}-${r.ga}`, goalConDiff: r.gf - r.ga, pts: r.pts, idx: i + 1 }));
  });
  return out;
}
// campionati con gironi/conference o punti dimezzati dopo la prima fase (MLS, Argentina, Austria, Belgio, Grecia) e coppe
const ZONES_NOT_BY_POINTS = new Set([130, 112, 38, 40, 135, 42, 73, 10216]);
// competizione femminile: i nomi diventano "Nome F" appena arriva il file, cosi' abbinamenti (mai con la maschile), liste e classifiche usano tutti la stessa forma
const womenRows = (o, depth = 0) => {
  if (!o || depth > 4) return;
  if (Array.isArray(o)) { o.forEach((r) => { if (r && typeof r === 'object' && !Array.isArray(r) && r.name) { r.name = womenName(r.name); if (r.shortName) r.shortName = womenName(r.shortName); } else womenRows(r, depth + 1); }); return; }
  if (typeof o === 'object') Object.values(o).forEach((v) => womenRows(v, depth + 1));
};
const womenSeason = (lid, d) => {
  if (!d || d.__w !== undefined) return d;
  const e = IDX && IDX[String(lid)];
  const names = Object.values(d.teams || {});
  d.__w = isWomenComp(lid, e && e.n) || (names.length > 0 && names.filter(isWomenName).length * 2 >= names.length);
  if (!d.__w) return d;
  Object.keys(d.teams || {}).forEach((k) => { d.teams[k] = womenName(d.teams[k]); });
  womenRows(d.table);
  womenRows(d.groups);
  return d;
};
// le righe del feed (giorni/) con i nomi come nel resto dell'app; risultati.py li scrive gia' cosi', qui per i file ancora vecchi
export const womenFeedRow = (r) => {
  const e = IDX && IDX[String(r[1])];
  if (!isWomenComp(r[1], e && e.n) && !isWomenName(r[5]) && !isWomenName(r[6])) return r;
  const n = r.slice(); n[5] = womenName(r[5]); n[6] = womenName(r[6]); return n;
};
export const loadSeason = (lid, sk) => archIndex().then(() => json(`arch/${lid}/${sk}.json`)).then((d) => womenSeason(lid, d)).then(firstFresh(lid, sk)).then((d) => {
  if (d && !d.table && !d.__tc) {
    d.__tc = true;
    const t = tableFromFix(d, lid);
    if (t) {
      d.table = t; d.legend = d.legend || []; d.tableComputed = true;
      // le zone (Champions, retrocessione...) della fonte hanno le posizioni: si colorano le righe solo dove la classifica finale e' quella a punti
      // (non nei campionati a gironi/conference, ne' dove i punti si dimezzano dopo la prima fase: li' le posizioni non coincidono e non si inventa nulla)
      if (!ZONES_NOT_BY_POINTS.has(Number(lid)) && Array.isArray(d.legend)) {
        const zoned = {};
        d.legend.forEach((z) => (z.indices || []).forEach((i) => { if (!zoned[i]) zoned[i] = z.color; }));
        Object.keys(t).forEach((k) => t[k].forEach((r, i) => { if (zoned[i]) r.qualColor = zoned[i]; }));
      }
    }
  }
  return d;
});

// ───── Stagione in corso sempre aggiornata ─────
// Le righe con l'orario d'inizio passato e senza risultato (anche se il file arch/ in cache e' vecchio) si correggono da:
// partite_extra.json (campionati/coppe aggiunti, ogni ora), giorni/<data>.json (feed FotMob del giorno di tutte le competizioni,
// risultati.py ogni 10 minuti) e /fx per quelle iniziate da meno di 5 ore. Il file in memoria riceve un nuovo array `fix`
// (stesso oggetto stagione) e chi lo mostra si ridisegna con l'evento 'sl-arch' (useArchFresh): Partite, Tabellone, squadra, giocatore.
const DAY_MS = 864e5;
export const isCurrent = (lid, sk) => {
  const x = RAW.extra && RAW.extra.sk && RAW.extra.sk[String(lid)];
  return x === sk || curSeasonSync(lid) === sk;
};
const stale = (m, now) => !m[6] && !m[8] && Date.parse(m[4]) < now && now - Date.parse(m[4]) < 10 * DAY_MS;
const ROME_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }); // creato una volta: crearlo a ogni partita costava piu' del calcolo
const romeDay = (iso) => ROME_DAY.format(new Date(iso));
const DAYF = new Map();
export const dayFile = (iso) => {
  const hit = lruGet(DAYF, iso);
  if (hit && Date.now() - hit.at < 120000) return hit.p;
  const p = fetch(`${BASE}giorni/${iso}.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // capienza per tutti i giorni che la Home e i controlli dei risultati aprono insieme (con 8 si riscaricavano prima dei 2 minuti)
  lruSet(DAYF, iso, { at: Date.now(), p }, 24);
  return p;
};
const FRESH = new Map(); // `${lid}/${sk}` -> {at, p}
const LIVE_KEYS = new Map(); // stagioni in corso aperte di recente (ricontrollate ogni minuto)
export const archVersion = new Map();
const patch = (m, st, sc, out) => {
  const n = m.slice(0, 9);
  if (st === 'f' && sc) { n[5] = sc; n[6] = 1; n[7] = 1; n[8] = 0; } else if (st === 'c') { n[8] = 1; } else if (st === 'l') { n[7] = 1; } else return null;
  if (out != null) n[9] = out;
  return n;
};
async function freshen(lid, sk, d) {
  const now = Date.now();
  const sus = (d.fix || []).filter((m) => stale(m, now));
  if (!sus.length) return false;
  const P = {};
  const left = () => sus.filter((m) => !P[m[0]] || P[m[0]][6] !== 1);
  // 1) partite_extra.json
  const ex = RAW.extra && RAW.extra.m;
  if (ex) {
    const by = {};
    ex.forEach((x) => { if (String(x[1]) === String(lid)) by[String(x[0])] = x; });
    sus.forEach((m) => { const x = by[String(m[0])]; if (x && x[9] === 'f' && x[7] != null) P[m[0]] = patch(m, 'f', `${x[7]} - ${x[8]}`); });
  }
  // 2) giorni/<data>.json
  let rest = left();
  if (rest.length) {
    const days = [...new Set(rest.map((m) => romeDay(m[4])))].slice(-4);
    const files = await Promise.all(days.map(dayFile));
    const by = {};
    files.forEach((f) => ((f && f.m) || []).forEach((x) => { by[String(x[0])] = x; }));
    rest.forEach((m) => { const x = by[String(m[0])]; if (x) { const n = patch(m, x[8], x[7], x[9]); if (n) P[m[0]] = n; } });
  }
  // 3) /fx per le partite iniziate da meno di 5 ore ancora senza risultato (poche richieste)
  rest = left().filter((m) => now - Date.parse(m[4]) < 5 * 3600e3).slice(0, 8);
  await Promise.all(rest.map((m) => fetch(`${WORKER}/fx?id=${m[0]}`).then((r) => (r.ok ? r.json() : null)).then((x) => {
    if (!x) return;
    const sc = x.sc && x.sc[0] != null ? `${x.sc[0]} - ${x.sc[1]}` : null;
    const n = patch(m, x.fin ? 'f' : x.st ? 'l' : 'n', sc);
    if (n) P[m[0]] = n;
  }).catch(() => null)));
  // 4) il file del giorno non e' stato aggiornato (aggiornamento automatico fermo o FotMob giu'): l'elenco del giorno del worker (diretta.it)
  //    da' stato e risultato con lo stesso id FotMob, anche per le partite finite da piu' di 5 ore (3/12/2026: Hull-Forest "Finita" senza risultato)
  rest = left().filter((m) => now - Date.parse(m[4]) >= 5 * 3600e3);
  if (rest.length) {
    const ds = [...new Set(rest.map((m) => romeDay(m[4])))].slice(-3);
    const fl = await Promise.all(ds.map((dd) => fetch(`${WORKER}/f?date=${String(dd).replace(/-/g, '')}&all=1`).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    const by = {};
    fl.forEach((f) => ((f && f.m) || []).forEach((x) => { by[String(x.id)] = x; }));
    rest.forEach((m) => { const x = by[String(m[0])]; if (x && x.f && x.sc) { const n = patch(m, 'f', x.sc); if (n) P[m[0]] = n; } });
  }
  const ids = Object.keys(P).filter((k) => P[k] && JSON.stringify(P[k]) !== JSON.stringify((d.fix.find((m) => String(m[0]) === k) || [])));
  if (!ids.length) return false;
  d.fix = d.fix.map((m) => P[m[0]] || m);
  const key = `${lid}/${sk}`;
  archVersion.set(key, (archVersion.get(key) || 0) + 1);
  try { window.dispatchEvent(new CustomEvent('sl-arch', { detail: { fm: String(lid), sk } })); } catch (e) { /* ignora */ }
  return true;
}
export const freshSeason = (lid, sk, d) => {
  const key = `${lid}/${sk}`;
  const hit = FRESH.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.p;
  const p = freshen(lid, sk, d).catch(() => false);
  lruSet(FRESH, key, { at: Date.now(), p }, 20);
  lruSet(LIVE_KEYS, key, { lid, sk, d }, 6);
  return p;
};
// al primo arrivo la stagione in corso aspetta l'aggiornamento (al massimo 1,2 s): la lista nasce gia' con i risultati veri
const firstFresh = (lid, sk) => (d) => {
  if (!d || !d.fix || !isCurrent(lid, sk)) return d;
  return Promise.race([freshSeason(lid, sk, d), new Promise((r) => { setTimeout(r, 1200); })]).then(() => d);
};
if (typeof window !== 'undefined') {
  const tick = () => {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() < (globalThis.__resumeUntil || 0)) return;
    LIVE_KEYS.forEach(({ lid, sk, d }) => { freshSeason(lid, sk, d); });
  };
  setInterval(tick, 60000);
  document.addEventListener('visibilitychange', tick);
}
// le statistiche vecchie (v1) erano della stagione sbagliata: si usano solo quelle riscaricate (v2)
// statistiche nascoste ovunque (significato poco chiaro)
const HIDDEN_STAT = /^poss_?won_?att_?3rd/i;
const strip = (o) => { if (o) for (const k of Object.keys(o)) if (HIDDEN_STAT.test(k)) delete o[k]; return o; };
// Classifiche squadra FotMob (arch/<fm>/<stagione>_s.json): alcune voci sono TOTALI della stagione (cartellini, angoli, xG, palle gol,
// tocchi in area, rigori, gol su palla inattiva), le altre gia' medie a partita. Regola fissa: ogni statistica di squadra nell'app e' una
// media a partita, uguale a quella ricavata dalle partite (scheda squadra = Stat. squadre del campionato). I totali si dividono per le
// partite giocate (r[5]); una riga senza partite non si converte e non si mostra. Ordine sempre dal valore piu' alto (FotMob mette i
// "subiti" dal piu' basso: con standingOf la squadra migliore risultava ultima e rossa). La porta inviolata resta un conteggio di partite.
const TEAM_TOTAL_KEYS = new Set(['total_yel_card_team', 'total_red_card_team', 'corner_taken_team', 'big_chance_team', 'big_chance_missed_team', 'touches_in_opp_box_team',
  'expected_goals_team', 'expected_goals_conceded_team', '_xg_diff_team', 'penalty_won_team', 'penalty_conceded_team', '_set_piece_goals_team', '_set_piece_goals_conceded_team']);
const perMatchTeams = (T) => {
  if (!T) return T;
  Object.keys(T).forEach((k) => {
    const l = T[k];
    if (!Array.isArray(l)) return;
    let rows = l;
    if (TEAM_TOTAL_KEYS.has(k)) rows = l.filter((r) => r && r[3] != null && Number(r[5]) > 0).map((r) => [r[0], r[1], r[2], Number(r[3]) / Number(r[5]), ...r.slice(4)]);
    T[k] = [...rows].sort((a, b) => (b[3] == null ? -Infinity : Number(b[3])) - (a[3] == null ? -Infinity : Number(a[3])));
  });
  return T;
};
export const loadSeasonStats = (lid, sk) => archIndex().then(() => json(`arch/${lid}/${sk}_s.json`)).then((d) => {
  if (!d || d.v !== 2) return null;
  strip(d.players); strip(d.teams);
  if (!d.__pm) { d.__pm = true; perMatchTeams(d.teams); }
  const e = IDX && IDX[String(lid)];
  if (!d.__w && isWomenComp(lid, e && e.n)) { d.__w = true; Object.values(d.teams || {}).forEach((l) => (l || []).forEach((r) => { if (r && r[1]) r[1] = womenName(r[1]); })); }
  return d;
});
// Statistiche di PitchAPI/LiveScore: dati di terzi, mai nel repository (e' pubblico) ma su Cloudflare KV (`kvstats.py`, worker `/r?k=idx:ps/...`).
// Si uniscono alle partite dove FotMob non ha `p` (indice `idx:ps/index` = elenco delle stagioni che ce l'hanno: nessuna richiesta inutile).
const kvSlug = (sk) => String(sk).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const kvIndex = () => { if (!cache.has('kv-ps-index')) cache.set('kv-ps-index', fetch(`${WORKER}/r?k=idx:ps/index`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('kv')))).then((a) => new Set(a)).catch(() => { cache.delete('kv-ps-index'); return new Set(); })); return cache.get('kv-ps-index'); };
// coppie di falli (chi commette e chi subisce) con i ruoli dell'app: `falli_coppie.py`
export const loadFalliFile = (lid, sk) => gz(`falli/${lid}/${sk}.json.gz`);
// tiri con posizione da ESPN per le partite dove FotMob non ha la mappa (`tiri_espn.py`): stesso formato di `sx`
export const loadSxeFile = (lid, sk) => gz(`sxe/${lid}/${sk}.json.gz`);
// partite delle fonti terze (PitchAPI/LiveScore) tenute su Cloudflare KV e non nel repository pubblico: si rimettono sopra ai dati del repository
const withKv = async (d, lid, sk, idx) => {
  const k = `${lid}/${kvSlug(sk)}`;
  if (!d || !d.m || !idx.has(k)) return d;
  try {
    const r = await fetch(`${WORKER}/r?k=idx:ps/${k}`);
    const ov = r.ok ? await r.json() : null;
    Object.entries(ov || {}).forEach(([mid, v]) => { const m = d.m[mid] || (d.m[mid] = {});
      // fonti insieme (13/12/2026): una partita con fonte alternativa sottile (ESPN/diretta: pochi dati per giocatore) si completa con le voci di PitchAPI/LiveScore che le mancano, giocatore per giocatore; mai sopra una voce che c'e' gia'
      if (m.p && m.alt && v.p) { const base = { ...m.p }; Object.entries(v.p).forEach(([pid, vp]) => { const cur = base[pid] ? { ...base[pid] } : null; if (!cur) { base[pid] = vp; return; } Object.entries(vp || {}).forEach(([k, x]) => { if (cur[k] == null && typeof x === 'number') cur[k] = x; }); base[pid] = cur; }); m.p = base; }
      if (!m.p && v.p) { const { e: _e, s: _s, sh: _sh, hi: _hi, ...rest } = v; Object.assign(m, rest); } if (!(m.e && m.e.length) && v.e) m.e = v.e; if (!(m.s && Object.keys(m.s).length) && v.s) m.s = v.s; if (v.sh && !m.sh) { m.sh = v.sh; m.hi = v.hi; } });
  } catch (e) { /* senza KV restano i dati di FotMob */ }
  return d;
};
// Partite senza statistiche per giocatore (FotMob non le ha per molti campionati minori: ~15% delle partite) ma con formazioni ed eventi:
// presenza, minuti, gol e assist si ricavano da titolari/panchina, sostituzioni (swap[0] entra, swap[1] esce), rossi e gol (autogol esclusi).
// Cosi' la scheda giocatore (Partite, Statistiche, Hit rate) e la scheda squadra contano le stesse partite (regola fissa, giocatori-dati.md).
const synthP = (d) => {
  if (!d || !d.m) return d;
  Object.values(d.m).forEach((m) => {
    if (!m || (m.p && Object.keys(m.p).length) || !m.h || !m.a || !(m.h.st || []).length || !(m.a.st || []).length) return;
    try {
    const ev = (Array.isArray(m.e) ? m.e : []).filter((e) => e && typeof e.time === 'number'); // eventi di altre fonti: solo quelli con minuto
    let end = 90;
    ev.forEach((e) => { const t = Number(e.time); if (t > end) end = t; }); // il recupero (overloadTime) non conta: i minuti FotMob sono 90 a fine tempo regolare
    const off = {}; const on = {};
    ev.forEach((e) => {
      if (e.type === 'Substitution' && Array.isArray(e.swap) && e.swap.length === 2 && e.swap[0] && e.swap[1] && e.swap[0].id != null && e.swap[1].id != null) { on[String(e.swap[0].id)] = Number(e.time); off[String(e.swap[1].id)] = Number(e.time); }
      else if (e.type === 'Card' && (e.card === 'Red' || e.card === 'YellowRed') && Array.isArray(e.p)) off[String(e.p[0])] = Math.min(off[String(e.p[0])] ?? 999, Number(e.time));
    });
    const p = {};
    const named = {}; // nome -> id, per gli assist (negli eventi c'e' solo il nome)
    [m.h, m.a].forEach((side) => {
      (side.st || []).forEach((r) => { named[String(r[1]).toLowerCase()] = String(r[0]); p[String(r[0])] = { minutes_played: Math.max(1, Math.round((off[String(r[0])] ?? end) - 0)), goals: 0, assists: 0 }; });
      (side.sb || []).forEach((r) => {
        const id = String(r[0]); named[String(r[1]).toLowerCase()] = id;
        if (on[id] == null) return;
        p[id] = { minutes_played: Math.max(1, Math.round((off[id] ?? end) - on[id])), goals: 0, assists: 0 };
      });
    });
    ev.forEach((e) => {
      if (e.type !== 'Goal' || !Array.isArray(e.p) || /own/i.test(e.goalDescription || '')) return;
      const g = p[String(e.p[0])]; if (g) g.goals += 1;
      const nm = String(e.assistStr || '').replace(/^assist by\s+/i, '').trim().toLowerCase();
      if (!nm) return;
      let id = named[nm];
      if (!id) { const c = Object.keys(named).filter((k) => k.endsWith(' ' + nm) || k.includes(nm)); if (c.length === 1) id = named[c[0]]; }
      if (id && p[id]) p[id].assists += 1;
    });
    m.p = p; m.ps = 1;
    } catch (err) { /* partita con dati anomali: resta senza */ }
  });
  return d;
};
export const loadSeasonMatches = (lid, sk) => once(`ps/${lid}/${sk}.gz`, async () => {
  const [d, idx] = await Promise.all([gz(`partite/${lid}/${sk}.json.gz`), kvIndex()]);
  return synthP(await withKv(d, lid, sk, idx));
});
// Stesse partite ridotte ai soli dati dei falli (`partf/`, da falli_stat.py): ~10 volte piu' piccole da scaricare, decomprimere e leggere (nell'app nativa
// gunzip e JSON.parse sono in JavaScript). Con lo stesso KV sopra. Se il file snello manca o non si legge, si usa quello completo come prima.
export const loadSeasonFouls = (lid, sk) => once(`pf/${lid}/${sk}.gz`, async () => {
  const [d, idx] = await Promise.all([gz(`partf/${lid}/${sk}.json.gz`).catch(() => null), kvIndex()]);
  if (!d || !d.m) return loadSeasonMatches(lid, sk);
  return withKv(d, lid, sk, idx);
});

export const teamLogo = (id) => `https://images.fotmob.com/image_resources/logo/teamlogo/${id}.png`;
export { playerFace } from '@/data/faces'; // una sola foto per giocatore (PitchAPI se c'e', altrimenti FotMob)

// "2025-2026" → "2025/26"; "2025-2026 - Clausura" → "2025/26 Clausura"; "2026 - Apertura" → "2026 Apertura"
export const seasonLabel = (sk) => {
  const m = /^(\d{4})-(\d{4})(?: - (.+))?$/.exec(sk || '');
  if (m) return `${m[1]}/${m[2].slice(2)}${m[3] ? ` ${m[3]}` : ''}`;
  const y = /^(\d{4}) - (.+)$/.exec(sk || '');
  return y ? `${y[1]} ${y[2]}` : String(sk || '').replace('-', '/');
};
export const sortSeasons = (list) => [...list].sort((a, b) => String(b).localeCompare(String(a)));

export const STAT_IT = {
  BallPossesion: 'Possesso palla', expected_goals: 'Gol attesi (xG)', total_shots: 'Tiri totali', ShotsOnTarget: 'Tiri in porta', ShotsOffTarget: 'Tiri fuori',
  blocked_shots: 'Tiri bloccati', shots_woodwork: 'Legni', shots_inside_box: 'Tiri in area', shots_outside_box: 'Tiri da fuori area', big_chance: 'Palle gol',
  big_chance_missed_title: 'Palle gol sbagliate', touches_opp_box: 'Tocchi in area avversaria', corners: 'Calci d\'angolo', accurate_passes: 'Passaggi riusciti',
  passes: 'Passaggi', own_half_passes: 'Nella propria metà', opposition_half_passes: 'Nella metà avversaria', long_balls_accurate: 'Lanci lunghi riusciti',
  accurate_crosses: 'Cross riusciti', player_throws: 'Rimesse laterali', Offsides: 'Fuorigioco', 'matchstats.headers.tackles': 'Contrasti', interceptions: 'Intercetti',
  shot_blocks: 'Tiri murati', clearances: 'Respinte', keeper_saves: 'Parate', duel_won: 'Duelli vinti', ground_duels_won: 'Duelli a terra vinti', aerials_won: 'Duelli aerei vinti',
  dribbles_succeeded: 'Dribbling riusciti', yellow_cards: 'Cartellini gialli', red_cards: 'Cartellini rossi', fouls: 'Falli commessi', fouls_suffered: 'Falli subiti', shots: 'Tiri', defense: 'Difesa', duels: 'Duelli', discipline: 'Disciplina',
};
// gruppi di statistiche di squadra, nell'ordine di lettura
export const STAT_GROUPS = [
  ['Principali', ['BallPossesion', 'expected_goals', 'total_shots', 'ShotsOnTarget', 'big_chance', 'big_chance_missed_title', 'corners', 'Offsides', 'fouls', 'fouls_suffered', 'yellow_cards', 'red_cards']],
  ['Tiri', ['ShotsOffTarget', 'blocked_shots', 'shots_woodwork', 'shots_inside_box', 'shots_outside_box']],
  ['Passaggi', ['accurate_passes', 'passes', 'own_half_passes', 'opposition_half_passes', 'long_balls_accurate', 'accurate_crosses', 'touches_opp_box', 'player_throws']],
  ['Difesa', ['matchstats.headers.tackles', 'interceptions', 'shot_blocks', 'clearances', 'keeper_saves']],
  ['Duelli', ['duel_won', 'ground_duels_won', 'aerials_won', 'dribbles_succeeded']],
];

// classifiche stagionali (giocatori / squadre)
export const SEASON_STAT_IT = {
  goals: 'Gol', goal_assist: 'Assist', _goals_and_goal_assist: 'Gol + assist', rating: 'Voto medio', mins_played: 'Minuti giocati', expected_goals: 'Gol attesi (xG)',
  expected_assists: 'Assist attesi (xA)', ontarget_scoring_att: 'Tiri in porta', total_scoring_att: 'Tiri', accurate_pass: 'Passaggi riusciti', big_chance_created: 'Palle gol create',
  total_att_assist: 'Passaggi chiave', accurate_long_balls: 'Lanci lunghi riusciti', won_contest: 'Dribbling riusciti', big_chance_missed: 'Palle gol sbagliate', penalty_won: 'Rigori procurati',
  total_tackle: 'Contrasti', interception: 'Intercetti', effective_clearance: 'Respinte', outfielder_block: 'Tiri murati', ball_recovery: 'Recuperi', penalty_conceded: 'Rigori concessi',
  clean_sheet: 'Porta inviolata', saves: 'Parate', goals_conceded: 'Gol subiti', fouls: 'Falli commessi', yellow_card: 'Cartellini gialli', red_card: 'Cartellini rossi', goals_per_90: 'Gol ogni 90\'',
  expected_goals_per_90: 'xG ogni 90\'', rating_team: 'Voto medio', goals_team_match: 'Gol a partita', goals_conceded_team_match: 'Gol subiti a partita', possession_percentage_team: 'Possesso palla',
  clean_sheet_team: 'Porta inviolata', expected_goals_team: 'Gol attesi (xG)', ontarget_scoring_att_team: 'Tiri in porta', big_chance_team: 'Palle gol', accurate_pass_team: 'Passaggi riusciti',
  accurate_cross_team: 'Cross riusciti', corner_taken_team: 'Calci d\'angolo', total_yel_card_team: 'Cartellini gialli', total_red_card_team: 'Cartellini rossi', fk_foul_lost_team: 'Falli commessi', fk_foul_won_team: 'Falli subiti',
  big_chance_missed_team: 'Palle gol sbagliate', poss_won_att_3rd_team: 'Palloni recuperati nella trequarti', home_attendance_team: 'Spettatori in casa',
  saves_team: 'Parate', total_tackle_team: 'Contrasti', interception_team: 'Intercetti', penalty_won_team: 'Rigori procurati', penalty_conceded_team: 'Rigori concessi',
  total_scoring_att_team: 'Tiri', shots_off_target_team: 'Tiri fuori', shots_outside_box_team: 'Tiri da fuori area', offsides_team: 'Fuorigioco',
  touches_in_opp_box_team: 'Tocchi in area', expected_goals_conceded_team: 'xG subiti', effective_clearance_team: 'Respinte', accurate_long_balls_team: 'Lanci lunghi riusciti',
};
export const PLAYER_STAT_IT = {
  rating_title: 'Voto', minutes_played: 'Minuti', goals: 'Gol', assists: 'Assist', total_shots: 'Tiri', ShotsOnTarget: 'Tiri in porta', ShotsOffTarget: 'Tiri fuori', blocked_shots: 'Tiri bloccati',
  accurate_passes: 'Passaggi riusciti', chances_created: 'Occasioni create', touches: 'Tocchi', fouls: 'Falli commessi', was_fouled: 'Falli subiti', interceptions: 'Intercetti',
  'matchstats.headers.tackles': 'Contrasti', clearances: 'Respinte', recoveries: 'Recuperi', duel_won: 'Duelli vinti', duel_lost: 'Duelli persi', aerials_won: 'Duelli aerei vinti',
  dribbles_succeeded: 'Dribbling riusciti', saves: 'Parate', goals_conceded: 'Gol subiti', dispossessed: 'Palle perse', crosses: 'Cross', passes_into_final_third: 'Passaggi nell\'ultimo terzo',
  shot_blocks: 'Tiri murati', defensive_actions: 'Azioni difensive', touches_opp_box: 'Tocchi in area',
  expected_goals_on_target_faced: 'Gol attesi subiti (xGOT)', errors_led_to_goal: 'Errori che portano a gol', conceded_penalties: 'Rigori concessi', last_man_tackle: 'Ultimo uomo', penalties_won: 'Rigori procurati',
  clearance_off_the_line: 'Salvataggi sulla linea', owngoal: 'Autogol', missed_penalty: 'Rigori sbagliati', saved_penalties: 'Rigori parati', keeper_diving_save: 'Parate in tuffo', saves_inside_box: 'Parate in area',
  keeper_high_claim: 'Uscite alte', keeper_sweeper: 'Uscite basse', expected_assists: 'Assist attesi (xA)', expected_goals: 'Gol attesi (xG)', expected_goals_non_penalty: 'xG senza rigori', ground_duels_won: 'Duelli a terra vinti',
  long_balls_accurate: 'Lanci lunghi riusciti', line_breaking_passes: 'Passaggi che rompono la linea', headed_clearance: 'Respinte di testa', dribbled_past: 'Dribblato', corners: 'Calci d\'angolo', Offsides: 'Fuorigioco',
  big_chance_missed_title: 'Palle gol sbagliate', accurate_crosses: 'Cross riusciti', shots_woodwork: 'Legni colpiti', rating_title: 'Voto medio',
};
export const prettyKey = (k) => String(k).replace(/_t$/, '').replace(/^matchstats\.headers\./, '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

// stagioni passate di un campionato (la piu' recente dell'indice e' quella in corso, mostrata dai dati live)
export const pastSeasons = async (fm) => {
  const idx = await archIndex();
  const e = idx && idx[String(fm)];
  return sortSeasons((e && e.s) || []).slice(1);
};
// Statistiche dei giocatori ricavate dalle partite della stagione (quando le statistiche stagionali ufficiali non ci sono ancora).
// Stessa forma delle statistiche v2: chiave -> [[id, nome, squadra, valore, minuti, partite, ruoli]] in ordine di classifica.
const SKIP_KEY = /_t$|^physical_|^minutes_played$|^goals_prevented$|^xg_and_xa$|^shot_accuracy$|variant$|_team_title$|^player_throws$|^punches$/;
// part: 'tot' | 'home' | 'away' (solo le partite giocate in casa o in trasferta: lato ricavato dalla formazione)
// Minuti giocati ricavati da formazione e cambi (11/12/2026): le partite senza statistiche FotMob (ESPN: gol, tiri, falli ma NESSUN minuto; presenze e gol non
// venivano contati: Cunha 13 presenze/807' e 1 gol invece di 14/876' e 3 gol). Solo se NESSUN giocatore della partita ha i minuti (mai sopra dati veri).
// Titolari: 90' meno l'uscita; subentrati: 90' meno l'ingresso; rosso o secondo giallo: fino al minuto del cartellino. Si aggiunge senza toccare i dati originali.
const MIN_MEMO = new WeakMap();
function withMinutes(m) {
  const P0 = (m && m.p) || {};
  if (!m || !m.h || !m.a || !Array.isArray(m.e) || Object.values(P0).some((v) => v && Number(v.minutes_played) > 0)) return P0;
  if (MIN_MEMO.has(m)) return MIN_MEMO.get(m);
  const on = {}; const off = {};
  const starters = new Set();
  [m.h, m.a].forEach((side) => (side.st || []).forEach((r) => { if (Array.isArray(r) && r[0] != null) starters.add(String(r[0])); }));
  if (starters.size < 14) { MIN_MEMO.set(m, P0); return P0; }
  const end = Math.max(90, ...m.e.map((e) => Number(e && e.time) || 0).filter((t) => t <= 130));
  m.e.forEach((e) => {
    if (!e) return;
    const t = Number(e.time) || 0;
    if (e.type === 'Substitution' && Array.isArray(e.swap) && e.swap.length === 2) { on[String(e.swap[0].id)] = t; off[String(e.swap[1].id)] = t; }
    else if (e.type === 'Card' && (e.card === 'Red' || e.card === 'YellowRed') && Array.isArray(e.p) && e.p[0] != null) off[String(e.p[0])] = Math.min(off[String(e.p[0])] ?? 999, t);
  });
  const P = { ...P0 };
  const ids = new Set([...starters, ...Object.keys(on)]);
  ids.forEach((id) => {
    const from = starters.has(id) ? 0 : on[id];
    const to = off[id] != null ? off[id] : end;
    const mins = Math.max(1, Math.min(end, to) - from);
    P[id] = { ...(P0[id] || {}), minutes_played: mins };
  });
  MIN_MEMO.set(m, P);
  return P;
}
export const statsFromMatches = (lid, sk, part = 'tot') => once(`sfm/${lid}/${sk}/${part}`, async () => {
  const d = await loadSeasonMatches(lid, sk);
  if (!d || !d.m) return null;
  const tot = {};
  const acc = {};
  const who = {}; // id giocatore -> [squadra, nome] dalle formazioni della partita (titolari e panchina)
  const wfZero = {}; // falli subiti: FotMob non scrive lo 0; nelle partite che hanno la voce chi ha giocato senza subire falli conta 0 (cosi' ha la sua media)
  // voci registrate in ogni partita (FotMob non scrive gli zeri): chi ha giocato una partita con la voce e non ce l'ha ha fatto 0.
  // rec[voce] = giocatori con almeno una partita in cui la voce c'era; le voci da portiere valgono solo per i portieri; i cartellini dagli eventi.
  const rec = {};
  const isGk = {};
  const mark = (k, pid) => { (rec[k] = rec[k] || new Set()).add(pid); };
  Object.values(d.m).forEach((m) => {
    const P = withMinutes(m);
    const hasWf = Object.values(P).some((v) => v && typeof v.was_fouled === 'number');
    const keysHere = new Set();
    Object.values(P).forEach((v) => { if (v) Object.keys(v).forEach((k) => { if (typeof v[k] === 'number' && !SKIP_KEY.test(k) && !HIDDEN_STAT.test(k) && k !== 'rating_title') keysHere.add(k); }); });
    [m && m.h, m && m.a].forEach((side) => { if (side) (side.st || []).concat(side.sb || []).forEach((r) => { if (Array.isArray(r) && Number(r[3]) === 11) isGk[String(r[0])] = true; }); });
    Object.entries(P).forEach(([pid, v]) => {
      if (!(Number(v && v.minutes_played) > 0)) return;
      if (GK_KEY.test(Object.keys(v).join(' '))) isGk[pid] = true;
    });
    const homeIds = new Set();
    const awayIds = new Set();
    [[m && m.h, homeIds], [m && m.a, awayIds]].forEach(([side, ids]) => {
      if (!side || !side.id) return;
      Object.values(side).forEach((list) => { if (Array.isArray(list)) list.forEach((r) => { if (Array.isArray(r) && r[0] != null) { who[String(r[0])] = [String(side.id), r[1] || '']; ids.add(String(r[0])); } }); });
    });
    // partite PitchAPI senza formazioni FotMob: nome e squadra dei giocatori in `pn` (id -> [nome, lato, squadra])
    Object.entries((m && m.pn) || {}).forEach(([pid, r]) => { who[pid] = [String(r[2]), r[0] || '']; (r[1] === 'h' ? homeIds : awayIds).add(pid); });
    Object.entries(P).forEach(([pid, v]) => {
      const mins = Number(v.minutes_played) || 0;
      if (!mins) return;
      if ((part === 'home' && !homeIds.has(pid)) || (part === 'away' && !awayIds.has(pid))) return;
      const t = (tot[pid] = tot[pid] || { min: 0, n: 0 });
      t.min += mins;
      t.n += 1;
      if (hasWf) wfZero[pid] = true;
      keysHere.forEach((k) => mark(k, pid));
      if (Array.isArray(m.e)) { mark('yellow_card', pid); mark('red_card', pid); }
      Object.entries(v).forEach(([k, val]) => {
        if (typeof val !== 'number' || SKIP_KEY.test(k) || HIDDEN_STAT.test(k)) return;
        const a = ((acc[k] = acc[k] || {})[pid] = acc[k][pid] || { s: 0, n: 0 });
        a.s += val;
        a.n += 1;
      });
    });
  });
  if (acc.was_fouled) Object.keys(wfZero).forEach((pid) => { if (!acc.was_fouled[pid]) acc.was_fouled[pid] = { s: 0, n: 0 }; });
  const players = {};
  Object.entries(acc).forEach(([k, per]) => {
    const isRating = k === 'rating_title';
    const keepZero = k === 'was_fouled';
    const rows = Object.entries(per)
      .map(([pid, a]) => [pid, (who[pid] || [])[1] || '', (who[pid] || [])[0] || null, isRating ? a.s / a.n : a.s, tot[pid].min, tot[pid].n, null])
      .filter((r) => (isRating ? r[4] >= 90 : keepZero ? r[4] > 0 : r[3] > 0));
    if (rows.length < 3) return;
    rows.sort((x, y) => y[3] - x[3]);
    players[k] = rows;
  });
  // minuti di chiunque abbia giocato (stessa voce delle classifiche ufficiali): anche chi ha tutti i valori a zero ha le sue statistiche
  const mins = Object.entries(tot).map(([pid, t]) => [pid, (who[pid] || [])[1] || '', (who[pid] || [])[0] || null, t.min, t.min, t.n, null]);
  if (mins.length >= 3 && !players.mins_played) players.mins_played = mins.sort((x, y) => y[3] - x[3]);
  Object.keys(rec).forEach((k) => { if (GK_KEY.test(k)) rec[k] = new Set([...rec[k]].filter((pid) => isGk[pid])); });
  return Object.keys(players).length ? { v: 2, players, teams: {}, fromMatches: true, rec } : null;
});
// voci da portiere (partite e classifiche): lo zero vale solo per i portieri
const GK_KEY = /saves|goals_conceded|keeper|punches|player_throws|on_target_faced|goals_prevented|high_claim|clean_sheet|penalty_save|save_percentage/;
// nomi delle classifiche stagionali -> voce nelle partite (per sapere se uno zero e' ricavabile)
const SEASON_TO_MATCH = { total_scoring_att: 'total_shots', ontarget_scoring_att: 'ShotsOnTarget', goal_assist: 'assists', total_att_assist: 'chances_created', accurate_pass: 'accurate_passes', interception: 'interceptions', ball_recovery: 'recoveries', total_tackle: 'matchstats.headers.tackles', effective_clearance: 'clearances', outfielder_block: 'shot_blocks', won_contest: 'dribbles_succeeded', accurate_long_balls: 'long_balls_accurate', big_chance_missed: 'big_chance_missed_title', penalty_conceded: 'conceded_penalties', penalty_won: 'penalties_won', penalty_save: 'saved_penalties', total_high_claim: 'keeper_high_claim', total_keeper_sweeper: 'keeper_sweeper', expected_goalsontarget: 'expected_goals_on_target_variant' };
// il giocatore ha 0 su questa voce (dato ricavabile: ha giocato partite in cui la voce era registrata, e non ce l'ha)? Senza dati: false, la voce non si mostra.
export const zeroFor = (st, k, pid) => {
  if (pid == null) return false;
  const set = recSet(st, k);
  return !!(set && set.has(String(pid)));
};
// giocatori con il dato ricavabile su una voce (hanno giocato partite in cui era registrata), o null
const recSet = (st, k) => {
  const rec = st && st.rec;
  if (!rec || k === 'was_fouled' || k === 'mins_played' || k.startsWith('_') || /rating|percentage|accuracy/.test(k)) return null;
  const base = k.replace(/_per_90$/, '');
  return rec[SEASON_TO_MATCH[base] || base] || rec[base] || null;
};
// media del campionato su una voce CONTANDO GLI ZERI: le classifiche hanno solo chi supera 0 (la media dei rossi veniva 1).
// Somma dei valori della lista diviso tutti i giocatori sopra la stessa soglia di minuti della lista che hanno il dato (lista + zeri).
// Senza dati per contare gli zeri: null (resta la media della lista).
export const poolAvg = (st, k, list, selfId) => {
  const set = recSet(st, k);
  const mins = st && st.players && st.players.mins_played;
  if (!set || !mins || !list || !list.length) return null;
  const others = list.filter((r) => String(r[0]) !== String(selfId));
  const thr = others.length ? Math.min(...others.map((r) => Number(r[4]) || 0)) : 0;
  const ids = new Set(list.map((r) => String(r[0])));
  let n = ids.size;
  mins.forEach((r) => { const id = String(r[0]); if (!ids.has(id) && set.has(id) && Number(r[3]) >= thr && id !== String(selfId)) n += 1; });
  const sum = list.reduce((a, r) => a + (Number(r[3]) || 0), 0);
  return n ? sum / n : null;
};
// statistiche squadre di una stagione: quelle ufficiali se ci sono, altrimenti le medie a partita dalle partite archiviate
// (stagione in corso dei campionati aggiunti: il file ufficiale esiste ma e' ancora vuoto)
// Regola fissa (stessi numeri ovunque): dove ci sono le statistiche delle partite, le voci di squadra si calcolano da li', come Stat. squadre
// del campionato e come Casa/Trasferta; le classifiche FotMob restano solo per le voci che le partite non hanno (voto, xG subiti, porta
// inviolata, rigori...). Le classifiche stagionali FotMob contano anche partite senza statistiche e cartellini fuori dal campo (Boca 2021-22:
// 28 gialli contro 17): la scheda squadra non mostrava gli stessi numeri del campionato.
// FotMob non da' i falli subiti delle squadre (fk_foul_lost_team sono i falli COMMESSI): si prendono dalle partite (falli dell'avversario).
const MATCH_FOR_TEAM_KEY = {
  total_yel_card_team: 'yellow_cards', total_red_card_team: 'red_cards', fk_foul_lost_team: 'fouls', fk_foul_won_team: 'fouls_suffered', corner_taken_team: 'corners',
  expected_goals_team: 'expected_goals', ontarget_scoring_att_team: 'ShotsOnTarget', big_chance_team: 'big_chance', big_chance_missed_team: 'big_chance_missed_title',
  accurate_long_balls_team: 'long_balls_accurate', accurate_cross_team: 'accurate_crosses', touches_in_opp_box_team: 'touches_opp_box', interception_team: 'interceptions',
  total_tackle_team: 'matchstats.headers.tackles', effective_clearance_team: 'clearances', saves_team: 'keeper_saves', possession_percentage_team: 'BallPossesion',
};
const MATCH_EXTRA_TEAM_KEY = { total_scoring_att_team: 'total_shots', shots_off_target_team: 'ShotsOffTarget', shots_outside_box_team: 'shots_outside_box', offsides_team: 'Offsides' };
export const loadTeamStats = (lid, sk) => once(`lts/${lid}/${sk}`, async () => {
  const st = await loadSeasonStats(lid, sk);
  if (st && st.teams && Object.keys(st.teams).length) {
    const fromM = await teamPartStats(lid, sk, 'tot').catch(() => null);
    const M = fromM && fromM.teams;
    if (!M) return st;
    const teams = { ...st.teams };
    Object.entries(MATCH_FOR_TEAM_KEY).forEach(([k, mk]) => { if (M[mk]) teams[k] = M[mk]; });
    // voci che le classifiche FotMob non hanno (tiri, tiri fuori, da fuori area, fuorigioco): dalle partite, cosi' il tabellone
    // ha le stesse voci dei top campionati (nazionali e qualificazioni comprese). Mai al posto di una voce che FotMob ha gia'.
    const extra = {};
    Object.entries(MATCH_EXTRA_TEAM_KEY).forEach(([k, mk]) => { if (!teams[k] && M[mk]) extra[k] = M[mk]; });
    if (!Object.keys(extra).length) return { ...st, teams };
    // le voci nuove si mettono accanto a quelle gemelle (Tiri prima di Tiri in porta, ecc.), non in fondo
    const BEFORE = { ontarget_scoring_att_team: ['total_scoring_att_team'] };
    const AFTER = { ontarget_scoring_att_team: ['shots_off_target_team', 'shots_outside_box_team'] };
    const out = {}; const put = (k) => { if (extra[k] && !out[k]) out[k] = extra[k]; };
    Object.keys(teams).forEach((k) => { (BEFORE[k] || []).forEach(put); out[k] = teams[k]; (AFTER[k] || []).forEach(put); });
    Object.keys(extra).forEach(put);
    return { ...st, teams: out };
  }
  return teamPartStats(lid, sk, 'tot');
});
// stesse statistiche ma per un giocatore preciso: se non e' nelle classifiche ufficiali (hanno solo i primi di ogni voce) si usano quelle calcolate dalle partite
const MERGED = new Map();
// nomi delle voci nelle partite -> nomi delle classifiche stagionali (le due fonti FotMob usano chiavi diverse)
const MATCH_TO_SEASON = { total_shots: 'total_scoring_att', ShotsOnTarget: 'ontarget_scoring_att', assists: 'goal_assist', chances_created: 'total_att_assist', accurate_passes: 'accurate_pass', interceptions: 'interception', recoveries: 'ball_recovery' };
// Classifica ufficiale rimasta indietro (FotMob la aggiorna con ritardo: Hajrizi 1 presenza e 90' contro 3 partite e 252' nelle partite FotMob; nel controllo
// `tools/controllo_stats_vs_partite.py` 26.885 righe giocatore-stagione, 16.000 solo nel 2026-27). REGOLA FISSA: se le partite archiviate di un giocatore sono PIU'
// di quelle della classifica (presenze, oppure minuti oltre 30' di scarto), TUTTE le sue voci vengono dalle partite (un'unica fonte, mai mezze classifiche e mezze
// partite) e le liste si riordinano. Se la classifica ne ha di piu' (partite mancanti nel file, es. preliminari) resta la classifica.
const STALE_FIX = new Map();
function fixStale(ck, st, fm, det) {
  const hit = lruGet(STALE_FIX, ck);
  if (hit) return hit;
  const off = new Map();
  Object.keys(st.players).forEach((k) => {
    if (k.startsWith('_')) return;
    (st.players[k] || []).forEach((r) => {
      const n = Number(r[5]) || 0; const m = Number(r[4]) || 0; const o = off.get(String(r[0]));
      if (!o) off.set(String(r[0]), { n, min: m }); else { o.n = Math.max(o.n, n); o.min = Math.max(o.min, m); }
    });
  });
  const ids = new Set();
  ((fm.players && fm.players.mins_played) || []).forEach((r) => { const o = off.get(String(r[0])); if (o && ((Number(r[5]) || 0) > o.n || (Number(r[4]) || 0) > o.min + 30)) ids.add(String(r[0])); });
  let out = st;
  if (ids.size) {
    const fmBy = {};
    Object.keys(fm.players).forEach((mk) => { const k = MATCH_TO_SEASON[mk] || mk; if (!fmBy[k]) fmBy[k] = fm.players[mk]; });
    const players = {};
    Object.keys(st.players).forEach((k) => {
      if (k.startsWith('_') || !(st.players[k] || []).some((r) => ids.has(String(r[0])))) { players[k] = st.players[k]; return; }
      const list = st.players[k].filter((r) => !ids.has(String(r[0])));
      (fmBy[k] || []).forEach((r0) => {
        if (!ids.has(String(r0[0]))) return;
        let mine = r0;
        if (OFFICIAL_P90.has(k)) {
          if (!(Number(r0[4]) > 0)) return;
          mine = [r0[0], r0[1], r0[2], (Number(r0[3]) * 90) / r0[4], r0[4], r0[5], r0[6]];
        }
        let i = list.findIndex((r) => r[3] < mine[3]);
        if (i < 0) i = list.length;
        list.splice(i, 0, mine);
      });
      players[k] = list;
    });
    // cartellini: nelle partite stanno solo negli eventi (giallo = Yellow; rosso = Red + YellowRed, verificato sulle classifiche ufficiali di tre campionati)
    const cards = { yellow_card: {}, red_card: {} };
    Object.values((det && det.m) || {}).forEach((m) => (m && m.e ? m.e : []).forEach((e) => {
      const pid = e && e.type === 'Card' && Array.isArray(e.p) ? String(e.p[0]) : null;
      if (!pid || !ids.has(pid)) return;
      if (e.card === 'Yellow') cards.yellow_card[pid] = (cards.yellow_card[pid] || 0) + 1;
      else if (e.card === 'Red' || e.card === 'YellowRed') cards.red_card[pid] = (cards.red_card[pid] || 0) + 1;
    }));
    const base = (pid) => ((fm.players.mins_played || []).find((r) => String(r[0]) === pid)) || null;
    Object.keys(cards).forEach((k) => {
      if (!players[k]) return;
      const list = [...players[k]];
      Object.keys(cards[k]).forEach((pid) => {
        const b = base(pid); if (!b) return;
        const mine = [b[0], b[1], b[2], cards[k][pid], b[4], b[5], null];
        let i = list.findIndex((r) => r[3] < mine[3]);
        if (i < 0) i = list.length;
        list.splice(i, 0, mine);
      });
      players[k] = list;
    });
    out = { ...st, players, filled: true, rec: fm.rec };
  }
  lruSet(STALE_FIX, ck, out, 12);
  return out;
}
const loadPlayerStatsFor0 = async (lid, sk, pid) => {
  const st0 = await loadPlayerStats(lid, sk);
  const rowOf = (s, k) => ((s && s.players && s.players[k]) || []).find((r) => String(r[0]) === String(pid)) || null;
  const has = (s) => !!(s && s.players && Object.keys(s.players).some((k) => !k.startsWith('_') && rowOf(s, k)));
  const official = !!(st0 && !st0.fromMatches);
  if (!official) return st0;
  const fm = await statsFromMatches(lid, sk).catch(() => null);
  if (!has(fm)) return st0;
  const st = fixStale(`${lid}|${sk}`, st0, fm, await loadSeasonMatches(lid, sk).catch(() => null));
  if (!has(st)) return fm;
  // Gerarchia dei dati (regola fissa): 1) classifiche ufficiali FotMob; 2) quando la classifica ufficiale non ha il giocatore su una voce (le classifiche hanno
  // solo chi supera una soglia: es. Diarra in Champions con 56' non era nei tiri) la voce si completa con la somma delle sue partite FotMob; 3) fonti esterne (vedi CLAUDE.md)
  // Nelle voci ufficiali "ogni 90'" (OFFICIAL_P90) la riga aggiunta va convertita ogni 90': prima entrava il TOTALE (Spalt: 6 falli in 3. Liga al posto di 1,87/90)
  const ck = `${lid}|${sk}|${pid}`;
  const hit = lruGet(MERGED, ck);
  if (hit) return hit;
  const players = { ...st.players };
  Object.keys(fm.players).forEach((mk) => {
    const k = MATCH_TO_SEASON[mk] || mk;
    if (k.startsWith('_') || !st.players[k] || rowOf(st, k)) return;
    let mine = rowOf(fm, mk);
    if (!mine) return;
    if (OFFICIAL_P90.has(k)) {
      if (!(Number(mine[4]) > 0)) return;
      mine = [mine[0], mine[1], mine[2], (Number(mine[3]) * 90) / mine[4], mine[4], mine[5], mine[6]];
    }
    const list = [...players[k]];
    let i = list.findIndex((r) => r[3] < mine[3]);
    if (i < 0) i = list.length;
    list.splice(i, 0, mine);
    players[k] = list;
  });
  // voci "ogni 90'" (gol, xG...) senza la riga del giocatore (sotto la soglia della classifica ufficiale): si ricavano dalla voce totale e dai suoi minuti,
  // mai 0,00 al posto del valore vero (22/11/2026: Koné 1 gol in 389' mostrava "Gol ogni 90' 0,00")
  Object.keys(players).forEach((k) => {
    if (!/_per_90$/.test(k)) return;
    const pick = (lst) => (lst || []).find((r) => String(r[0]) === String(pid));
    if (pick(players[k])) return;
    const base = pick(players[k.replace(/_per_90$/, '')]);
    if (!base || !(Number(base[4]) > 0)) return;
    const mine = [base[0], base[1], base[2], (Number(base[3]) * 90) / Number(base[4]), base[4], base[5], base[6]];
    const list = [...players[k]];
    let i = list.findIndex((r) => r[3] < mine[3]);
    if (i < 0) i = list.length;
    list.splice(i, 0, mine);
    players[k] = list;
  });
  const out = { ...st, players, filled: true, rec: fm.rec };
  lruSet(MERGED, ck, out, 40);
  return out;
};
// Voci che nella scheda giocatore sono SEMPRE medie ogni 90' (come FotMob): quelle ufficiali gia' ogni 90' e, per le statistiche sommate
// dalle partite, ogni voce di conteggio tranne gli eventi rari che restano totali (gol, assist, xG, cartellini, rigori...).
const TOTAL_KEY = /^_|^(goals|assists|goal_assist|chances_created|total_att_assist|clean_sheet|mins_played|minutes_played|owngoal|errors_led_to_goal|clearance_off_the_line|last_man_tackle|shots_woodwork|missed_penalty|saved_penalties|penalties_won|penalty_won|penalty_conceded|conceded_penalties|yellow_card|red_card)$|^expected_|^big_chance|rating|percentage|accuracy|per_90/;
// valore di una riga sempre ogni 90' o totale, qualunque sia la fonte (ufficiale ogni 90' o somma delle partite)
const isP90Row = (st, k) => !!(st && !st.fromMatches && (OFFICIAL_P90.has(k) || (k === 'was_fouled' && st.filledFouled)));
export const statTotal = (st, k, r) => (r ? (isP90Row(st, k) ? Math.round((Number(r[3]) * Number(r[4] || 0)) / 90) : Number(r[3]) || 0) : 0);
export const playerStatIsP90 = (st, k) => isP90Row(st, k) || (!!st && !!st.fromMatches && !TOTAL_KEY.test(k));
// liste per la scheda Statistiche del giocatore: voci di conteggio sommate dalle partite convertite ogni 90' e ordinate; nella classifica
// (posizione, media del campionato) entrano i giocatori con almeno 180' (o 45' a inizio stagione) piu' il giocatore stesso
export const playerViewLists = (st, pid) => {
  const P = (st && st.players) || {};
  if (!st || !st.fromMatches) return P;
  const out = {};
  Object.keys(P).forEach((k) => {
    if (!playerStatIsP90(st, k)) { out[k] = P[k]; return; }
    const conv = (P[k] || []).filter((r) => Number(r[4]) > 0).map((r) => [r[0], r[1], r[2], (Number(r[3]) * 90) / r[4], r[4], r[5], r[6]]);
    const me = (r) => String(r[0]) === String(pid);
    let list = conv.filter((r) => isQualified(r[4], r[5]) || me(r));
    if (list.length < 8) list = conv.filter((r) => Number(r[4]) >= 45 || me(r));
    list.sort((x, y) => y[3] - x[3]);
    // il giocatore non qualificato resta nella lista (il suo valore si vede) ma senza posizione in classifica
    const mine = conv.find(me);
    if (mine && !isQualified(mine[4], mine[5])) list.nc = true;
    out[k] = list;
  });
  return out;
};
// Falli subiti ogni 90': le classifiche stagionali FotMob non hanno la voce, i dati di ogni partita FotMob si'. Si somma dalle partite (stessa soglia dei 180' delle classifiche),
// cosi' Disciplina ha i falli subiti con barra, media e posizione come i falli commessi, per ogni giocatore e competizione. Una voce ufficiale, se arrivasse, ha la precedenza.
const fouledList = (lid, sk) => once(`wf/${lid}/${sk}`, async () => {
  const fm = await statsFromMatches(lid, sk);
  const L = fm && fm.players && fm.players.was_fouled;
  if (!L) return null;
  const conv = L.filter((r) => Number(r[4]) > 0).map((r) => [r[0], r[1], r[2], (Number(r[3]) * 90) / r[4], r[4], r[5], null]).sort((x, y) => y[3] - x[3]);
  // classifica e media: chi ha almeno 180' (a inizio stagione 45', come playerViewLists)
  let rows = conv.filter((r) => isQualified(r[4], r[5]));
  if (rows.length < 8) rows = conv.filter((r) => Number(r[4]) >= 45);
  return rows.length >= 3 ? { rows, all: conv } : null;
});
export const loadPlayerStatsFor = async (lid, sk, pid) => {
  const st = await loadPlayerStatsFor0(lid, sk, pid);
  if (!st || !st.players || st.fromMatches || st.players.was_fouled) return st;
  const wf = await fouledList(lid, sk).catch(() => null);
  if (!wf) return st;
  // il giocatore stesso c'e' sempre, anche sotto la soglia dei minuti (Spalt: 56', 3 falli subiti, prima non aveva la voce)
  let list = wf.rows;
  if (pid != null && !list.some((r) => String(r[0]) === String(pid))) {
    const me = wf.all.find((r) => String(r[0]) === String(pid));
    if (me) list = [...list, me].sort((x, y) => y[3] - x[3]);
  }
  return { ...st, players: { ...st.players, was_fouled: list }, filledFouled: true };
};
// presenze, minuti, gol, assist e voto di un giocatore in una stagione e competizione: un solo calcolo per Profilo e Statistiche
export const playerSeasonLine = async (lid, sk, pid) => {
  const st = await loadPlayerStatsFor(lid, sk, pid);
  const P = st && st.players;
  if (!P) return null;
  const mine = (k) => (P[k] || []).find((r) => String(r[0]) === String(pid)) || null;
  const anyKey = Object.keys(P).find((k) => !k.startsWith('_') && mine(k));
  if (!anyKey) return null;
  const me = mine('mins_played') || mine(anyKey);
  const val = (...ks) => { for (const k of ks) { const r = mine(k); if (r) return r[3]; } return null; };
  return { appearances: me[5] || 0, minutes: me[4] || 0, goals: val('goals') || 0, assists: val('goal_assist', 'assists') || 0, rating: val('rating', 'rating_title') };
};
// statistiche giocatori di una stagione: quelle ufficiali se ci sono, altrimenti quelle calcolate dalle partite
export const loadPlayerStats = async (lid, sk) => {
  const st = await loadSeasonStats(lid, sk);
  if (st && st.players && Object.keys(st.players).length) return st;
  return statsFromMatches(lid, sk);
};
// classifiche giocatori di una competizione: quelle ufficiali FotMob hanno solo chi supera una soglia su ogni voce (in 47 competizioni
// mancavano 831 giocatori con almeno 180', es. Serie C 263): ogni voce si completa con chi manca, sommando le sue partite (stessa
// gerarchia di loadPlayerStatsFor, per tutti i giocatori)
const LEAGUE_P = new Map();
// voci ufficiali gia' "ogni 90'" (P90_OFFICIAL in ArchiveLeague.jsx): i totali li calcola il pannello dalle partite, qui non si aggiungono
const OFFICIAL_P90 = new Set(['fouls', 'total_scoring_att', 'ontarget_scoring_att', 'accurate_pass', 'accurate_long_balls', 'lbp_total', 'won_contest',
  'defensive_contributions', 'total_tackle', 'interception', 'effective_clearance', 'outfielder_block', 'ball_recovery', 'saves', 'goals_conceded',
  'total_high_claim', 'total_keeper_sweeper', 'poss_won_att_3rd']);
export const loadLeaguePlayerStats = async (lid, sk) => {
  const st0 = await loadPlayerStats(lid, sk);
  if (!st0 || st0.fromMatches || !st0.players) return st0;
  const ck = `${lid}|${sk}`;
  const hit = lruGet(LEAGUE_P, ck);
  if (hit) return hit;
  const fm = await statsFromMatches(lid, sk).catch(() => null);
  if (!fm || !fm.players) return st0;
  const st = fixStale(ck, st0, fm, await loadSeasonMatches(lid, sk).catch(() => null));
  const players = { ...st.players };
  Object.keys(fm.players).forEach((mk) => {
    const k = MATCH_TO_SEASON[mk] || mk;
    if (k.startsWith('_') || !players[k]) return;
    const have = new Set(players[k].map((r) => String(r[0])));
    const add = fm.players[mk].filter((r) => !have.has(String(r[0])));
    if (!add.length) return;
    // valori per partita (voto) o rapporti non si sommano: si completano solo le voci di conteggio come quelle dell'archivio
    if (k === 'rating' || /per_90|percentage|accuracy/.test(k) || OFFICIAL_P90.has(k)) return;
    players[k] = [...players[k], ...add].sort((x, y) => y[3] - x[3]);
  });
  const out = { ...st, players, filled: true, rec: fm.rec };
  lruSet(LEAGUE_P, ck, out, 12);
  return out;
};
// statistiche giocatori per il pannello di una squadra: le classifiche ufficiali hanno solo i primi di ogni voce (una squadra piccola puo' non esserci
// o avere pochi nomi), quindi sotto 11 giocatori si guardano anche quelle calcolate dalle partite e vale la fonte con piu' giocatori della squadra
export const loadTeamPlayerStats = async (lid, sk, tid) => {
  const count = (s) => { const ids = new Set(); Object.entries((s && s.players) || {}).forEach(([k, l]) => { if (!k.startsWith('_')) (l || []).forEach((r) => { if (String(r[2]) === String(tid)) ids.add(String(r[0])); }); }); return ids.size; };
  const st = await loadSeasonStats(lid, sk).catch(() => null);
  const n = count(st);
  // le partite della stagione servono comunque al pannello (totali, casa/trasferta): stessa lettura in cache, nessun caricamento in piu'
  const fm = await statsFromMatches(lid, sk).catch(() => null);
  if (n >= 11) {
    // classifica ufficiale rimasta indietro: stessi numeri della scheda giocatore (`fixStale`, regola fissa)
    if (!fm || !fm.players || !st || !st.players) return st;
    return fixStale(`${lid}|${sk}`, st, fm, await loadSeasonMatches(lid, sk).catch(() => null));
  }
  return count(fm) > n ? fm : st;
};
// campionati con storico completo; gli altri hanno statistiche solo dal 2020
const TOP20 = new Set([47, 87, 55, 54, 53, 57, 61, 48, 86, 146, 71, 40, 64, 268, 112, 130, 230, 38, 59, 135, 42, 73, 10216]);
export const noStats = (fm, sk) => !TOP20.has(Number(fm)) && Number(String(sk).slice(0, 4)) < 2020;
// Arbitri di un campionato: per tutte le stagioni solo top 5 e coppe europee; per gli altri solo la stagione in corso
const REFS_ALL = new Set([55, 47, 87, 54, 53, 42, 73, 10216]);
export const refsAllSeasons = (fm) => REFS_ALL.has(Number(fm));
// La scheda Arbitri del campionato c'e' solo per i top campionati (i 9 in alto nella Home), le coppe europee e le competizioni
// internazionali (paese "INT" nell'indice); per tutte le altre niente scheda. Nome e medie dell'arbitro in partita restano ovunque.
const REFS_TAB = new Set([55, 47, 87, 54, 53, 40, 57, 61, 71, 42, 73, 10216]);
export const refsAllowed = (fm) => REFS_TAB.has(Number(fm)) || !!(IDX && IDX[String(fm)] && IDX[String(fm)].c === 'INT');
// stagione piu' recente dell'indice (quella in corso)
export const currentSeason = async (fm) => {
  const idx = await archIndex();
  const e = idx && idx[String(fm)];
  return e && e.s && e.s.length ? sortSeasons(e.s)[0] : null;
};
// una stagione con calendario o classifica (le stagioni vuote non si mostrano: regola "niente non disponibile")
export const hasSeasonData = (d) => !!(d && ((d.fix && d.fix.length) || d.table || (d.groups && d.groups.length)));
// competizione dell'archivio: la scheda parte dalla stagione piu' recente CON dati; {sk, empty: stagioni vuote da togliere dalla tendina}
export const firstSeasonWithData = async (fm, list) => {
  const empty = [];
  for (const sk of list.slice(0, 4)) {
    const d = await loadSeason(fm, sk).catch(() => null);
    if (hasSeasonData(d)) return { sk, empty };
    empty.push(sk);
  }
  return { sk: null, empty };
};
// stagioni passate in cui la squadra ha davvero giocato quella competizione
export const teamSeasons = async (fm, name) => {
  const list = await pastSeasons(fm);
  const hit = await Promise.all(list.map((sk) => loadSeason(fm, sk).then((s) => (s && s.teams && teamIdByName(s.teams, name) ? sk : null)).catch(() => null)));
  return hit.filter(Boolean);
};
// stagioni passate in cui il giocatore (id FotMob) ha giocato quella competizione: dall'indice giocatori (pidx), che comprende anche
// chi non e' nelle classifiche ufficiali (si ricava dalle partite archiviate)
const PSH = {};
const pshard = (n) => { if (!PSH[n]) PSH[n] = fetch(`${BASE}pidx/${n}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})); return PSH[n]; };
export const playerSeasons = async (fm, pid) => {
  const [d, past] = await Promise.all([pshard(Number(pid) % 100), pastSeasons(fm)]);
  const e = d[String(pid)];
  const mine = new Set(e ? e.slice(1).filter((r) => String(r[0]) === String(fm)).map((r) => r[1]) : []);
  return sortSeasons(past.filter((s) => mine.has(s)));
};
import { norm, acr, sameSquad } from './teamMatch';
import { teamByName } from './teams';
const fmOfTeam = (t) => { if (!t) return null; if (t.fmId) return String(t.fmId); const m = /teamlogo\/(\d+)\.png/.exec(String(t.crest || '')); return m ? m[1] : null; };
// id FotMob di una squadra dentro i dati di una stagione, dal nome: prima uguale, poi sigla, poi nome contenuto (mai due squadre diverse che si somigliano)
export const teamIdByName = (teams, name) => {
  const n = norm(name);
  if (!n || !teams) return null;
  // prima l'id FotMob della squadra dell'app (nomi diversi tra fonti: "Sheffield United" e "Sheff Utd")
  const f = fmOfTeam(teamByName(name));
  if (f && teams[f] && sameSquad(teams[f], name)) return f;
  const ent = Object.entries(teams).filter(([, v]) => sameSquad(v, name)); // mai la prima squadra al posto della B (o viceversa)
  let hit = ent.find(([, v]) => norm(v) === n);
  if (!hit) { const a = acr(name); hit = ent.find(([, v]) => { const m = norm(v); return m === a || (a.length >= 3 && acr(v) === n); }); }
  if (!hit) {
    const cand = ent.filter(([, v]) => { const m = norm(v); return m && m.length >= 4 && n.length >= 4 && (m.includes(n) || n.includes(m)); });
    if (cand.length === 1) hit = cand[0];
  }
  return hit ? hit[0] : null;
};

// Statistiche di squadra di una stagione calcolate partita per partita (media a partita, in casa o in trasferta):
// stessa forma delle statistiche stagionali: chiave -> [[null, nome, id squadra, valore, 0, partite]] in ordine di classifica.
const NUMV = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const TEAM_PART_KEYS = ['BallPossesion', 'expected_goals', 'total_shots', 'ShotsOnTarget', 'ShotsOffTarget', 'blocked_shots', 'shots_woodwork', 'shots_inside_box', 'shots_outside_box', 'big_chance', 'big_chance_missed_title',
  'touches_opp_box', 'corners', 'passes', 'accurate_passes', 'own_half_passes', 'opposition_half_passes', 'long_balls_accurate', 'accurate_crosses', 'player_throws', 'Offsides', 'matchstats.headers.tackles', 'interceptions',
  'shot_blocks', 'clearances', 'keeper_saves', 'duel_won', 'ground_duels_won', 'aerials_won', 'dribbles_succeeded', 'yellow_cards', 'red_cards', 'fouls', 'fouls_suffered'];
// conc = true: statistiche SUBITE (valore dell'avversario nella stessa partita) per il tasto VS; chiavi `<k>_conceded`, falli = `fouls_suffered`, gol subiti = `goals_conceded`
const CONC_KEYS = ['expected_goals', 'total_shots', 'ShotsOnTarget', 'ShotsOffTarget', 'shots_inside_box', 'shots_outside_box', 'big_chance', 'corners', 'fouls'];
export const teamPartStats = (lid, sk, part, conc = false) => once(`tps/${lid}/${sk}/${part}${conc ? '/c' : ''}`, async () => {
  const d = await loadSeasonMatches(lid, sk);
  if (!d || !d.m) return null;
  const season = await loadSeason(lid, sk);
  const names = (season && season.teams) || {};
  const acc = {};
  // squadre e stato dal calendario della stagione (come Stat. squadre del campionato): anche le partite con statistiche ma senza formazioni
  const fx = {};
  ((season && season.fix) || []).forEach((f) => { fx[String(f[0])] = f; });
  const hasFix = Object.keys(fx).length > 0;
  Object.entries(d.m).forEach(([mid, m]) => {
    if (!m || !m.s) return;
    const f = fx[mid];
    if (hasFix && !f) return; // partita fuori dal calendario di questa stagione: non conta (nemmeno in Stat. squadre)
    if (f && (!f[6] || f[8])) return;
    const hid = f ? f[2] : m.h && m.h.id;
    const aid = f ? f[3] : m.a && m.a.id;
    if (hid == null || aid == null) return;
    [[0, hid, 'home'], [1, aid, 'away']].forEach(([side, tid, where]) => {
      if (part === 'home' && where !== 'home') return;
      if (part === 'away' && where !== 'away') return;
      (conc ? CONC_KEYS : TEAM_PART_KEYS).forEach((k) => {
        // falli subiti: i falli commessi dall'avversario nella stessa partita
        const arr = k === 'fouls_suffered' ? m.s.fouls : m.s[k];
        const v = arr ? NUMV(arr[conc || k === 'fouls_suffered' ? 1 - side : side]) : null;
        if (v === null) return;
        const ok = conc ? (k === 'fouls' ? 'fouls_suffered' : `${k}_conceded`) : k;
        const a = ((acc[ok] = acc[ok] || {})[tid] = acc[ok][tid] || { s: 0, n: 0 });
        a.s += v; a.n += 1;
      });
    });
  });
  if (conc) {
    // gol subiti: dal calendario (tutte le partite giocate, anche senza statistiche)
    Object.values(fx).forEach((f) => {
      const sc = String(f[5] || '').match(/(\d+)\s*-\s*(\d+)/);
      if (!f[6] || f[8] || !sc) return;
      [[f[2], +sc[2], 'home'], [f[3], +sc[1], 'away']].forEach(([tid, g, where]) => {
        if ((part === 'home' && where !== 'home') || (part === 'away' && where !== 'away')) return;
        const a = ((acc.goals_conceded = acc.goals_conceded || {})[tid] = acc.goals_conceded[tid] || { s: 0, n: 0 });
        a.s += g; a.n += 1;
      });
    });
  }
  const teams = {};
  Object.entries(acc).forEach(([k, per]) => {
    const rows = Object.entries(per).filter(([, a]) => a.n > 0).map(([tid, a]) => [null, names[tid] || '', Number(tid), a.s / a.n, 0, a.n]);
    if (rows.length < 3) return;
    rows.sort((x, y) => y[3] - x[3]);
    teams[k] = rows;
  });
  return Object.keys(teams).length ? { v: 2, teams, players: {}, fromMatches: true } : null;
});
