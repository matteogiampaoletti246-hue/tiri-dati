import MenuDrawer from '@/components/MenuDrawer';
import ScrollThumb from '@/components/ScrollThumb';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HashRouter, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { BACK, isNative } from '@/lib/carousel';
import ArchiveMatch from '@/pages/ArchiveMatch';
import ArchiveTeam from '@/pages/ArchiveTeam';
import ArchivePlayer from '@/pages/ArchivePlayer';
import { bootData } from '@/data';
import { installFixedGuard } from '@/lib/fixedGuard';
import { installBackSnaps } from '@/lib/carousel';
import { installPrefetch } from '@/lib/prefetch';
import ScrollToTop from '@/components/ScrollToTop';
import PlayerSheetHost from '@/components/match/PlayerSheet';
import { closePlayer } from '@/data/playerSheet';
import PlayerPanelHost from '@/components/player/PlayerPanel';
import { applyTheme, getTheme } from '@/lib/theme';
import Guidelines from '@/pages/Guidelines';
import NativeHomeGuard from '@/components/NativeHomeGuard';
import { resetCalcKeep } from '@/data/calcKeep';
import Cerca from '@/pages/Cerca';
import League from '@/pages/League';
import Match from '@/pages/Match';
import Menu from '@/pages/Menu';
import Competitions from '@/pages/Competitions';
import Partite from '@/pages/Partite';
import Player from '@/pages/Player';
import Referee from '@/pages/Referee';
import ReliabilityCalculator from '@/pages/ReliabilityCalculator';
import Team from '@/pages/Team';
import TeamShots from '@/pages/TeamShots';
import TopMatchups from '@/pages/TopMatchups';
import TopPlayers from '@/pages/TopPlayers';

// Dalle schede principali non si torna "indietro" con lo swipe del sistema: si cambia scheda dalla barra in basso.
const ROOTS = new Set(['/', '/calcolatore', '/migliori-giocatori', '/migliori-matchup']);
function NavGuard() {
  const loc = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  window.__slNav = navigate; // navigazione dell'app (pushState) anche per le prove automatiche
  const prev = useRef(null);
  useLayoutEffect(() => {
    const p = prev.current;
    // Nell'app nativa le schede le cambia solo la barra in basso (cambio di rotta dell'app = POP): mai annullarlo, altrimenti dopo
    // una navigazione interna (es. scelta di un giocatore nel Calcolatore) ogni tasto della barra riportava alla scheda di prima.
    if (!isNative() && type === 'POP' && p && ROOTS.has(p) && Date.now() - BACK.t > 1500) {
      navigate(p, { replace: true });
      return;
    }
    prev.current = loc.pathname;
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

// App nativa: dice all'app quale pagina e' appena stata disegnata (`route:<percorso>`), cosi' la rotella di caricamento sparisce nel momento giusto.
// Doppio fotogramma = dopo il primo disegno; il timer copre il caso in cui la pagina fuori schermo non disegni.
// il Calcolatore ricorda giocatore e valori finche' non si cambia zona dell'app (Home, Migliori giocatori, Migliori matchup)
// la tendina giocatore e' stato condiviso: cambiando pagina si chiude, mai rimasta aperta sopra un'altra partita (05/12/2026)
function SheetCloseGuard() {
  const { pathname } = useLocation();
  useEffect(() => { closePlayer(); }, [pathname]);
  return null;
}

function CalcKeepGuard() {
  const { pathname } = useLocation();
  useEffect(() => { if (/^\/(migliori-giocatori|migliori-matchup|linee-guida)?$/.test(pathname)) resetCalcKeep(); }, [pathname]);
  return null;
}

function NativeSignal({ ready }) {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!ready || !window.ReactNativeWebView) return undefined;
    let done = false; let r1 = 0; let r2 = 0;
    const send = () => { if (done) return; done = true; try { window.ReactNativeWebView.postMessage(`route:${pathname}`); } catch (e) { /* ignore */ } };
    r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(send); });
    const t = setTimeout(send, 150);
    return () => { done = true; cancelAnimationFrame(r1); cancelAnimationFrame(r2); clearTimeout(t); };
  }, [ready, pathname]);
  return null;
}

// Tema applicato subito, prima del primo disegno.
applyTheme(getTheme());

// HashRouter: l'app vive in una sottocartella di GitHub Pages (/tiri-dati/aurora/)
// e così i link diretti funzionano senza configurare il server.
export default function App() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    installFixedGuard();
    installBackSnaps();
    installPrefetch();
    bootData().finally(() => setReady(true));
  }, []);

  return (
    <HashRouter>
      <NavGuard />
      <NativeSignal ready={ready} />
      <CalcKeepGuard />
      <SheetCloseGuard />
      <ScrollToTop />
      <PlayerSheetHost />
      <PlayerPanelHost />
      <MenuDrawer />
      <ScrollThumb />
      {ready ? (
      <Routes>
        <Route path="/" element={<NativeHomeGuard />} />
        <Route path="/cerca" element={<Cerca />} />
        <Route path="/menu" element={<Menu />} />
        <Route path="/competizioni" element={<Competitions />} />
        <Route path="/calcolatore" element={<ReliabilityCalculator />} />
        <Route path="/partite" element={<Partite />} />
        <Route path="/tiri-squadre" element={<TeamShots />} />
        <Route path="/migliori-giocatori" element={<TopPlayers />} />
        <Route path="/migliori-matchup" element={<TopMatchups />} />
        <Route path="/linee-guida" element={<Guidelines />} />
        <Route path="/match/:id" element={<Match />} />
        <Route path="/campionato/:id" element={<League />} />
        <Route path="/storico/:fm/:sk/squadra/:tid" element={<ArchiveTeam />} />
        <Route path="/storico/:fm/:sk/giocatore/:pid" element={<ArchivePlayer />} />
        <Route path="/storico/:fm/:sk/:mid" element={<ArchiveMatch />} />
        <Route path="/squadra/:id" element={<Team />} />
        <Route path="/giocatore/:id" element={<Player />} />
        <Route path="/arbitro/:id" element={<Referee />} />
        <Route path="/arbitro/nome/:name" element={<Referee />} />
        <Route path="*" element={<NativeHomeGuard />} />
      </Routes>
      ) : null}
    </HashRouter>
  );
}
