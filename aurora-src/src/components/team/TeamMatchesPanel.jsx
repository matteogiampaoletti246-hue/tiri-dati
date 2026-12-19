import { useLayoutEffect, useMemo, useRef } from 'react';
import { ChevronUp } from 'lucide-react';
import TextFilter from '@/components/TextFilter';
import CompSeasonBar from '@/components/CompSeasonBar';
import { plainSeasons } from '@/data/seasonOpts';
import LeagueBadge from '@/components/LeagueBadge';
import MatchRow from '@/components/MatchRow';
import useAsync from '@/hooks/useAsync';
import { useArchAny } from '@/hooks/useArchFresh';
import { allTeamMatches } from '@/data/extras';
import { teamCompetitions } from '@/data/competitions';
import { useAnnounceComp, useTeamView, useSel, useCompIn, curSkOf } from '@/components/past/PastBits';
import { teamHistory, teamFmId } from '@/data/teamIndex';
import { ArchRow, fmtDate, dayKey } from '@/components/archive/parts';
import { FM_ID, loadSeason, teamIdByName, teamSeasons, sortSeasons, archIndex, seasonLabel } from '@/data/archive';
import { leagueById, leagueTint } from '@/data/leagues';
import { teamById } from '@/data/teams';
import { DATES, TODAY_INDEX, isoDate } from '@/data/matches';
import { dayLabel, longDate } from '@/lib/format';
import { tintGrad } from '@/lib/tint';
import { PanelSkeleton } from '@/components/PageSkeletons';

const CUP_FMS = [42, 73, 10216];
const LID_BY_FM = Object.fromEntries(Object.entries(FM_ID).map(([k, v]) => [v, k]));

// competizioni (id FotMob) da cercare nell'archivio per una squadra
const fmsFor = (team, comp) => (comp === 'all'
  ? [...new Set([FM_ID[team.leagueId], ...CUP_FMS].filter(Boolean))]
  : [FM_ID[comp]].filter(Boolean));

const dayHeadLive = (iso) => {
  const idx = DATES.findIndex((d) => isoDate(d) === iso);
  return idx >= 0 ? dayLabel(DATES[idx], TODAY_INDEX, idx) : longDate(new Date(`${iso}T12:00:00`));
};

