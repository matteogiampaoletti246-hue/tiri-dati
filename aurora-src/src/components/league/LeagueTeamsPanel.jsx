import { useState } from 'react';
import TextFilter from '@/components/TextFilter';
import StatLists from '@/components/stats/StatLists';
import { teamGrad } from '@/lib/tint';
import Crest from '@/components/Crest';
import { teamsOf } from '@/data/teams';
import { CATEGORY_DEFS, hasMetrics, metricOf, metricAgainst } from '@/data/standings';
import { comma } from '@/lib/format';

// VS: le stesse statistiche viste dal lato opposto (cio' che le avversarie fanno contro ogni squadra). Niente Difesa (e' gia' "subiti"),
// possesso, parate e il doppione fuorigiocoAvv (e' il lato opposto di Fuorigioco).
const VS_SKIP = ['difesa'];
const VS_SKIP_KEYS = ['possesso', 'parate', 'fuorigiocoAvv'];
const VS_TITLE = { gol: 'Gol subiti', xg: 'xG subiti', xgNoPen: 'xG senza rigori subiti', xgot: 'xGOT subiti', xgOpen: 'xG da azione subiti', xgSet: 'xG da palla inattiva subiti', tiri: 'Tiri concessi', tiriInPorta: 'Tiri in porta concessi', tiriFuori: 'Tiri fuori concessi', tiriFuoriArea: 'Tiri da fuori area concessi', occasioni: 'Occasioni nitide concesse', corner: 'Corner concessi', falli: 'Falli subiti', gialli: 'Gialli degli avversari', rossi: 'Rossi degli avversari', fuorigioco: 'Fuorigioco subiti', passaggi: 'Passaggi concessi', precisione: 'Precisione passaggi avversari', cross: 'Cross riusciti avversari' };

// Classifiche delle statistiche di squadra (medie a partita), come nella vecchia app.
export default function LeagueTeamsPanel({ leagueId }) {
  const [part, setPart] = useState(0);
  const [vs, setVs] = useState(0);
  // statistiche della competizione aperta (in Europa League quelle di coppa): prima si leggevano quelle del campionato di ogni
  // squadra, cosi' sparivano le squadre dei campionati senza statistiche (18 su 36) e le altre mostravano i numeri di campionato
  const teams = teamsOf(leagueId).filter((t) => hasMetrics(t.id, leagueId));
  const sections = [];
  CATEGORY_DEFS.forEach((cat) => {
    if (vs && VS_SKIP.includes(cat.key)) return;
    cat.metrics.forEach((mt) => {
      if (vs && VS_SKIP_KEYS.includes(mt.key)) return;
      const rows = teams
        .map((t) => ({ t, v: vs ? metricAgainst(t.id, mt.key, part, leagueId) : metricOf(t.id, mt.key, part, leagueId) }))
        .filter((r) => r.v !== null && r.v !== undefined)
        .sort((a, b) => b.v - a.v)
        .map(({ t, v }) => ({ id: t.id, to: `/squadra/${t.id}`, left: <Crest team={t} size={24} />, name: t.name, bg: teamGrad(t, 0x55), value: comma(v, 2) }));
      if (rows.length) sections.push({ id: (vs ? 'vs-' : '') + mt.key, group: cat.title, title: vs ? VS_TITLE[mt.key] || `${mt.label} avversari` : mt.label, rows });
    });
  });
  if (!teams.length) return null;
  return (
    <StatLists podium
      sections={sections}
      controls={(
        <div className="flex flex-col gap-2">
          <TextFilter options={[{ value: 0, label: 'Totale' }, { value: 1, label: 'Casa' }, { value: 2, label: 'Trasferta' }]} value={part} onChange={setPart} />
          <TextFilter options={[{ value: 0, label: 'Fatte' }, { value: 1, label: 'VS (subite)' }]} value={vs} onChange={setVs} />
        </div>
      )}
    />
  );
}
