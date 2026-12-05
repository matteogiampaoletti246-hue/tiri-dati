import { matchColors } from '@/lib/tint';
import { goBack } from '@/lib/carousel';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, Share2, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import Crest from './Crest';
import FormDots from './FormDots';
import LeagueBadge from './LeagueBadge';
import TeamLink from './TeamLink';
import LeagueLink from './LeagueLink';
import { teamForm } from '@/data/matches';
import { longDate } from '@/lib/format';
import { clockView } from '@/data/liveClock';
import KickoffCountdown, { showCountdown } from '@/components/match/KickoffCountdown';
import { SkText } from './PageSkeletons';
import { groupGoals, minLabel } from '@/lib/goalsGroup';

// "Robin Fellhauer" → "R. Fellhauer"
const short = (n) => {
  if (/^\(?\s*(tbd|tba|n\/a|unknown)\s*\)?$/i.test(String(n || '').trim())) return '';
  const p = String(n || '').trim().split(/\s+/);
  return p.length < 2 ? p[0] || '' : `${p[0][0]}. ${p.slice(1).join(' ')}`;
};

// partita in preparazione: i marcatori arrivano con i dettagli, intanto una riga grigia per gol (dal risultato) cosi' l'intestazione non cresce dopo
function ScorersSkeleton({ n, align }) {
  if (!n) return null;
  return (
    <div className={`mt-2 flex w-full flex-col gap-[3px] ${align === 'right' ? 'items-end' : 'items-start'}`}>
      {Array.from({ length: Math.min(n, 9) }, (_, i) => <SkText key={i} className="text-[11.5px] leading-tight" w="100%" style={{ width: 92 }} />)}
    </div>
  );
}

function Scorers({ events, side, align }) {
  const goals = (events || []).filter((e) => e.type === 'goal' && e.team === side);
  if (!goals.length) return null;
  return (
    <div className={`mt-2 flex w-full flex-col gap-[3px] ${align === 'right' ? 'items-end text-right' : 'items-start text-left'}`}>
      {groupGoals(goals).map((g, i) => (
        <span key={i} className="max-w-full truncate text-[11.5px] leading-tight" style={{ color: 'var(--ink-2)' }}>
          {short(g.name)} <span className="tnum" style={{ color: 'var(--ink-3)' }}>{g.mins.map(minLabel).join(', ')}</span>
        </span>
      ))}
    </div>
  );
}

