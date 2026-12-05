import { modalOpen } from '@/lib/modal';
import { memo, useEffect, useRef, useState } from 'react';
import { growBox } from '@/components/DayPager';
import { flushSync } from 'react-dom';
import { CalendarDays } from 'lucide-react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { openMenu } from '@/components/MenuDrawer';
import { primeKeyboard } from '@/lib/keyboard';
import { carousel, finishCarousel } from '@/lib/carousel';
import PageShell from '@/components/PageShell';
import HomeHeader from '@/components/HomeHeader';
import DayStrip, { dragDays } from '@/components/DayStrip';
import LivePill from '@/components/LivePill';
import { FM_ID } from '@/data/archive';
import LeagueGroup, { CountryGroup, OPEN_AT_START } from '@/components/LeagueGroup';
import { useEntityScope } from '@/components/past/PastBits';
import SearchOverlay from '@/components/SearchOverlay';
import useTicker from '@/hooks/useTicker';
import { syncDayTimes, refreshStatus } from '@/data/fotmob';
import { loadDayFeed } from '@/data/dayFeed';
import { DATES, TODAY_INDEX, isoDate, matchesByDate, MATCHES } from '@/data/matches';
import { LEAGUES, TOP5, leagueById } from '@/data/leagues';
import { teamById } from '@/data/teams';
import { countryCode, importance, isWomenYouth } from '@/data/countries';

// giorno scelto: resta in memoria mentre si naviga, cosi' tornando indietro si ritrova lo stesso giorno
const KEEP = { iso: null, filter: 'all', stamp: '' };

const addDays = (iso, k) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + k);
  return isoDate(d);
};
// il giorno si mostra solo quando orari e ordine sono definitivi (max 1,5 s di attesa): niente righe che si spostano dopo
// (anche le partite delle competizioni dell'archivio, giorni/<data>.json)
const dayReady = (iso) => Promise.race([Promise.all([syncDayTimes(iso).catch(() => 0), loadDayFeed(iso).catch(() => 0)]), new Promise((r) => setTimeout(r, 1500))]);
const ISO_LIST = DATES.map((d) => isoDate(d));
let TOUCHING = false;
let GLIDE = false;
// giorni gia' montati per intero (iso|filtro): il giorno vicino completo non fa ridisegnare la Home a inizio swipe
const BUILT = new Map();
// giorni con almeno le prime finestre montate (quanto serve per vederli durante lo scorrimento)
const BUILT_FIRST = new Map();
// aggiornamenti dalla rete: mai mentre il dito e' sullo schermo o il giorno sta scorrendo (si ridisegna appena la pagina e' ferma)
const later = (fn) => { const go = () => { if (TOUCHING || GLIDE) setTimeout(go, 200); else fn(); }; go(); };

