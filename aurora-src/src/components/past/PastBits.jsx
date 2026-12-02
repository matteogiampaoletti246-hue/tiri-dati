import { useEffect, useRef, useState } from 'react';
import { useNavigationType } from 'react-router-dom';
import useAsync from '@/hooks/useAsync';
import { pastSeasons, teamSeasons, playerSeasons, loadSeason, teamIdByName, sortSeasons, FM_ID, archIndex, curSeasonSync } from '@/data/archive';
import { teamHistory, teamPlayerHistory } from '@/data/teamIndex';
import { leagueById } from '@/data/leagues';
import { RAW } from '@/data/load';
import { bandColor } from '@/components/player/playerCalc';

// stagione/scheda richiesta da un collegamento dello storico: la scheda unica si apre gia' li'
export const NAV = { fm: null, sk: null, tab: null };
// la stagione richiesta da un collegamento vale una sola volta: le schede aperte dopo non la ereditano
export const initSeason = (fm) => {
  if (NAV.sk && String(NAV.fm) === String(fm)) { const v = NAV.sk; NAV.sk = null; NAV.fm = null; return v; }
  return 'cur';
};

export const CARD = { backgroundColor: 'var(--panel-solid, rgba(255,255,255,.04))', border: '1px solid var(--hair-2)', borderRadius: 18 };
export const LBL = { fontSize: 9.5, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--ink-3)' };
export const NEG_RE = /conceded|card|^fouls$|lost|dispossess|miss|offside|dribbled_past|error|faced|owngoal/i;

// stagioni passate del campionato (FotMob id) per la tendina
// con teamName: solo le stagioni in cui quella squadra ha giocato la competizione
// con pid (id FotMob del giocatore): solo le stagioni in cui quel giocatore ha giocato la competizione
export function useSeasonList(fm, teamName, pid) {
  const { data } = useAsync(() => (fm ? (pid ? playerSeasons(fm, pid) : teamName ? teamSeasons(fm, teamName) : pastSeasons(fm)) : Promise.resolve([])), [fm, teamName, pid]);
  const arr = data || [];
  arr.loaded = !!data;
  return arr;
}

// ---- Scelte di stagione / competizione legate alla scheda aperta ----
// Si ricordano finche' la scheda resta "nella pila" (apro un giocatore e torno indietro: la stagione c'e' ancora).
// Aprendo una scheda da zero (o dopo averla chiusa) si riparte da "stagione attuale".
const SEL = new Map();
export const resetSel = (entity) => { [...SEL.keys()].forEach((k) => { if (k.startsWith(`${entity}|`)) SEL.delete(k); }); };
export function useEntityScope(entity) {
  const nav = useNavigationType();
  const done = useRef(null);
  if (done.current !== entity) {
    done.current = entity;
    if (nav !== 'POP') resetSel(entity);
  }
}
export function useSel(entity, slot, initial) {
  const k = `${entity}|${slot}`;
  const [v, setV] = useState(() => {
    if (SEL.has(k)) return SEL.get(k);
    const x = typeof initial === 'function' ? initial() : initial;
    SEL.set(k, x);
    return x;
  });
  const set = (x) => { SEL.set(k, x); setV(x); };
  return [v, set];
}

const CUP_IDS = ['champions-league', 'europa-league', 'conference-league'];
// competizioni (id app) che la squadra ha giocato in quella stagione: legate al tasto stagione
export function useSeasonComps(team, season, base) {
  const { data } = useAsync(async () => {
    if (season === 'cur') return null;
    const cands = [...new Set([team.leagueId, ...CUP_IDS])].filter((id) => FM_ID[id]);
    const hits = await Promise.all(cands.map(async (id) => {
      const s = await loadSeason(FM_ID[id], season).catch(() => null);
      return s && s.teams && teamIdByName(s.teams, team.name) ? id : null;
    }));
    return hits.filter(Boolean).map(leagueById).filter(Boolean);
  }, [team.name, season]);
  return season === 'cur' ? base : (data && data.length ? data : base);
}

// stagione in corso di una competizione (campionati aggiunti: quella dell'archivio; gli altri: la piu' recente dell'indice)
export const curSkOf = (lid) => {
  const fm = FM_ID[lid];
  if (!fm) return null;
  return (RAW.extra && RAW.extra.sk && RAW.extra.sk[String(fm)]) || curSeasonSync(fm);
};