// Minuti:secondi che scorrono + recupero annunciato ("46:57 +2"); senza secondi dalle fonti resta il minuto semplice
function LiveClock({ match, minute }) {
  const [, tick] = useState(0);
  const c = match.liveClock;
  useEffect(() => {
    if (!c || c.ht) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [c]);
  const v = clockView(c);
  if (!v) return <>{minute}&apos;</>;
  // recupero annunciato (stile diretta.it): riquadro con orologio e +N accanto ai minuti che scorrono
  return (
    <span className="tnum inline-flex items-center">{v.text}
      {v.added ? <span className="inline-flex items-center gap-1 rounded-[7px] px-1.5 py-[2px] text-[10.5px] font-extrabold" style={{ marginLeft: 8, color: 'var(--live)', background: 'var(--live-soft)' }}><Timer size={11} strokeWidth={2.2} />+{v.added}</span> : null}
    </span>
  );
}

export default function MatchHero({ match, view, league, home, away, pending = false }) {
  const navigate = useNavigate();
  const live = match.status === 'live';
  const finished = match.status === 'finished';
  const date = new Date(match.ts);
  const score = view.score ? `${view.score[0]} – ${view.score[1]}` : '0 – 0';
  const statusText = finished ? 'Finita' : longDate(date);
  // partita di oggi non ancora iniziata: conto alla rovescia (dalla mezzanotte); prima solo orario e data
  const [cdOn, setCdOn] = useState(() => !live && !finished && showCountdown(match.ts));
  useEffect(() => {
    if (live || finished || cdOn || !match.ts) return undefined;
    const d0 = new Date(match.ts); d0.setHours(0, 0, 0, 0);
    const wait = d0.getTime() - Date.now();
    if (wait > 864e5 || Date.now() >= match.ts) return undefined;
    const t = setTimeout(() => setCdOn(showCountdown(match.ts)), Math.max(0, wait) + 50);
    return () => clearTimeout(t);
  }, [live, finished, cdOn, match.ts]);
  const counting = cdOn && !live && !finished;

  const share = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: `${home ? home.name : ''} – ${away ? away.name : ''}`, url });
      } catch (e) {
        /* annullata */
      }
    } else if (navigator.clipboard) navigator.clipboard.writeText(url);
  };

  return (
    <section className="safe-top px-4 pb-3">
      <div className="flex items-center gap-2">
        <button type="button" className="glass lglass press flex h-9 w-9 items-center justify-center rounded-full" aria-label="Indietro" onClick={() => goBack(navigate)}>
          <ChevronLeft size={19} />
        </button>
        <LeagueLink league={league} className="mx-auto flex items-center gap-2 transition-opacity active:opacity-60">
          <LeagueBadge league={league} size={20} />
          <span className="text-[12px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--ink-2)' }}>{league ? league.name : '—'}{match.seasonLabel ? ` · ${match.seasonLabel}` : ''}</span>
        </LeagueLink>
        <button type="button" className="glass lglass press flex h-9 w-9 items-center justify-center rounded-full" aria-label="Condividi" onClick={share}>
          <Share2 size={16} />
        </button>
      </div>

      <div className="glass mt-3 rounded-[28px] px-4 pb-4 pt-5" style={{ background: `linear-gradient(90deg, color-mix(in srgb, ${matchColors(home, away)[0]} 55%, transparent) 0%, transparent 38%, transparent 62%, color-mix(in srgb, ${matchColors(home, away)[1]} 50%, transparent) 100%), var(--glass-bg)` }}>
        <div className="flex items-start">
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <TeamLink team={home} className="flex flex-col items-center gap-2 transition-opacity active:opacity-60">
              <Crest team={home} size={54} />
              <span className="text-center text-[13px] font-semibold leading-tight">{home ? home.name : '—'}</span>
            </TeamLink>
            {!live && !finished ? <FormDots form={match.formOf ? match.formOf(match.homeId) : teamForm(match.homeId)} size={13} /> : null}
          </div>

          <div className={`flex ${counting ? 'w-[124px]' : 'w-[104px]'} flex-none flex-col items-center pt-3`}>
            {live || finished ? (
              <span className="title-xl tnum text-[32px]" style={{ color: live ? 'var(--live)' : 'var(--ink)' }}>{score}</span>
            ) : counting ? (
              <>
                <span className="text-[9.5px] font-extrabold uppercase tracking-[.12em]" style={{ color: 'var(--ink-3)' }}>Calcio d&apos;inizio tra</span>
                <KickoffCountdown ts={match.ts} onDone={() => setCdOn(false)} />
              </>
            ) : (
              <span className="title-xl tnum text-[30px]">{match.kickoff}</span>
            )}
            {live ? (
              <span className="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-bold" style={{ color: 'var(--live)' }}>
                <span className="live-dot" />
                {view.liveHalf ? 'Intervallo' : <LiveClock match={view} minute={view.minute} />}
              </span>
            ) : (
              <span className="mt-1.5 text-center text-[11px]" style={{ color: 'var(--ink-3)' }}>{counting ? `Oggi · ${match.kickoff}` : statusText}</span>
            )}
            {finished && match.seasonLabel ? <span className="tnum mt-0.5 text-center text-[10.5px]" style={{ color: 'var(--ink-3)' }}>{longDate(date)}</span> : null}
          </div>

          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <TeamLink team={away} className="flex flex-col items-center gap-2 transition-opacity active:opacity-60">
              <Crest team={away} size={54} />
              <span className="text-center text-[13px] font-semibold leading-tight">{away ? away.name : '—'}</span>
            </TeamLink>
            {!live && !finished ? <FormDots form={match.formOf ? match.formOf(match.awayId) : teamForm(match.awayId)} size={13} /> : null}
          </div>
        </div>

        {(live || finished) && (view.events || []).some((e) => e.type === 'goal') ? (
          <div className="mt-1 flex gap-3">
            <div className="min-w-0 flex-1"><Scorers events={view.events} side="home" align="left" /></div>
            <div className="min-w-0 flex-1"><Scorers events={view.events} side="away" align="right" /></div>
          </div>
        ) : (live || finished) && pending && view.score && (+view.score[0] || +view.score[1]) ? (
          <div className="mt-1 flex gap-3" aria-hidden="true">
            <div className="min-w-0 flex-1"><ScorersSkeleton n={+view.score[0] || 0} align="left" /></div>
            <div className="min-w-0 flex-1"><ScorersSkeleton n={+view.score[1] || 0} align="right" /></div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
