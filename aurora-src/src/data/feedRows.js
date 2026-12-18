// Righe del feed del giorno (giorni/<data>.json) viste dalla Home: [id, fm, utc, idCasa, idOspite, casa, ospite, punteggio, stato, ...].
// Servono quando una partita non e' ancora nel calendario archiviato della stagione (play-off o turno di coppa appena aggiunto,
// partita con id cambiato): la pagina partita si costruisce da qui e si apre comunque (regola "ogni partita in Home si apre").
import { lruSet } from '@/lib/lru';
import { dayFile } from './archive';

const ROWS = new Map();
export const rememberFeedRow = (r) => { if (r && r[0] != null && r[3] && r[4]) lruSet(ROWS, String(r[0]), r, 600); };
// riga gia' vista dalla Home (subito, senza caricare nulla): la pagina partita ne ricava la testata prima dei dati condivisi
export const peekFeedRow = (mid) => ROWS.get(String(mid)) || null;
// Risultato live CONDIVISO tra pagina partita e Home (18/12/2026, regola fissa): chi riceve per primo un risultato/minuto piu' nuovo lo pubblica qui
// e l'altro lo applica subito, cosi' Home e pagina partita mostrano sempre lo stesso risultato nello stesso istante.
// id = id FotMob della partita (lo stesso della riga della Home). Si calcola sempre con `fxScore` (data/fotmob.js).
const LIVE = new Map();
const LIVE_SUBS = new Set();
export const peekLive = (mid) => { const e = LIVE.get(String(mid)); return e && Date.now() - e.t < 20000 ? e : null; };
export function publishLive(mid, score, lt) {
  if (mid == null || !score || score[0] == null) return;
  const k = String(mid);
  const old = LIVE.get(k);
  const sum = score[0] + score[1];
  // un risultato piu' basso non sostituisce uno recente (gol annullato: dopo 45 s lo corregge la fonte)
  if (old && Date.now() - old.t < 45000 && old.score[0] + old.score[1] > sum) return;
  const same = old && old.score[0] === score[0] && old.score[1] === score[1] && old.lt === lt;
  LIVE.set(k, { score, lt, t: Date.now() });
  if (!same) LIVE_SUBS.forEach((f) => { try { f(k); } catch (e) { /* ignora */ } });
}
export const onLive = (f) => { LIVE_SUBS.add(f); return () => LIVE_SUBS.delete(f); };
const ROME = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' });
// riga ricordata, altrimenti cercata nei file dei giorni vicini a oggi (da ieri a +7: quelli che la Home puo' mostrare con partite non archiviate)
export async function feedRowFor(mid) {
  const k = String(mid);
  if (ROWS.has(k)) return ROWS.get(k);
  const days = [0, -1, 1, -2, 2, 3, 4, 5, 6, 7].map((d) => ROME.format(new Date(Date.now() + d * 86400000)));
  for (let i = 0; i < days.length; i += 3) {
    const files = await Promise.all(days.slice(i, i + 3).map((d) => dayFile(d).catch(() => null)));
    files.forEach((f) => ((f && f.m) || []).forEach(rememberFeedRow));
    if (ROWS.has(k)) return ROWS.get(k);
  }
  return null;
}
// riga del calendario (formato di arch/<fm>/<stagione>.json) ricavata dal feed
export const fixFromFeed = (r) => [String(r[0]), null, String(r[3]), String(r[4]), r[2], r[8] === 'f' ? r[7] : null, r[8] === 'f' ? 1 : 0, r[8] === 'f' || r[8] === 'l' ? 1 : 0, r[8] === 'c' ? 1 : 0, ...(r[9] ? [r[9]] : [])];
