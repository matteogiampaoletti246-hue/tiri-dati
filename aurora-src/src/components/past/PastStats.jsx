import { useState } from 'react';
import useAsync from '@/hooks/useAsync';
import TextFilter from '@/components/TextFilter';
import { loadSeason, statsFromMatches, zeroFor, poolAvg, loadPlayerStatsFor, playerViewLists, playerStatIsP90, loadTeamStats, teamPartStats, teamIdByName, PLAYER_STAT_IT, SEASON_STAT_IT, STAT_IT, prettyKey, seasonLabel } from '@/data/archive';
import { useTeamColors } from '@/components/archive/parts';
import { groupOf, fmtVal, ORDER } from '@/components/archive/ArchiveLeague';
import { TeamLogo } from '@/components/FmImg';
import { CARD, BarRow, standingOf, zeroStandingOf } from './PastBits';
import { PanelSkeleton } from '@/components/PageSkeletons';

// categorie come nella stagione attuale: Attacco / Difesa / Disciplina / Gioco
const catOfMatchKey = (k) => (/yellow|red_cards|fouls|Offsides/.test(k) ? 'Disciplina' : /tackles|interceptions|shot_blocks|clearances|keeper_saves/.test(k) ? 'Difesa' : /expected_goals|shots|ShotsOn|ShotsOff|big_chance|corners|touches_opp_box|woodwork/.test(k) ? 'Attacco' : 'Gioco');
const catOfSeasonGroup = (g) => (['Attacco', 'Difesa', 'Disciplina'].includes(g) ? g : 'Gioco');
const GROUP_ORDER = ['Attacco', 'Difesa', 'Disciplina', 'Gioco'];

const Msg = ({ children }) => <p className="px-5 py-14 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>{children}</p>;

// Statistiche di una stagione passata, con lo stesso aspetto della stagione attuale:
// riquadri a pillola col colore della squadra, valori colorati per posizione, barre con la media del campionato.
const PARTS = [{ value: 'tot', label: 'Totale' }, { value: 'home', label: 'Casa' }, { value: 'away', label: 'Trasferta' }];
const CATS = [{ value: 'all', label: 'Tutte' }, { value: 'Attacco', label: 'Attacco' }, { value: 'Difesa', label: 'Difesa' }, { value: 'Disciplina', label: 'Disciplina' }, { value: 'Gioco', label: 'Gioco' }];
const hasPlayer = (st, id) => !!(st && st.players && Object.keys(st.players).some((k) => !k.startsWith('_') && (st.players[k] || []).some((r) => String(r[0]) === String(id))));