// In alto, da soli: top campionati (i 5 aperti, gli altri 4 chiusi), coppe europee, competizioni internazionali.
// Tutte le altre competizioni stanno nella finestra del loro paese (paesi in ordine alfabetico italiano; dentro, in ordine di importanza).
const PROMO_N = 3;
// Coppe nazionali dei top campionati (esclusa la Francia, regola fissa 30/11/2026): nei giorni in cui il loro campionato NON gioca ma la coppa si',
// la coppa sale in cima, aperta (id FotMob campionato -> coppe: Serie A -> Coppa Italia, Premier -> EFL Cup e FA Cup, LaLiga -> Copa del Rey, Bundesliga -> DFB Pokal)
const PIN_CUPS = { 55: [141], 47: [133, 132], 87: [138], 54: [209] };
const fmOfId = (id) => { const L = leagueById(id); return (L && L.fm) || FM_ID[id] || null; };
// Coppa Italia sempre; le altre (FA Cup, EFL Cup, Copa del Rey, DFB Pokal) solo se quel giorno hanno almeno una squadra di un top campionato
// (richiesta 02/12/2026: una coppa inglese con sole squadre di serie minori non sale in cima)
const ALWAYS_PIN = new Set([141]);
const topTeam = (id) => { const t = teamById(id); return !!(t && TOP5.includes(t.leagueId)); };
const pinnedCups = (ids, dm) => {
  const by = new Map(ids.map((id) => [fmOfId(id), id]));
  const out = new Set();
  Object.entries(PIN_CUPS).forEach(([lg, cups]) => {
    if (by.has(Number(lg))) return;
    cups.forEach((c) => {
      if (!by.has(c)) return;
      const id = by.get(c);
      if (ALWAYS_PIN.has(c) || dm.some((m) => m.leagueId === id && (topTeam(m.homeId) || topTeam(m.awayId)))) out.add(id);
    });
  });
  return out;
};
const FRIENDLY = /friendl|amichevol/i;
const TOP_SOLO = ['champions-league', 'europa-league', 'conference-league', 'fm-9806', 'fm-9807', 'fm-9808', 'fm-9809', 'serie-a', 'premier-league', 'la-liga', 'bundesliga', 'ligue-1', 'pro-league', 'eredivisie', 'liga-portugal', 'super-lig'];
let LAYOUT = null;
const layout = () => {
  if (LAYOUT && LAYOUT.n === LEAGUES.length) return LAYOUT;
  const solo = new Map();
  TOP_SOLO.forEach((id, k) => solo.set(id, k));
  const pos = new Map(LEAGUES.map((L, i) => [L.id, i]));
  // internazionali (senza paese) subito dopo i top, nell'ordine dell'indice
  LEAGUES.forEach((L) => { if (!solo.has(L.id) && !countryCode(L)) solo.set(L.id, TOP_SOLO.length + pos.get(L.id)); });
  const rank = new Map(LEAGUES.map((L) => [L.id, importance(L) * 1e5 + pos.get(L.id)]));
  // ranking della promozione (giorni senza competizioni aperte): ordine dell'indice, coppe come il loro paese, femminili/giovanili dietro
  const pr = new Map(LEAGUES.map((L) => [L.id, (isWomenYouth(L) ? 1e5 : 0) + pos.get(L.id)]));
  LAYOUT = { n: LEAGUES.length, solo, rank, pr };
  return LAYOUT;
};
// un calcolo per giorno/filtro/versione: i ridisegni (minuto live, giorni vicini) non rifanno raggruppamenti e ordinamenti
const GROUPS = new Map();
// firma di un giorno: cambia solo se cambiano le sue partite (stato, risultato, orario); gli altri giorni non si ridisegnano
const daySig = (iso) => matchesByDate(iso).map((m) => `${m.id}${m.status[0]}${m.score ? m.score.join('-') : ''}${m.ts}`).join('|');
function groupsOf(iso, filter, ver) {
  const key = `${iso}|${filter}`;
  const hit = GROUPS.get(key);
  if (hit && hit.ver === ver && hit.lg === LEAGUES.length) return hit.list;
  const dm = matchesByDate(iso);
  const { solo, rank, pr } = layout();
  // giorno senza partite delle competizioni aperte (top 5, coppe europee, Nations League): le 3 col ranking piu' alto del giorno
  // salgono in cima, aperte, come i top campionati (regola fissa 10/11/2026); si decide su tutte le partite del giorno
  const ids = [...new Set(dm.map((m) => m.leagueId))].filter((id) => leagueById(id));
  // amichevoli (nazionali e di club) mai promosse: si passa alla successiva del ranking
  const promo = ids.some((id) => OPEN_AT_START.has(id)) ? null : new Set(ids.filter((id) => !FRIENDLY.test(leagueById(id).name || '')).sort((a, b) => pr.get(a) - pr.get(b)).slice(0, PROMO_N));
  const pin = pinnedCups(ids, dm);
  const up = [];
  const sh = filter === 'live' ? dm.filter((m) => m.status === 'live') : dm;
  const by = new Map();
  sh.forEach((m) => { if (!by.has(m.leagueId)) by.set(m.leagueId, []); by.get(m.leagueId).push(m); });
  const top = [];
  const countries = new Map();
  by.forEach((ms, id) => {
    const league = leagueById(id);
    if (!league) return;
    const g = { league, matches: ms.sort((a, b) => a.ts - b.ts) };
    if ((promo && promo.has(id)) || pin.has(id)) { up.push({ ...g, promo: true }); return; }
    if (solo.has(id)) { top.push(g); return; }
    const cc = countryCode(league);
    if (!countries.has(cc)) countries.set(cc, { cc, name: league.country || '', comps: [] });
    countries.get(cc).comps.push(g);
  });
  top.sort((a, b) => solo.get(a.league.id) - solo.get(b.league.id));
  const cs = [...countries.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
  cs.forEach((c) => c.comps.sort((a, b) => rank.get(a.league.id) - rank.get(b.league.id)));
  up.sort((a, b) => pr.get(a.league.id) - pr.get(b.league.id));
  const list = [...up.map((g) => ({ key: g.league.id, g })), ...top.map((g) => ({ key: g.league.id, g })), ...cs.map((c) => ({ key: `paese:${c.cc}`, c }))];
  GROUPS.set(key, { ver, lg: LEAGUES.length, list });
  if (GROUPS.size > 24) GROUPS.delete(GROUPS.keys().next().value);
  return list;
}

// Un giorno. Il giorno aperto si costruisce per intero (a pezzi se ci si arriva con uno swipe); i vicini mostrano solo le prime
// finestre (quello che si vede durante lo scorrimento) e si completano solo se la pagina e' scorsa in basso. Cosi' ogni swipe
// monta poche righe e non ne smonta centinaia; mai un pezzo costruito mentre il dito e' sullo schermo.
const FIRST = 8;
const STEP = 8;
const DayPane = memo(DayPaneBody, (a, b) => a.iso === b.iso && a.filter === b.filter && a.ver === b.ver
  // giorno gia' completo: diventare centrale o vicino non cambia nulla, niente ridisegno delle sue righe
  && ((a.lead === b.lead && a.need === b.need) || BUILT.get(`${b.iso}|${b.filter}`) === true)
  // il minuto live ridisegna solo il giorno centrale (tick 0 = giorno non centrale)
  && (a.tick === b.tick || a.tick === 0 || b.tick === 0));
function DayPaneBody({ iso, filter, ver, lead, need }) {
  const items = groupsOf(iso, filter, ver);
  // un giorno vicino appena arrivato parte vuoto (cambiare giorno non monta righe) e mostra le prime finestre a riposo
  const [cnt, setCnt] = useState(lead ? Infinity : 0);
  const eff = Math.max(cnt, need || 0);
  const key = `${iso}|${filter}`;
  BUILT.set(key, eff >= items.length);
  BUILT_FIRST.set(key, eff >= Math.min(FIRST, items.length));
  if (BUILT.size > 40) { BUILT.delete(BUILT.keys().next().value); BUILT_FIRST.delete(BUILT_FIRST.keys().next().value); }
  // richiesto (inizio swipe): il numero richiesto resta montato anche quando la richiesta finisce
  useEffect(() => { if (need && cnt < need) setCnt(need); }, [need, cnt]);
  useEffect(() => {
    // il giorno vicino si riempie a riposo (prime finestre), quello che diventa centrale con uno swipe si completa a pezzi;
    // mai con il dito o lo scorrimento in corso
    const goal = lead ? Infinity : FIRST;
    if (cnt >= Math.min(goal, items.length)) return undefined;
    let id;
    const go = () => { if (TOUCHING || GLIDE) { id = setTimeout(go, 120); return; } setCnt((c) => Math.min(goal, c + (lead ? STEP : 4))); };
    id = setTimeout(go, lead ? 50 : 70);
    return () => clearTimeout(id);
  }, [cnt, lead, items.length]);
  if (!items.length) {
    return (
      <p className="px-5 py-14 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>
        Nessuna partita
      </p>
    );
  }
  const live = filter === 'live';
  return items.slice(0, eff).map((it) => (it.g
    ? <LeagueGroup key={`${iso}|${it.key}`} league={it.g.league} matches={it.g.matches} iso={iso} forceOpen={live} promo={!!it.g.promo} />
    : <CountryGroup key={`${iso}|${it.key}`} cc={it.c.cc} name={it.c.name} comps={it.c.comps} iso={iso} forceOpen={live} />));
}

export default function Home() {
  useEntityScope('home');
  const keep = KEEP.iso !== null && KEEP.stamp === isoDate(new Date());
  const [iso, setIso] = useState(keep ? KEEP.iso : ISO_LIST[TODAY_INDEX]);
  const [filter, setFilter] = useState(keep ? KEEP.filter : 'all');
  KEEP.stamp = isoDate(new Date());
  // mezzanotte (orologio del telefono): la striscia dei giorni e "Oggi" si ricalcolano da soli (la pagina si ricarica solo se il giorno e' cambiato)
  useEffect(() => {
    const day0 = isoDate(new Date());
    const chk = () => { if (isoDate(new Date()) !== day0) window.location.reload(); };
    const n = new Date();
    const t = setTimeout(chk, new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 2).getTime() - n.getTime());
    document.addEventListener('visibilitychange', chk);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', chk); };
  }, []);
  KEEP.iso = iso;
  KEEP.filter = filter;
  const dayIdx = ISO_LIST.indexOf(iso);
  // il tasto Live vale solo per oggi: cambiando giorno si torna a "Tutte" (altrimenti nei giorni passati/futuri compare "nessuna partita")
  // Live toccato da un altro giorno: si va a Oggi e li' si attiva il filtro (wantLive)
  const [wantLive, setWantLive] = useState(false);
  useEffect(() => {
    if (iso === isoDate(new Date())) { if (wantLive) { setWantLive(false); setFilter('live'); } }
    else if (filter === 'live') setFilter('all');
  }, [iso, filter, wantLive]);
  const custom = dayIdx < 0 ? iso : null;
  const [searchOpen, setSearchOpen] = useState(false);
  // vecchi link /cerca e /menu: la Home si apre con la tendina gia' aperta (una volta sola, poi lo stato si toglie)
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => {
    const o = loc.state && loc.state.open;
    if (!o) return undefined;
    nav('/', { replace: true, state: null });
    const id = setTimeout(() => { if (o === 'search') setSearchOpen(true); else if (o === 'menu') openMenu(); }, 0);
    return () => clearTimeout(id);
  }, [loc.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // il minuto live si aggiorna ogni 10 s solo se c'e' una partita live; altrimenti ogni minuto (niente ridisegno di centinaia di righe per nulla)
  const tick = useTicker(MATCHES.some((m) => m.status === 'live') ? 5000 : 60000);

  const [ver, bump] = useState(0);
  // orari reali: prima il giorno aperto, poi gli altri in sottofondo
  const firstFx = useRef(true);
  useEffect(() => {
    let on = true;
    const again = () => later(() => on && bump((x) => x + 1));
    const run = () => {
      syncDayTimes(iso).then((n) => on && n && again());
      // competizioni dell'archivio del giorno aperto e dei due vicini (lo swipe tra giorni li trova gia' pronti)
      Promise.all([iso, addDays(iso, -1), addDays(iso, 1)].map((d) => loadDayFeed(d).catch(() => 0)))
        .then((ns) => { if (on && ns.some(Boolean)) again(); return refreshStatus(); })
        .then((n) => on && n && again());
    };
    // cambiando giorno la rete parte solo se ci si ferma (piu' swipe di fila = una sola richiesta, niente ridisegni in mezzo allo scorrimento)
    let tm = 0;
    if (firstFx.current) { firstFx.current = false; run(); } else tm = setTimeout(run, 280);
    return () => { on = false; clearTimeout(tm); };
  }, [iso]);
  // l'app torna in primo piano: stato e risultati di nuovo dalla fonte, poi la Home si ridisegna
  useEffect(() => {
    const vis = () => { if (!document.hidden) refreshStatus().then((n) => n && later(() => bump((x) => x + 1))); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pageshow', vis);
    // partita live: ogni 5 secondi; altrimenti ogni 30
    let t = 0; let n = 0;
    const loop = () => { n += 1; if (MATCHES.some((m) => m.status === 'live') || n % 6 === 0) vis(); t = setTimeout(loop, 5000); };
    t = setTimeout(loop, 5000);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', vis); window.removeEventListener('pageshow', vis); };
  }, []);
  useEffect(() => {
    let on = true;
    (async () => {
      for (const d of DATES) {
        if (!on) return;
        const n = await syncDayTimes(isoDate(d));
        const f = await loadDayFeed(isoDate(d)).catch(() => 0);
        // un giorno lontano da quello aperto non si ridisegna: quando lo si apre legge i dati gia' aggiornati
        if ((n || f) && on && Math.abs(ISO_LIST.indexOf(isoDate(d)) - ISO_LIST.indexOf(live.current.iso)) <= 1) later(() => on && bump((x) => x + 1));
      }
    })();
    return () => { on = false; };
  }, []);

  // giorni vicini (nessuno oltre i bordi della barra dei giorni)
  const prevIso = dayIdx === 0 ? null : addDays(iso, -1);
  const nextIso = dayIdx === ISO_LIST.length - 1 ? null : addDays(iso, 1);
  const [peek, setPeek] = useState(null);
  const peekRef = useRef(null);
  const showPeek = (v) => {
    if (peekRef.current === v) return;
    peekRef.current = v;
    // il giorno vicino si completa solo se la pagina e' scorsa in basso (si vedrebbe tagliato); in cima bastano le prime finestre
    if (v && (live.current.deep ? BUILT : BUILT_FIRST).get(`${v}|${live.current.filter}`)) return;
    setPeek(v);
  };
  const listRef = useRef(null);
  const busy = useRef(false);
  const finishRef = useRef(null);
  const moved = useRef(false);

  // cambio giorno vicino con scorrimento: i due giorni sono gia' affiancati, si muove solo la striscia
  const glide = (target, dx = 0) => {
    const el = listRef.current;
    if (!el) { setIso(target); return; }
    const w = Math.min(window.innerWidth, el.offsetWidth || 430);
    const dir = target === nextIso ? -1 : 1;
    busy.current = true;
    GLIDE = true;
    live.current.deep = true;
    showPeek(target);
    growBox(el);
    dragDays(-dir, true);
    let ended = false;
    let tm = 0;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(tm);
      finishRef.current = null;
      // stili e cambio giorno nello stesso passaggio (nessun fotogramma in mezzo): un solo calcolo di stile e layout
      el.style.transition = 'none';
      el.style.height = '';
      el.style.transform = '';
      el.style.willChange = '';
      flushSync(() => { setIso(target); setPeek(null); peekRef.current = null; });
      busy.current = false;
      GLIDE = false;
    };
    finishRef.current = end;
    el.style.willChange = 'transform';
    requestAnimationFrame(() => {
      if (ended) return;
      el.style.transition = 'transform .26s cubic-bezier(.22,.8,.24,1)';
      el.style.transform = `translate3d(${dir * w}px,0,0)`;
      tm = setTimeout(end, 290);
    });
  };

  const goDay = (i) => {
    if (i !== TODAY_INDEX) setWantLive(false);
    const target = ISO_LIST[i];
    if (target === iso) return;
    if (target === nextIso || target === prevIso) { finishCarousel(); glide(target); return; }
    const el = listRef.current;
    if (!el) { setIso(target); return; }
    const dir = i > dayIdx && dayIdx >= 0 ? -1 : 1;
    finishCarousel();
    busy.current = true;
    dayReady(target).then(() => carousel(el, 0, -dir, () => { setIso(target); }, () => { busy.current = false; }));
  };

  // Swipe laterale tra i giorni: eventi touch nativi su tutta la pagina (affidabili su iPhone).
  const live = useRef({});
  live.current = { iso, prevIso, nextIso, search: searchOpen, glide, filter, deep: live.current.deep };
  useEffect(() => {
    let st = null;
    const blocked = (t) => t.closest && t.closest('[data-no-swipe], input, select, textarea, [role="dialog"]');
    const onStart = (e) => {
      TOUCHING = true;
      live.current.deep = window.scrollY > 120;
      if (finishRef.current) finishRef.current();
      finishCarousel();
      if (e.touches.length !== 1 || busy.current || live.current.search || modalOpen() || blocked(e.target)) { st = null; return; }
      const t = e.touches[0];
      st = { x: t.clientX, y: t.clientY, t: Date.now(), on: false };
      moved.current = false;
    };
    const onMove = (e) => {
      if (!st) return;
      const t = e.touches[0];
      const dx = t.clientX - st.x;
      const dy = t.clientY - st.y;
      if (!st.on) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { st = null; return; }
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        st.on = true;
        moved.current = true;
      }
      if (e.cancelable) e.preventDefault();
      st.dx = dx;
      if (!st.raf) {
        st.raf = requestAnimationFrame(() => {
          if (!st) return;
          st.raf = 0;
          const el = listRef.current;
          const { prevIso: p, nextIso: n } = live.current;
          const nb = st.dx > 0 ? p : n;
          // altezza del riquadro misurata solo quando cambia il giorno affiancato (e il fotogramma dopo, a giorno costruito):
          // una misura a ogni fotogramma forzava il ricalcolo di tutta la pagina
          if (st.nb !== nb) { st.nb = nb; st.grow = 2; }
          showPeek(nb);
          if (el && st.grow > 0) { st.grow -= 1; growBox(el); }
          dragDays(nb ? -st.dx / Math.min(window.innerWidth, (el && el.offsetWidth) || 430) : 0);
          if (el) {
            el.style.transition = 'none';
            el.style.willChange = 'transform';
            el.style.transform = `translate3d(${nb ? st.dx : st.dx * 0.28}px,0,0)`;
          }
        });
      }
    };
    const onEnd = (e) => {
      TOUCHING = false;
      const d = st;
      st = null;
      if (d && d.raf) cancelAnimationFrame(d.raf);
      if (!d || !d.on) return;
      const t = (e.changedTouches && e.changedTouches[0]) || { clientX: d.x };
      const dx = t.clientX - d.x;
      const v = Math.abs(dx) / Math.max(80, Date.now() - d.t);
      const el = listRef.current;
      const { prevIso: p, nextIso: n, glide: gl } = live.current;
      // dito verso destra → giorno precedente (Ieri); dito verso sinistra → giorno successivo (Domani)
      const target = dx > 0 ? p : n;
      if ((Math.abs(dx) > 60 || v > 0.45) && target) {
        gl(target, dx);
      } else if (el) {
        el.style.transition = 'transform .25s cubic-bezier(.22,.8,.24,1)';
        el.style.transform = 'translate3d(0,0,0)';
        dragDays(0, true);
        setTimeout(() => { el.style.transition = ''; el.style.transform = ''; el.style.willChange = ''; el.style.height = ''; showPeek(null); }, 280);
      }
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd, { passive: true });
    document.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      TOUCHING = false;
      GLIDE = false;
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  // 3 caselle fisse a rotazione: cambiando giorno la casella che esce a sinistra rientra a destra con il giorno nuovo; le altre due restano
  // com'erano e cambia solo la loro posizione (nessuna proprieta' ereditata cambia: niente ricalcolo di stile sulle righe)
  const epoch = Math.floor(Date.parse(`${iso}T12:00:00Z`) / 864e5);
  const c0 = ((epoch % 3) + 3) % 3;
  const deepPeek = !!live.current.deep;
  const sigs = {};
  const panes = [0, 1, 2].map((sl) => {
    const role = (((sl - c0 + 1) % 3) + 3) % 3 - 1;
    const k = role === 0 ? iso : role === -1 ? prevIso : nextIso;
    if (k) sigs[k] = `${LEAGUES.length}#${daySig(k)}`;
    return { sl, k, role };
  });

  return (
    <PageShell swipeBack={false}>
      <div className="glass-head sticky top-0 z-30">
        <HomeHeader onSearch={() => { primeKeyboard(); setSearchOpen(true); }} calendar={
          <label className="glass lglass press relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full" aria-label="Calendario">
            <CalendarDays size={16} strokeWidth={1.9} style={{ color: custom ? 'var(--accent)' : 'var(--ink)' }} />
            <input
              type="date"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              value={iso}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                e.target.blur();
                dayReady(v).then(() => setIso(v));
              }}
              aria-label="Scegli data"
            />
          </label>
        } />
        <DayStrip dates={DATES} todayIndex={TODAY_INDEX} value={custom ? -1 : dayIdx}
          onChange={goDay}
        />
      </div>

      <div className="flex items-center px-5 pb-1 pt-1">
        <LivePill value={wantLive ? 'live' : filter} onChange={(v) => {
          if (v !== 'live') { setWantLive(false); setFilter(v); return; }
          if (iso === isoDate(new Date())) setFilter('live'); else { setWantLive(true); goDay(TODAY_INDEX); }
        }} />
      </div>

      <div style={{ overflow: 'clip' }}>
      <div
        ref={listRef}
        style={{ minHeight: '55vh', position: 'relative', display: 'grid' }}
        onClickCapture={(e) => { if (moved.current) { e.preventDefault(); e.stopPropagation(); moved.current = false; } }}
      >
        {panes.map(({ sl, k, role }) => (
          <div
            key={sl}
            style={{ gridArea: '1 / 1', minWidth: 0, display: 'flow-root', ...(role ? { transform: `translateX(${role * 100}%)`, height: 0 } : null) }}
          >
            {k ? <DayPane key={k} iso={k} filter={filter} ver={sigs[k]} tick={role === 0 ? tick + 1 : 0} lead={role === 0} need={peek === k ? (deepPeek ? Infinity : FIRST) : 0} /> : null}
          </div>
        ))}
      </div>
      </div>
      <div aria-hidden="true" style={{ height: 'calc(56px + env(safe-area-inset-bottom))' }} />

      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
    </PageShell>
  );
}
