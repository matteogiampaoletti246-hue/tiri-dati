import CompSelect from '@/components/CompSelect';
import Dropdown from '@/components/archive/Dropdown';
import { seasonLabel } from '@/data/archive';
import { curSeasonLabel, plainSeasons } from '@/data/seasonOpts';


// Riga con la tendina della competizione e, accanto, quella delle stagioni (se ce ne sono di passate).
export default function CompSeasonBar({ comps, comp, onComp, allLabel = null, seasons = [], season, onSeason, noCur = false, allSeasons = false }) {
  const ps = plainSeasons(seasons);
  const opts = seasons.length || allSeasons ? [...(allSeasons ? [{ key: 'all', label: 'Tutte le stagioni' }] : []), ...(noCur ? [] : [{ key: 'cur', label: curSeasonLabel() }]), ...ps.map((s) => ({ key: s, label: seasonLabel(s) }))] : null;
  return (
    <div className="relative z-[25] flex items-center gap-2 px-4 pb-1 pt-3" data-no-swipe="true">
      {comps && comps.length ? <CompSelect inline options={comps} value={comp} onChange={onComp} allLabel={allLabel} /> : null}
      {opts ? <Dropdown options={opts} value={season || 'cur'} onChange={onSeason} width={190} /> : null}
    </div>
  );
}