// Raggruppa partite consecutive della stessa competizione: ogni gruppo e' un riquadro a pillola col colore di quella competizione.
function Pills({ items, row, dayHead }) {
  const groups = [];
  items.forEach((it) => {
    const g = groups[groups.length - 1];
    if (g && g.lid === it.lid) g.items.push(it); else groups.push({ lid: it.lid, items: [it] });
  });
  return (
    <div>
      {groups.map((g, gi) => {
        const lg = leagueById(g.lid);
        return (
          <section key={`${g.lid}-${gi}-${g.items[0].key}`} className="glass mx-4 mt-4 overflow-hidden rounded-[24px]" style={{ background: tintGrad(leagueTint(g.lid), 0x45), '--ring-c': leagueTint(g.lid) }}>
            <div className="flex items-center gap-2.5 px-4 pb-1 pt-3.5">
              {lg ? <LeagueBadge league={lg} size={20} /> : null}
              <span className="flex-1 truncate text-[12px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--ink)' }}>{lg ? lg.name : ''}</span>
              <span className="tnum text-[11px]" style={{ color: 'var(--ink-3)' }}>{g.items.length}</span>
            </div>
            {g.items.map((it, i) => (
              <div key={it.key} data-key={it.key}>
                {i === 0 || it.day !== g.items[i - 1].day ? <div className="px-4 pb-0.5 pt-2.5 text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--ink-3)', borderTop: '1px solid var(--hair-2)' }}>{dayHead(it.day)}</div> : null}
                {row(it)}
              </div>
            ))}
          </section>
        );
      })}
      <div className="h-6" />
    </div>
  );
}

// partite di una stagione passata: campionato e coppe europee dall'archivio, in ordine cronologico discendente
function PastSeason({ team, comp, sk, filter, asc = false }) {
  const { data, loading } = useAsync(async () => {
    const out = [];
    for (const fm of fmsFor(team, comp)) {
      const s = await loadSeason(fm, sk);
      if (!s || !s.teams) continue;
      const tid = teamIdByName(s.teams, team.name);
      if (!tid) continue;
      (s.fix || []).forEach((m) => {
        if (String(m[2]) !== String(tid) && String(m[3]) !== String(tid)) return;
        out.push({ key: `${fm}-${m[0]}`, day: dayKey(m[4]), date: String(m[4]), lid: LID_BY_FM[fm], fm, m, s, names: s.teams, tid, played: !!m[6] });
      });
    }
    return out;
  }, [team.name, comp, sk]);
  // stagione in corso: i risultati arrivati dopo (data/archive.js) sostituiscono le righe vecchie
  const ver = useArchAny();
  const list = useMemo(() => {
    const rows = new Map();
    const now = (it) => {
      if (!rows.has(it.s)) rows.set(it.s, new Map((it.s.fix || []).map((m) => [m[0], m])));
      const m = rows.get(it.s).get(it.m[0]) || it.m;
      return m === it.m ? it : { ...it, m, played: !!m[6] };
    };
    const l = (data || []).map(now).filter((it) => (filter === 'all' ? true : filter === 'results' ? it.played : !it.played));
    return l.sort((a, b) => ((filter === 'upcoming') !== asc ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
  }, [data, filter, ver, asc]);
  if (loading) return <PanelSkeleton rowH={64} />;
  if (!list.length) return <p className="px-5 py-14 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>Nessuna partita</p>;
  return <Pills items={list} dayHead={(d) => fmtDate(d)} row={(it) => <ArchRow m={it.m} names={it.names} fm={it.fm} sk={sk} tid={it.tid} />} />;
}

// Partite della stagione in corso che non sono in memoria: tutte le competizioni giocate quest'anno (indice tidx) dal calendario archiviato
// (competizioni d'archivio come Primera Federacion, Copa del Rey, FA Cup; squadre fm-<id>). Una squadra gioca una partita al giorno:
// un giorno gia' presente tra le partite in memoria non si ripete.
async function archCurrent(team, comp) {
  await archIndex();
  const hist = (await teamHistory(team)) || {};
  const lids = new Set(Object.keys(hist));
  if (team.leagueId && FM_ID[team.leagueId]) lids.add(team.leagueId);
  const out = [];
  await Promise.all([...lids].map(async (lid) => {
    if (comp !== 'all' && lid !== comp) return;
    const fm = FM_ID[lid];
    const sk = curSkOf(lid);
    if (!fm || !sk || (hist[lid] && !hist[lid].includes(sk) && lid !== team.leagueId)) return;
    const s = await loadSeason(fm, sk).catch(() => null);
    if (!s || !s.teams) return;
    const fid = teamFmId(team);
    const tid = teamIdByName(s.teams, team.name) || (fid && s.teams[String(fid)] ? String(fid) : null);
    if (!tid) return;
    (s.fix || []).forEach((m) => {
      if (String(m[2]) !== String(tid) && String(m[3]) !== String(tid)) return;
      const ts = new Date(m[4]).getTime();
      if (!Number.isFinite(ts)) return;
      out.push({ key: `${fm}-${m[0]}`, day: dayKey(m[4]), ts, lid, a: { m, s, fm, sk, tid } });
    });
  }));
  return out;
}
const doneOf = (it) => (it.a ? !!it.a.m[6] : it.m.status === 'finished');

// stagione in corso: "Tutte" parte dalle ultime due partite giocate (le precedenti si aprono col tasto) e prosegue con le prossime
function CurrentSeason({ teamId, comp, filter, pasts = [] }) {
  const team = teamById(teamId);
  const { data: arch } = useAsync(() => archCurrent(team, comp).catch(() => []), [teamId, comp]);
  const ver = useArchAny();
  // "Partite precedenti" aperte: si ricordano finche' la scheda resta nella pila (apro una partita e torno: la lista e' ancora aperta)
  const [more, setMore] = useSel(teamId, `more-${comp}`, false);
  // "Tutte le stagioni": sopra le partite di quest'anno si aggiungono, una stagione alla volta, quelle delle stagioni passate (dalla piu' recente)
  const [nOld, setNOld] = useSel(teamId, `old-${comp}`, 0);
  const box = useRef(null);
  const anchor = useRef(null);
  const { list, hidden } = useMemo(() => {
    // segnaposto del calendario squadre con la data vecchia di una partita spostata (19/12/2026): se l'archivio ha la partita vera (stessa coppia, entro 3 giorni) non si mostra due volte
    const nn = (x) => String((x && x.name) || x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    const dup = (m, it) => {
      if (Math.abs(it.ts - m.ts) > 3 * 86400000) return false;
      const h = teamById(m.homeId); const a = teamById(m.awayId);
      const [ah, aa] = [String(it.a.m[2]), String(it.a.m[3])];
      const tm = it.a.s.teams || {};
      return (String(teamFmId(h)) === ah || nn(h) === nn(tm[ah])) && (String(teamFmId(a)) === aa || nn(a) === nn(tm[aa]));
    };
    const mem = allTeamMatches(teamId).filter((m) => (comp === 'all' || m.leagueId === comp) && !(m.placeholder && (arch || []).some((it) => dup(m, it))));
    const days = new Set(mem.map((m) => m.date));
    // righe d'archivio aggiornate (risultati arrivati dopo: data/archive.js)
    const rows = new Map();
    const fresh = (it) => {
      if (!rows.has(it.a.s)) rows.set(it.a.s, new Map((it.a.s.fix || []).map((m) => [m[0], m])));
      const m = rows.get(it.a.s).get(it.a.m[0]) || it.a.m;
      return m === it.a.m ? it : { ...it, a: { ...it.a, m } };
    };
    const extra = (arch || []).filter((it) => !days.has(it.day)).map(fresh);
    const all = [...mem.map((m) => ({ key: m.id, day: m.date, ts: m.ts, lid: m.leagueId, m })), ...extra];
    const items = all.filter((it) => (filter === 'all' ? true : filter === 'results' ? doneOf(it) : !doneOf(it)));
    if (filter !== 'all') return { list: items.sort((a, b) => (filter === 'upcoming' ? a.ts - b.ts : b.ts - a.ts)), hidden: 0 };
    items.sort((a, b) => a.ts - b.ts);
    // la prima da giocare: una partita vecchia annullata/rinviata non conta (altrimenti "Partite precedenti" spariva e si apriva tutto)
    const fi = items.findIndex((it) => !doneOf(it) && it.ts >= Date.now() - 4 * 3600000);
    const start = Math.max(0, (fi < 0 ? items.length : fi) - 2);
    return { list: items, hidden: start };
  }, [teamId, comp, filter, arch, ver]);
  // aprendo le partite precedenti la pagina resta dov'era: la partita che guardavo non si sposta (si compensa l'altezza aggiunta sopra)
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = null;
    const el = box.current && box.current.querySelector(`[data-key="${a.key}"]`);
    if (el) { const d = el.getBoundingClientRect().top - a.top; if (Math.abs(d) > 0.5) window.scrollBy(0, d); }
  }, [more, nOld]);
  // partite d'archivio ancora in arrivo: mai "Nessuna partita" prima del tempo
  if (!list.length && !arch) return <PanelSkeleton rowH={64} />;
  if (!list.length) return <p className="px-5 py-14 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>Nessuna partita</p>;
  const shown = filter === 'all' && !more ? list.slice(hidden) : list;
  const open = () => {
    const first = shown[0];
    const el = first && box.current && box.current.querySelector(`[data-key="${first.key}"]`);
    anchor.current = el ? { key: first.key, top: el.getBoundingClientRect().top } : null;
    setMore(true);
  };
  const canOlder = pasts.length > nOld && filter !== 'upcoming' && (filter !== 'all' || more || hidden === 0);
  const older = () => {
    const first = box.current && box.current.querySelector('[data-key]');
    anchor.current = first ? { key: first.getAttribute('data-key'), top: first.getBoundingClientRect().top } : null;
    setNOld(nOld + 1);
  };
  return (
    <div ref={box}>
      {canOlder ? (
        <button type="button" onClick={older} className="press mx-auto mt-4 flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-bold" style={{ color: 'var(--accent)' }}>
          <ChevronUp size={15} />Stagione {seasonLabel(pasts[nOld])}
        </button>
      ) : null}
      {pasts.slice(0, nOld).reverse().map((sk) => (
        <div key={sk}>
          <div className="px-5 pt-5 text-[11px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--ink-3)' }}>Stagione {seasonLabel(sk)}</div>
          <PastSeason team={team} comp={comp} sk={sk} filter={filter} asc />
        </div>
      ))}
      {filter === 'all' && hidden > 0 && !more ? (
        <button type="button" onClick={open} className="press mx-auto mt-4 flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-bold" style={{ color: 'var(--accent)' }}>
          <ChevronUp size={15} />Partite precedenti ({hidden})
        </button>
      ) : null}
      <Pills items={shown} dayHead={dayHeadLive} row={(it) => (it.a ? <ArchRow m={it.a.m} names={it.a.s.teams} fm={it.a.fm} sk={it.a.sk} tid={it.a.tid} /> : <MatchRow match={it.m} teamId={teamId} />)} />
    </div>
  );
}

export default function TeamMatchesPanel({ teamId }) {
  const team = teamById(teamId);
  const [filter, setFilter] = useSel(teamId, 'mf', 'all');
  const { comp, setComp, season: sk, setSeason, comps, seasons, noCur } = useTeamView(team, 'mt', teamCompetitions(teamId), 'all', true);
  const tap = useAnnounceComp(teamId, comp, sk); // il banner segue competizione e stagione scelte
  const anim = useCompIn(`${comp}|${sk}|${filter}`);

  return (
    <div className="pt-0">
      <CompSeasonBar
        comps={comps}
        comp={comp}
        allLabel="Tutte le competizioni"
        onComp={tap(setComp)}
        seasons={seasons}
        season={sk}
        onSeason={tap(setSeason)}
        noCur={noCur}
        allSeasons
      />
      <div className="px-5 pt-2">
        <TextFilter
          options={[
            { value: 'all', label: 'Tutte' },
            { value: 'results', label: 'Risultati' },
            { value: 'upcoming', label: 'Programmate' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      <div key={`${comp}|${sk}|${filter}`} className={anim}>
        {sk === 'cur' || sk === 'all' ? <CurrentSeason teamId={teamId} comp={comp} filter={filter} pasts={sk === 'all' ? plainSeasons(seasons) : []} /> : <PastSeason team={team} comp={comp} sk={sk} filter={filter} />}
      </div>
    </div>
  );
}