export default function PastStats({ kind, id, fm, sk, current = false, teamName = '', part: partProp = 'tot', cat: catProp = 'all' }) {
  const isPlayer = kind === 'players';
  // giocatori: le pillole stanno qui (squadre: nel pannello che le contiene)
  const [partP, setPartP] = useState('tot');
  const [catP, setCatP] = useState('all');
  const part = isPlayer ? partP : partProp;
  const cat = isPlayer ? catP : catProp;
  const wantMatch = kind === 'teams' && part !== 'tot';
  const col = useTeamColors();
  const { data: res, loading } = useAsync(async () => ({ byMatch: wantMatch, stats: await (isPlayer ? (part === 'tot' ? loadPlayerStatsFor(fm, sk, id) : statsFromMatches(fm, sk, part)) : wantMatch ? teamPartStats(fm, sk, part) : loadTeamStats(fm, sk)) }), [fm, sk, kind, part, id]);
  // Casa/Trasferta solo dove le partite della stagione hanno il giocatore (dati per partita)
  const { data: split } = useAsync(async () => (isPlayer ? hasPlayer(await statsFromMatches(fm, sk), id) : false), [fm, sk, kind, id]);
  // finche' arrivano i dati nuovi restano visibili quelli di prima (con la loro modalita'): nessun salto
  const stats = res ? res.stats : undefined;
  const byMatch = res ? res.byMatch : wantMatch;
  const { data: season } = useAsync(() => loadSeason(fm, sk), [fm, sk]);
  // cambiando Casa/Trasferta il contenuto resta al suo posto e le barre scorrono ai nuovi valori (niente scomparsa e riapparizione)
  if (loading && !stats) return <PanelSkeleton kind="cards" />;
  const isP = kind === 'players';
  // giocatore: falli, tiri, passaggi, azioni difensive... sempre ogni 90' (come FotMob), da qualunque fonte arrivino
  const lists = stats && (isP ? playerViewLists(stats, id) : stats[kind]);
  // giocatore senza dati in questa stagione (ne ha in altre: le tendine portano li'): un solo messaggio, niente riquadri vuoti
  const pills = isP ? (
    <div className="flex flex-col gap-2 px-5 pt-3" data-no-swipe="true">
      {split ? <TextFilter options={PARTS} value={part} onChange={setPartP} /> : null}
      <TextFilter options={CATS} value={cat} onChange={setCatP} />
    </div>
  ) : null;
  if (!lists) return isP ? <>{pills}<Msg>Dati non disponibili</Msg></> : null;
  const names = (season && season.teams) || {};
  const groups = {};
  let me = null;
  Object.keys(lists).forEach((k) => {
    if (k.startsWith('_')) return;
    const list = lists[k];
    const idx = list.findIndex((r) => String(isP ? r[0] : r[2]) === String(id));
    // giocatore senza la voce: se il dato e' ricavabile (ha giocato partite in cui la voce era registrata) e' uno 0 con la sua barra; altrimenti la voce non c'e'
    const zero = idx < 0 && isP && list.length > 0 && zeroFor(stats, k, id);
    if (idx < 0 && !zero) return;
    if (idx >= 0) me = me || list[idx];
    const g = byMatch ? catOfMatchKey(k) : kind === 'teams' ? catOfSeasonGroup(groupOf(k.replace(/_team$/, ''))) : groupOf(k.replace(/_team$/, ''));
    if (cat !== 'all' && (kind === 'teams' ? g : catOfSeasonGroup(g)) !== cat) return;
    (groups[g] = groups[g] || []).push({ k, nc: !!list.nc, p90: isP && playerStatIsP90(stats, k), st: zero ? zeroStandingOf(list, k, poolAvg(stats, k, list, id)) : standingOf(list, idx, k, isP ? poolAvg(stats, k, list, id) : null), title: byMatch ? (STAT_IT[k] || prettyKey(k)) : (SEASON_STAT_IT[k] || PLAYER_STAT_IT[k] || prettyKey(k)) });
  });
  if (!me && isP && Object.keys(groups).length) me = ((stats.players && stats.players.mins_played) || []).find((r) => String(r[0]) === String(id)) || null;
  if (!me) return isP ? <>{pills}<Msg>Dati non disponibili</Msg></> : <Msg>Nessuna presenza in questa stagione</Msg>;
  const tid = isP ? (me[2] || (teamName ? teamIdByName(names, teamName) : null)) : id;
  const tname = names[tid] || '';
  const club = col(tid, tname).colors[0];
  const order = Object.keys(groups).sort((a, b) => (kind === 'teams' ? GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b) : ORDER.indexOf(a) - ORDER.indexOf(b)));
  return (
    <>
    {pills}
    <div className="club-scope flex flex-col gap-4 px-5 pb-10 pt-4" style={{ '--club': club, '--club-a': '24%' }}>
      {isP ? (
        <div className="club-card flex items-center gap-3 rounded-2xl px-4 py-3.5" style={CARD}>
          <TeamLogo id={tid} name={tname} size={30} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold">{tname}</p>
            <p className="text-[11px]" style={{ color: 'var(--ink-3)' }}>{current ? 'Stagione attuale' : `Stagione ${seasonLabel(sk)}`}</p>
          </div>
          <div className="text-right">
            <p className="tnum text-[17px] font-semibold">{me[5] || 0}</p>
            <p className="text-[9px] uppercase tracking-[.08em]" style={{ color: 'var(--ink-3)' }}>presenze</p>
          </div>
          <div className="text-right">
            <p className="tnum text-[17px] font-semibold">{me[4] || 0}&apos;</p>
            <p className="text-[9px] uppercase tracking-[.08em]" style={{ color: 'var(--ink-3)' }}>minuti</p>
          </div>
        </div>
      ) : null}
      {order.map((g) => (
        <section key={g}>
          <div className="club-card overflow-hidden rounded-2xl" style={CARD}>
            <div className="px-4 pb-1.5 pt-3.5"><span className="text-[14px] font-semibold">{g}</span></div>
            {groups[g].map((r, i) => (
              <BarRow
                key={r.k}
                first={i === 0}
                label={r.title}
                value={r.st.v}
                fmt={(v) => (r.p90 ? Number(v).toFixed(2).replace('.', ',') : byMatch ? (/BallPossesion/.test(r.k) ? `${Math.round(v)}%` : Number(v).toFixed(Number.isInteger(v) ? 0 : 2).replace('.', ',')) : fmtVal(r.k, v))}
                frac={r.st.frac}
                width={r.st.width}
                avgPos={r.st.avgPos}
                avgText={byMatch || r.p90 ? Number(r.st.avg).toFixed(2).replace('.', ',') : fmtVal(r.k, r.st.avg)}
                rank={r.nc ? null : r.st.rank}
                delay={Math.min(i, 8) * 40}
              />
            ))}
          </div>
        </section>
      ))}
      <p className="px-1 text-[10.5px]" style={{ color: 'var(--ink-3)' }}>La lineetta con il numero è la media del campionato. Colori: rosso = parte bassa della classifica, giallo = metà, verde = parte alta.</p>
    </div>
    </>
  );
}
