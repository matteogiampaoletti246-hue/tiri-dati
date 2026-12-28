import { useSyncExternalStore } from 'react';
import { MATCH_BY_ID } from './matches';
import { teamById, } from './teams';
import { playersByTeam, playerByFm } from './players';
import { norm } from './util';
import { FM_ID, curSeasonSync } from './archive';
import { archiveId, espnIdOfRow, espnPlayerId } from './archivePlayer';
import { roseOf } from './rose';
import { sameNameRow } from './playerPid';
import { RAW } from './load';
import { setSheetActive } from './sheetTick';

// competizioni di nazionali: Nations League A-D, Mondiali e qualificazioni
const isNatLg = (lid) => /^fm-(9806|9807|9808|9809|114|77|10195|10196|10197|10198|10199)$/.test(String(lid || ''));

// Stato condiviso della tendina giocatore (si apre da formazioni, riassunto, tiri…).
let state = null;
const subs = new Set();
const emit = () => subs.forEach((f) => f());
export const openPlayer = (p) => { state = p; setSheetActive(true); emit(); };
export const closePlayer = () => { state = null; setSheetActive(false); emit(); };
export const usePlayerSheet = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);

// Trova il giocatore dentro la partita (per id FotMob o per nome).
export function findInMatch(match, name, fmId) {
  if (!match) return null;
  const n = norm(name);
  for (const side of ['home', 'away']) {
    const lu = match.lineup && match.lineup[side];
    if (!lu) continue;
    const all = [...(lu.xi || []), ...(lu.bench || [])];
    const hit = all.find((p) => (fmId && String(p.fmId) === String(fmId)) || norm(p.name) === n || (p.rawName && norm(p.rawName) === n)) || all.find((p) => n && norm(p.name).split(' ').slice(-1)[0] === n.split(' ').slice(-1)[0] && norm(p.name)[0] === n[0]);
    if (hit) return { side, entry: hit, team: teamById(side === 'home' ? match.homeId : match.awayId), fmId: hit.fmId || fmId || null };
  }
  // nome diverso ("Tasos" / "Anastasios" Douvikas): stesso cognome, unico tra i giocatori della partita
  const sn = n.split(' ').slice(-1)[0];
  if (sn && sn.length > 2) {
    const c = [];
    ['home', 'away'].forEach((side) => { const lu = match.lineup && match.lineup[side]; if (lu) [...(lu.xi || []), ...(lu.bench || [])].forEach((p) => { if (norm(p.name).split(' ').slice(-1)[0] === sn) c.push({ side, p }); }); });
    if (c.length === 1) return { side: c[0].side, entry: c[0].p, team: teamById(c[0].side === 'home' ? match.homeId : match.awayId), fmId: c[0].p.fmId || fmId || null };
  }
  return null;
}

// id nel nostro archivio giocatori (per la scheda completa)
export function ourPlayerId(match, name, fmId) {
  const f = findInMatch(match, name, fmId);
  // giocatore solo ESPN (id negativo): scheda ESPN anche se il profilo "leggero" della Coppa lo ha gia' (28/12/2026, Pedro Goncalves)
  const ep = [f && f.fmId, fmId, f && f.entry && f.entry.fmId].find((x) => x && espnIdOfRow(x));
  if (ep) return espnPlayerId(espnIdOfRow(ep));
  if (f && f.entry.linkable) return f.entry.playerId;
  const teams = f ? [f.team] : [teamById(match && match.homeId), teamById(match && match.awayId)].filter(Boolean);
  const n = norm(name);
  for (const t of teams) {
    const p = playersByTeam(t.id).find((x) => norm(x.name) === n);
    if (p) return p.id;
  }
  // campionati e coppe aggiunti (e chiunque non sia nell'elenco principale): scheda costruita dall'archivio, id fm~<lega>~<stagione>~<id FotMob>
  const e = f && f.entry;
  let pid = (f && f.fmId) || fmId || (e && !e.linkable && /^-?\d+$/.test(String(e.playerId)) ? String(e.playerId) : null);
  if (!pid) {
    for (const t of teams) {
      const ro = roseOf(t);
      let r = ro && (ro.p || []).find((x) => norm(x[1]) === n);
      if (!r && ro) { const c = (ro.p || []).filter((x) => x[0] > 0 && sameNameRow(name, x[1])); if (c.length === 1) r = c[0]; }
      if (r) { pid = String(r[0]); break; }
    }
  }
  if (!pid) return null;
  // stesso giocatore gia' nell'elenco principale (id FotMob collegato da profili.py): un solo profilo, niente scheda d'archivio doppia
  const main = playerByFm(pid);
  if (main && !main.lite) return main.id;
  // riga di rosa solo ESPN (id negativo = -(2 miliardi + id ESPN), 28/12/2026: Pedro Goncalves, Fiorentina): scheda dai dati ESPN, come in Squadra > Rosa
  if (espnIdOfRow(pid)) return espnPlayerId(espnIdOfRow(pid));
  // giocatore di una nazionale (Nations League, qualificazioni) che ha un profilo di club: si apre la scheda del club (club + nazionale, tiri e ultime partite),
  // non una scheda d'archivio della sola nazionale senza dati (13/11/2026)
  if (main && main.lite && (isNatLg(match && match.leagueId) || isNatLg(((f && f.team) || teams[0] || {}).leagueId))) return main.id;
  // prima il campionato della squadra (banner e statistiche di campionato), poi la competizione della partita
  const team = (f && f.team) || teams[0];
  const cands = [team && team.leagueId, match && match.leagueId].filter(Boolean);
  for (const lid of cands) {
    const fm = FM_ID[lid];
    const sk = fm && ((RAW.extra && RAW.extra.sk && RAW.extra.sk[String(fm)]) || curSeasonSync(fm));
    if (fm && sk) return archiveId(fm, sk, pid);
  }
  if (match && match.archive && match.archive.sk) return archiveId(match.archive.fm, match.archive.sk, pid);
  return null;
}