// Vista di un pannello squadra: competizione + stagione collegate. allowAll: aggiunge "Tutte le competizioni".
// Competizioni: con "Attuale" tutte quelle giocate dalla squadra in tutti gli anni (indice tidx, per id FotMob), con una stagione
// passata solo quelle giocate quell'anno. Stagioni: solo quelle in cui ha giocato la competizione scelta.
// players: solo competizioni e stagioni con statistiche giocatori della squadra (hasApp = la squadra ha i giocatori dell'app nel suo campionato).
export function useTeamView(team, slot, baseComps, defComp, allowAll = false, players = null) {
  const [comp, setComp0] = useSel(team.id, `${slot}-c`, defComp);
  const ALLS = slot === 'mt'; // Partite: opzione "Tutte le stagioni", scelta di partenza di ogni squadra (02/12/2026)
  const [season, setSeason] = useSel(team.id, `${slot}-s`, () => { const v = initSeason(FM_ID[defComp === 'all' ? team.leagueId : defComp]); return ALLS && v === 'cur' ? 'all' : v; });
  const { data: hist0 } = useAsync(async () => {
    await archIndex();
    if (!players) return teamHistory(team);
    const h = await teamPlayerHistory(team);
    return h || { seasons: {}, no: {}, noSplit: {} };
  }, [team.id, !!players]);
  const hist = players && hist0 ? hist0.seasons : hist0;
  const comps0 = useSeasonComps(team, season, baseComps);
  const base = new Set(baseComps.map((c) => c.id));
  let comps = comps0;
  if (hist) {
    // la tendina competizioni elenca SEMPRE tutte quelle giocate dalla squadra in tutta la sua storia (qualunque stagione sia scelta);
    // sono le stagioni ad adattarsi alla competizione, non il contrario
    const ever = Object.keys(hist).sort((a, b) => String(hist[b][0]).localeCompare(String(hist[a][0])));
    const b = players ? baseComps.filter((c) => hist[c.id] || (players.hasApp && c.id === team.leagueId)) : baseComps;
    comps = [...b, ...ever.filter((id) => !base.has(id)).map(leagueById).filter(Boolean)];
  }
  const okComp = comp === 'all' ? allowAll : comps.some((c) => c.id === comp);
  const compEff = okComp ? comp : (allowAll ? 'all' : (comps[0] ? comps[0].id : comp));
  const fms = compEff === 'all' ? [...new Set([FM_ID[team.leagueId], ...CUP_IDS.map((c) => FM_ID[c])].filter(Boolean))] : [FM_ID[compEff]].filter(Boolean);
  const { data } = useAsync(async () => {
    const lists = await Promise.all(fms.map((fm) => teamSeasons(fm, team.name)));
    return sortSeasons([...new Set(lists.flat())]);
  }, [team.name, compEff]);
  // stagioni passate della competizione: dall'indice squadre (per id), altrimenti dal nome nelle stagioni archiviate
  const fromHist = hist && (compEff === 'all'
    ? sortSeasons([...new Set(Object.entries(hist).flatMap(([id, sks]) => sks.filter((s) => !(base.has(id) && s === curSkOf(id)))))])
    : hist[compEff] ? hist[compEff].filter((s) => !(base.has(compEff) && s === curSkOf(compEff))) : null);
  const seasons = fromHist || data || [];
  // competizione che la squadra non gioca piu' (es. la prima divisione di anni fa): niente "Attuale", si parte dalla stagione piu' recente
  // (statistiche giocatori: anche una competizione di oggi la cui stagione in corso non ha statistiche)
  const curEmpty = !!players && !!hist0 && compEff !== 'all' && !(players.hasApp && compEff === team.leagueId) && (hist0.no[compEff] || []).includes(curSkOf(compEff));
  const noCur = compEff !== 'all' && (!base.has(compEff) || curEmpty) && seasons.length > 0;
  const known = !!fromHist || !!data;
  let sk = season === 'cur' || (ALLS && season === 'all') || !known || seasons.includes(season) ? season : 'cur';
  if (noCur && sk === 'cur') sk = seasons[0];
  // campionati aggiunti: la stagione in corso si legge dall'archivio (stesse statistiche dei top campionati), "Attuale" resta il nome in tendina
  const lg = compEff !== 'all' ? leagueById(compEff) : null;
  // (anche le competizioni dell'archivio fm-<id>: la stagione in corso e' la piu' recente dell'indice)
  const arch = lg && lg.extra ? ((RAW.extra && RAW.extra.sk && RAW.extra.sk[String(lg.fm)]) || (lg.arch ? curSeasonSync(lg.fm) : null)) : null;
  const eff = sk === 'cur' && arch ? arch : sk;
  // scegliendo una competizione che la squadra non ha giocato nella stagione selezionata, la stagione torna ad "Attuale"
  // (o alla piu' recente in cui l'ha giocata se oggi non c'e')
  const setComp = (c) => {
    setComp0(c);
    if (c !== 'all' && season !== 'cur' && !(ALLS && season === 'all') && hist && hist[c] && !hist[c].includes(season)) setSeason('cur');
    else if (c !== 'all' && season !== 'cur' && !(ALLS && season === 'all') && !hist) setSeason('cur');
  };
  return { comp: compEff, setComp, season: sk, eff, setSeason, comps, seasons, fm: FM_ID[compEff], noCur, noSplit: players && hist0 ? (hist0.noSplit[compEff] || []) : [] };
}

