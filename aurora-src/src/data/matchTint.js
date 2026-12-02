import { leagueTint, leagueById, PALETTE, LEAGUE_TINT } from './leagues';
import { countryCode } from './countries';
import FLAG_TINT from './flagTints.json';

// Colore delle schede di una partita = colore della finestra che la racchiude in Home (regola fissa):
// top campionati e coppe europee col colore scelto per loro; tutte le altre competizioni col colore dominante della bandiera del paese
// (`flagTints.json`, generato dalle bandiere di flag-icons per ogni paese dell'indice delle competizioni).
export function matchTint(leagueId, leagueObj) {
  // top campionati e coppe europee: colore scelto per loro; tutte le altre (anche le coppe nazionali): bandiera del paese, come la finestra in Home
  const own = LEAGUE_TINT[leagueId];
  if (own) return own;
  const L = leagueObj || leagueById(leagueId);
  const cc = countryCode(L);
  if (cc && FLAG_TINT[cc]) return FLAG_TINT[cc];
  return (PALETTE[leagueId] && PALETTE[leagueId].tint) || (L && L.tint) || leagueTint(leagueId);
}

// colori del banner della pagina competizione: per le competizioni con la tinta della bandiera il banner prende la stessa tinta della finestra in Home
// (scuro, vivo): finestra in Home e pagina della competizione hanno sempre lo stesso colore
export function bannerColors(league) {
  if (!league) return undefined;
  const t = matchTint(league.id, league);
  const m = /^#([0-9a-f]{6})$/i.exec(t || '');
  if (!m) return league.colors;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v, i) => Math.round(v * 0.3 + [5, 8, 15][i] * 0.7));
  return ['#' + ch.map((v) => v.toString(16).padStart(2, '0')).join(''), t];
}