export const matchOf = (id) => MATCH_BY_ID[id] || null;

// Cambio del giocatore: chi ha preso il suo posto (o chi ha sostituito). Gli eventi hanno il nome abbreviato ("S. Pontisso"), la formazione quello completo.
const nk2 = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export function sameAbbr(ev, full) {
  const a = nk2(ev), b = nk2(full);
  if (!a || !b) return false;
  if (a === b) return true;
  // iniziali ("S. Pontisso", "J. P. van Hecke", "E. J. Kroupi"): cognome in coda uguale e una delle iniziali = prima lettera del nome completo
  const m = a.match(/^((?:[a-z] )+)(.+)$/);
  if (m) return (' ' + b).endsWith(' ' + m[2]) && m[1].split(' ').includes(b[0]);
  if ((' ' + b).endsWith(' ' + a)) return true;
  const ta = a.split(' '), tb = b.split(' ');
  // un solo nome ("Nico", "Alysson"): e' una parola del nome completo
  if (ta.length === 1) return ta[0].length >= 3 && tb.includes(ta[0]);
  if (tb.length < 2) return false;
  // 07/12/2026: nome di battesimo accorciato dalla fonte ("Benja Dominguez" / "Benjamin Dominguez", "Li. Martinez" / "Lisandro Martinez"): stesso cognome
  // (almeno una parola dopo il nome in comune) e nome che inizia allo stesso modo; senza questo il cambio (SubStrip) non compariva per alcuni giocatori.
  if (!ta.slice(1).some((w) => w.length > 2 && tb.slice(1).includes(w))) return false;
  const [x, y] = ta[0].length <= tb[0].length ? [ta[0], tb[0]] : [tb[0], ta[0]];
  return x.length >= 2 && y.startsWith(x);
}
export function subPartner(match, roster, name) {
  const evs = (match && match.events) || [];
  let other = null, kind = null, minute = null;
  const out = evs.find((e) => e.type === 'sub' && e.inName && sameAbbr(e.name, name));
  if (out) { other = out.inName; kind = 'in'; minute = out.minute; }
  else { const inn = evs.find((e) => e.type === 'sub' && e.name && sameAbbr(e.inName, name)); if (inn) { other = inn.name; kind = 'out'; minute = inn.minute; } }
  if (!other) return null;
  const p = (roster || []).find((x) => x && x.name && (sameAbbr(other, x.name) || (x.rawName && sameAbbr(other, x.rawName))));
  return p ? { name: p.name, fmId: p.fmId, kind, minute, photo: p.photo || null } : null;
}

// Minuti giocati ricavati da formazione + cambi + rossi (usati quando la fonte non li da' o da' 0 per un titolare). Nomi abbreviati degli eventi
// abbinati con sameAbbr. Partita live: minuto attuale; finita: 90 (o l'ultimo minuto degli eventi oltre il 90). Non iniziata: null.
export function derivedMinutes(match, lu, idx, name) {
  if (!match || idx < 0 || !lu) return null;
  const finished = match.status === 'finished';
  if (match.status !== 'live' && !finished) return null;
  const mn = (x) => String(x == null ? '' : x).split('+').reduce((t, q) => t + (parseInt(q, 10) || 0), 0);
  const evs = match.events || [];
  let now;
  if (finished) now = Math.min(120, Math.max(90, ...evs.map((e) => mn(e.minute))));
  else now = match.liveHalf ? 45 : (Number(match.liveMinute) || 0);
  const nxi = lu.xi ? lu.xi.length : 0;
  const inEv = evs.find((e) => e.type === 'sub' && sameAbbr(e.inName, name));
  const outEv = evs.find((e) => e.type === 'sub' && sameAbbr(e.name, name));
  const redEv = evs.find((e) => e.type === 'red' && sameAbbr(e.name, name));
  let start = null;
  if (idx < nxi) start = 0; else if (inEv) start = mn(inEv.minute);
  if (start == null) return null;
  let end = now;
  if (outEv) end = Math.min(end, mn(outEv.minute));
  if (redEv) end = Math.min(end, mn(redEv.minute));
  return Math.max(0, end - start);
}