// animazione di entrata solo quando si cambia competizione/stagione, mai all'arrivo sulla pagina (niente pillole che scivolano giu')
export function useCompIn(key) {
  const first = useRef(key);
  return first.current !== key ? 'comp-in' : '';
}

const ease = (t) => 1 - (1 - t) ** 3;
// numero che scorre dal valore precedente a quello nuovo (cifre insieme alla barra)
export function RollText({ value, fmt, delay = 0, duration = 900, className = '', style }) {
  const el = useRef(null);
  const shown = useRef(value);
  const raf = useRef(0);
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    const from = shown.current;
    const to = value;
    cancelAnimationFrame(raf.current);
    if (typeof to !== 'number' || typeof from !== 'number' || from === to) { node.textContent = fmt(to); shown.current = to; return undefined; }
    const t0 = performance.now() + delay;
    const tick = (now) => {
      const t = (now - t0) / duration;
      if (t < 0) { raf.current = requestAnimationFrame(tick); return; }
      const p = Math.min(1, t);
      const v = from + (to - from) * ease(p);
      shown.current = v;
      node.textContent = fmt(p >= 1 ? to : v);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return <span ref={el} className={`tnum ${className}`} style={style}>{fmt(shown.current)}</span>;
}

// barra che cresce da sinistra (come una barra di caricamento) e cambia larghezza e colore con scorrimento quando cambia il valore:
// la usano la stagione attuale e quelle passate, cosi' si comportano allo stesso modo.
export function GrowBar({ width, col, avgPos, avgText, delay = 0, marginTop = 17, labelTop = -20 }) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setW(width)));
    return () => cancelAnimationFrame(id);
  }, [width]);
  return (
    <div className="relative" style={{ marginTop, height: 9 }}>
      <div className="absolute inset-0 rounded-full" style={{ background: 'var(--hair-2)' }}>
        <div className="h-full overflow-hidden rounded-full" style={{ width: `${w}%`, backgroundColor: col, transition: `width .9s cubic-bezier(.22,.8,.24,1) ${delay}ms, background-color .9s ease ${delay}ms` }}>
          <span className="block h-full w-full" style={{ background: 'linear-gradient(90deg, rgba(5,7,13,.38), transparent 70%)' }} />
        </div>
      </div>
      {avgText ? (
        <>
          <span className="absolute" style={{ left: `${avgPos}%`, top: -5, bottom: -5, borderLeft: '2px dashed var(--ink)', opacity: 0.85, transition: `left .9s cubic-bezier(.22,.8,.24,1) ${delay}ms` }} />
          <span className="tnum absolute whitespace-nowrap text-[9.5px] font-bold leading-none" style={{ left: `${Math.min(88, Math.max(12, avgPos))}%`, top: labelTop, transform: 'translateX(-50%)', color: 'var(--ink-2)', background: 'var(--hair-2)', padding: '2px 5px', borderRadius: 6, transition: `left .9s cubic-bezier(.22,.8,.24,1) ${delay}ms` }}>media {avgText}</span>
        </>
      ) : null}
    </div>
  );
}

// riga con valore a pillola colorata, posizione e barra con la media del campionato
export function BarRow({ label, value, fmt, frac, width, avgPos, avgText, rank, first, delay = 0 }) {
  const col = bandColor(frac);
  return (
    <div className="px-4 py-2.5" style={{ borderTop: first ? 'none' : '1px solid var(--hair-2)' }}>
      <div className="grid items-baseline gap-2" style={{ gridTemplateColumns: '1fr auto 42px' }}>
        <span className="text-[12.5px] leading-tight" style={{ color: 'var(--ink-2)' }}>{label}</span>
        <RollText value={value} fmt={fmt} delay={delay} className="justify-self-end text-right text-[14px] font-semibold" style={{ color: col, backgroundColor: `${col}26`, padding: '1px 8px', borderRadius: 999, transition: `color .9s ease ${delay}ms, background-color .9s ease ${delay}ms` }} />
        <span className="tnum text-right text-[11px] font-bold" style={{ color: 'var(--ink-3)' }}>{rank ? `${rank}°` : ''}</span>
      </div>
      <GrowBar width={width} col={col} avgPos={avgPos} avgText={avgText} delay={delay} />
    </div>
  );
}

// da una lista ordinata di classifica ricava posizione, frazione (1 = migliore), larghezza barra e media
// avgIn: media che conta anche chi e' a 0 (poolAvg), quando ricavabile
export function standingOf(list, idx, key, avgIn = null) {
  const n = list.length;
  const v = Number(list[idx][3]);
  const neg = NEG_RE.test(key);
  const best = Math.max(...list.slice(0, 5).map((r) => Number(r[3]) || 0), 0.0001);
  const avg = avgIn != null ? avgIn : list.reduce((a, r) => a + (Number(r[3]) || 0), 0) / n;
  const top = Math.max(best * 1.05, avg * 1.6, v, 0.0001);
  const rank = neg ? n - idx : idx + 1;
  const frac = n > 1 ? (neg ? idx / (n - 1) : 1 - idx / (n - 1)) : 1;
  return { v, rank, frac, width: Math.max(3, Math.min(100, (v / top) * 100)), avg, avgPos: Math.min(100, (avg / top) * 100) };
}

// voce a 0 (dato ricavabile ma il giocatore non e' nella classifica, che ha solo i valori sopra 0): barra vuota, media del campionato,
// colore come la classifica (0 e' il migliore per falli, cartellini, palle perse...; il peggiore per il resto), nessuna posizione (pari merito)
export function zeroStandingOf(list, key, avgIn = null) {
  const n = list.length;
  const neg = NEG_RE.test(key);
  const best = Math.max(...list.slice(0, 5).map((r) => Number(r[3]) || 0), 0.0001);
  const avg = avgIn != null ? avgIn : list.reduce((a, r) => a + (Number(r[3]) || 0), 0) / n;
  const top = Math.max(best * 1.05, avg * 1.6, 0.0001);
  return { v: 0, rank: null, frac: neg ? 1 : 0, width: 0, avg, avgPos: Math.min(100, (avg / top) * 100) };
}

// la scheda squadra mostra nel banner la competizione scelta nelle tendine
export const announceComp = (teamId, comp, sk) => { try { window.dispatchEvent(new CustomEvent('sl-comp', { detail: { teamId, comp, sk } })); } catch (e) { /* ignore */ } };
// avvisa il banner della squadra quando nella tendina cambiano competizione o stagione (non all'apertura: li' vale il campionato della squadra)
// (solo dopo un tocco nella tendina: la competizione effettiva puo' cambiare da sola mentre arrivano i dati, e li' il banner non si muove)
export function useAnnounceComp(teamId, comp, season) {
  const touched = useRef(false);
  useEffect(() => { if (touched.current) announceComp(teamId, comp, season === 'all' ? 'cur' : season); }, [teamId, comp, season]);
  return (fn) => (v) => { touched.current = true; fn(v); };
}
