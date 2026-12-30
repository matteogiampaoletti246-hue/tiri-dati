import { officialAllowed } from '@/data/lineupWindow';
// Formazioni della partita (nativo): campo con le due squadre, voti (giocata) o affidabilita' (non iniziata), allenatore, panchina,
// infortunati; formazione a soli nomi quando la fonte non da' il campo. Stessi dati del sito.
import { FlagN } from '../shared/FlagN';
import React, { useEffect, useRef, useState } from 'react';
import { faceFallback } from '@/data/faces';
import { View, Text, Pressable, Animated, Easing } from 'react-native';
import { InteractionManager } from '../shared/afterInteractions';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path, Text as SText } from 'react-native-svg';
import { BASE } from '@/data/load';
import { playerById, playerByFm, playersByTeam } from '@/data/players';
import { openPanel, matchStarted } from '@/data/playerPanel';
import { ourPlayerId, openPlayer } from '@/data/playerSheet';
import { playerFace } from '@/data/archive';
import { injuryOf, isOutOn, matchOuts } from '@/data/injuries';
import { playerReliability, loadPlayerFouls, warmFouls, TOP_STATS } from '@/data/topPlayers';
import { flagCodeOf } from '@/data/referees';
import { coachIdOf } from '@/data/rose';
import { lineupPending } from '@/data/fotmob';
import { scoreColorSmooth } from '@/lib/calc';
import { comma } from '@/lib/format';
import { teamColor } from '@/lib/tint';
import { TeamCrest, Panel, Segmented } from '../shared/ui';
import Dropdown from '../shared/Dropdown';
import StatIconN from '../shared/StatIconN';
import { BallIcon, BootIcon } from '../shared/Icons';
import { SubIcon } from './PartitaInfo';

const last = (n) => String(n || '').split(' ').slice(-1)[0];
const tone = (v) => (v == null ? 'rgba(128,128,128,.4)' : v >= 7.5 ? '#1FA45B' : v >= 7 ? '#5DBB3F' : v >= 6.5 ? '#E0B400' : v >= 6 ? '#E8892B' : '#E5484D');
const plOf = (p, match) => {
  const x = playerById(p.playerId) || (p.fmId ? playerByFm(p.fmId) : null);
  if (!x || !match) return x;
  const teams = [match.homeId, match.awayId];
  // partita tra nazionali: i numeri sono quelli della nazionale; partita di club: quelli del club
  if (!x.nat && x.natView && !teams.includes(x.teamId) && teams.includes(x.natView.teamId)) return x.natView;
  if (x.nat && x.club && !teams.includes(x.teamId) && teams.includes(x.club.teamId)) return x.club;
  return x;
};
// colore del nome squadra leggibile sul verde scuro: schiarito verso il bianco
const lighten = (c) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '').trim());
  if (!m) return '#fff';
  const n = parseInt(m[1], 16);
  const mix = (x) => Math.round(x * 0.55 + 255 * 0.45).toString(16).padStart(2, '0');
  return `#${mix(n >> 16)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
};
const tcol = (t) => lighten(t && t.colors && t.colors[0]);

function Face({ C, p, size = 46, team, ring }) {
  const [alt2, setAlt2] = useState(false);
  const [bad, setBad] = useState(false);
  const fb = faceFallback(p.photo);
  const cs = (team && team.colors) || ['#1B2C4E', '#0E1830'];
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2 }, ring ? { borderWidth: 2.5, borderColor: '#FFC83D', shadowColor: '#FFC83D', shadowOpacity: 0.55, shadowRadius: 7 } : null]}>
      <LinearGradient colors={[cs[0], cs[1] || cs[0]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: size / 2 }} />
      <View style={{ flex: 1, borderRadius: size / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'flex-end' }}>
        {p.photo && !bad ? <Image source={{ uri: alt2 && fb ? fb : p.photo }} style={{ width: size, height: size }} contentFit="cover" cachePolicy="memory-disk" onError={() => { if (!alt2 && fb) setAlt2(true); else setBad(true); }} /> : <Ionicons name="person" size={size * 0.8} color="rgba(255,255,255,.55)" style={{ marginBottom: -size * 0.08 }} />}
      </View>
    </View>
  );
}

// Eventi attorno al volto: cartellino in alto a sinistra, gol e assist a destra, cambio a sinistra in basso, capitano, stella.
function Events({ p, size, mvp, fs }) {
  const ab = { position: 'absolute' };
  const num = (n) => (n > 1 ? <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>{n}</Text> : null);
  return (
    <>
      {p.card ? <View style={[ab, { left: -7, top: -5, width: size * 0.62, height: size * 0.82, borderRadius: 2.5, backgroundColor: p.card === 'red' ? '#E5484D' : '#F2C230', borderWidth: 1, borderColor: 'rgba(0,0,0,.35)' }]} /> : null}
      {p.goals || p.assists ? (
        <View style={[ab, { left: fs - 2, top: -5, gap: 2 }]}>
          {p.goals ? <View style={{ flexDirection: 'row', alignItems: 'center' }}><BallIcon size={size} />{num(p.goals)}</View> : null}
          {p.assists ? <View style={{ flexDirection: 'row', alignItems: 'center' }}><BootIcon size={size} />{num(p.assists)}</View> : null}
        </View>
      ) : null}
      {p.subOut ? <View style={[ab, { left: -size + 6, bottom: 2 }]}><SubIcon size={size} /></View> : null}
      {p.captain ? <View style={[ab, { left: fs - 3, bottom: 3, width: size * 0.95, height: size * 0.95, borderRadius: size, backgroundColor: '#F2C230', alignItems: 'center', justifyContent: 'center' }]}><Text style={{ fontSize: size * 0.58, fontWeight: '800', color: '#222' }}>C</Text></View> : null}
      {mvp ? <Text style={[ab, { left: fs / 2 - 7, top: -13, color: '#FFC83D', fontSize: 14 }]}>★</Text> : null}
    </>
  );
}

// Voto in partita (colori a fasce) o affidabilita' (scala del Calcolatore, bagliore azzurro da 8,8)
function Badge({ v, pre, inline }) {
  const [shown, setShown] = useState(v);
  const [prev, setPrev] = useState(v);
  const t = useRef(new Animated.Value(1)).current;
  const from = useRef(v);
  const wait = v === 'load'; // voti dei falli ancora in calcolo: scheletro, mai i voti della statistica di prima
  useEffect(() => {
    if (wait) { setShown(null); setPrev(null); from.current = null; return undefined; }
    if (!pre || v == null || v === 'NC') { setShown(v); setPrev(v); from.current = v === 'NC' ? null : v; return undefined; }
    // dopo lo scheletro (primo arrivo dei voti dei falli) i numeri salgono/scendono e i colori cambiano gradualmente partendo dal centro della scala; la sola animazione locale del badge (420 ms), non tocca il caricamento
    const f = from.current == null ? (pre ? 5 : v) : from.current;
    if (f === v) { setShown(v); return undefined; }
    setPrev(f);
    t.setValue(0);
    const id = t.addListener(({ value }) => setShown(f + (v - f) * value));
    Animated.timing(t, { toValue: 1, duration: 420, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start(() => { from.current = v; setShown(v); });
    return () => { t.removeListener(id); from.current = v; };
  }, [v, pre]);
  if (wait) {
    const sk = inline ? { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 } : { position: 'absolute', alignSelf: 'center', top: '100%', marginTop: 2, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1, borderWidth: 1.5, borderColor: 'rgba(0,0,0,.4)' };
    return <View style={[sk, { backgroundColor: 'rgba(128,128,128,.45)' }]}><Text style={{ color: 'transparent', fontSize: inline ? 11 : 10.5, fontWeight: '800' }}>0,0</Text></View>;
  }
  if (v == null) return null;
  if (v === 'NC') {
    const nc = inline ? { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 } : { position: 'absolute', alignSelf: 'center', top: '100%', marginTop: 2, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1, borderWidth: 1.5, borderColor: 'rgba(0,0,0,.4)' };
    return <View style={[nc, { backgroundColor: 'rgba(128,128,128,.7)' }]}><Text style={{ color: '#fff', fontSize: inline ? 11 : 10.5, fontWeight: '800' }}>NC</Text></View>;
  }
  const cur = shown == null ? v : shown;
  const bg = pre ? scoreColorSmooth(cur) : tone(v);
  const glow = pre && cur >= 8.8 ? { shadowColor: '#38BDF8', shadowOpacity: Math.min(0.85, (cur - 8.8) / 0.4), shadowRadius: 6 } : null;
  const st = inline ? { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 } : { position: 'absolute', alignSelf: 'center', top: '100%', marginTop: 2, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1, borderWidth: 1.5, borderColor: 'rgba(0,0,0,.4)' };
  return <View style={[st, { backgroundColor: bg }, glow]}><Text style={{ color: '#fff', fontSize: inline ? 11 : 10.5, fontWeight: '800' }}>{comma(cur, 1)}</Text></View>;
}

// croce rossa: solo infortunati/squalificati veri (non "fuori dai convocati"); mai sui titolari delle formazioni ufficiali (05/12/2026)
const injuryKind = (id) => { const i = injuryOf(id); return i && i.kind !== 'abs' ? i : null; };
function PitchNode({ C, p, team, val, match, compact, mvp, pre, openRoute }) {
  const size = compact ? 40 : 46;
  const ic = compact ? 14 : 16;
  return (
    <PlayerTap match={match} p={p} openRoute={openRoute} style={{ flex: 1, maxWidth: 72, alignItems: 'center' }}>
      <View style={{ width: size, height: size }}>
        <Face C={C} p={p} team={team} size={size} ring={mvp} />
        <Events p={p} size={ic} fs={size} mvp={mvp} />
        <Badge v={val} pre={pre} />
        {match.status === 'scheduled' && !match.officialXI && p.playerId && injuryKind(p.playerId) ? <View style={{ position: 'absolute', left: -4, top: -4, width: 14, height: 14, borderRadius: 7, backgroundColor: '#E5484D', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="add" size={11} color="#fff" /></View> : null}
      </View>
      <Text numberOfLines={1} style={{ marginTop: 24, maxWidth: '100%', color: '#fff', fontSize: 10.5, fontWeight: '700', backgroundColor: 'rgba(0,0,0,.32)', borderRadius: 999, paddingHorizontal: 6, overflow: 'hidden' }}>{last(p.name)}</Text>
    </PlayerTap>
  );
}

// riga/nodo toccabile: apre pannello o scheda come PlayerLinkN, ma con un contenitore View
function PlayerTap({ match, p, openRoute, style, children }) {
  const go = () => {
    if (!p.name) return;
    if (matchStarted(match)) { openPlayer({ matchId: match.id, name: p.name, fmId: p.fmId }); return; }
    const id = ourPlayerId(match, p.name, p.fmId);
    if (id) openPanel(id);
  };
  return <Pressable onPress={go} style={style}>{children}</Pressable>;
}

function rowsOf(lineup) {
  const xi = lineup.xi;
  const rows = [[xi[0]]];
  let idx = 1;
  let counts = lineup.formation.rows;
  // file incomplete (somma diversa dai giocatori in campo): mai il solo portiere, si seguono i numeri del modulo o, senza modulo valido, una sola fila
  if (counts.reduce((a, b) => a + b, 0) !== xi.length - 1) {
    const nums = String(lineup.formation.label || '').split('-').map(Number);
    counts = nums.length >= 3 && nums.every((n) => n > 0) && nums.reduce((a, b) => a + b, 0) === xi.length - 1 ? nums : [xi.length - 1];
  }
  counts.forEach((c) => { rows.push(xi.slice(idx, idx + c)); idx += c; });
  return rows;
}

const ROW = 86;
const GAP = 34;
function DualPitch({ C, lh, la, home, away, valOf, match, mvpId, pre, openRoute }) {
  const rh = lh ? rowsOf(lh).map((r) => [...r].reverse()) : [];
  const ra = la ? rowsOf(la).reverse() : [];
  const h = (rh.length + ra.length) * ROW + GAP + 52;
  const line = 'rgba(255,255,255,.2)';
  const half = (rows, team, bottom) => (
    <View style={{ height: rows.length * ROW, justifyContent: 'space-between' }}>
      {rows.map((row, ri) => (
        <View key={ri} style={{ height: ROW, flexDirection: 'row', alignItems: bottom ? 'flex-end' : 'flex-start', justifyContent: 'space-around', gap: 4 }}>
          {row.map((p) => <PitchNode key={p.playerId || p.name} C={C} match={match} p={p} team={team} val={valOf(p)} compact={row.length >= 5} mvp={!!mvpId && p.playerId === mvpId} pre={pre} openRoute={openRoute} />)}
        </View>
      ))}
    </View>
  );
  return (
    <View style={{ height: h, paddingTop: 26, borderRadius: 24, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,.12)' }}>
      <LinearGradient colors={['#12301f', '#0f2a1b']} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center' }}><View style={{ width: '56%', height: 86, borderWidth: 1.5, borderTopWidth: 0, borderColor: line, borderBottomLeftRadius: 10, borderBottomRightRadius: 10 }} /></View>
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'flex-end' }}><View style={{ width: '56%', height: 86, borderWidth: 1.5, borderBottomWidth: 0, borderColor: line, borderTopLeftRadius: 10, borderTopRightRadius: 10 }} /></View>
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 1, backgroundColor: line }} />
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}><View style={{ width: 92, height: 92, borderRadius: 46, borderWidth: 1.5, borderColor: line }} /></View>
      <Text numberOfLines={1} style={{ position: 'absolute', left: 12, top: 10, maxWidth: '60%', zIndex: 2, color: tcol(home), fontSize: 11.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' }}>{home ? home.name : ''}</Text>
      <Text numberOfLines={1} style={{ position: 'absolute', right: 12, bottom: 10, maxWidth: '60%', zIndex: 2, color: tcol(away), fontSize: 11.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' }}>{away ? away.name : ''}</Text>
      <View style={{ paddingHorizontal: 6 }}>
        {half(rh, home)}
        <View style={{ height: GAP }} />
        {half(ra, away, true)}
      </View>
    </View>
  );
}

function CoachPill({ C, lineup, team }) {
  const [cid, setCid] = useState(null);
  const cname = lineup && lineup.coach;
  const own = lineup && lineup.coachId;
  useEffect(() => {
    let off = false;
    setCid(null);
    if (!own && cname) coachIdOf(team, cname).then((i) => { if (!off) setCid(i); }).catch(() => {});
    return () => { off = true; };
  }, [own, cname, team && team.id]);
  if (!lineup || !lineup.coach) return null;
  lineup = own ? lineup : { ...lineup, coachId: cid };
  const c = (team && team.colors) || ['#1B2C4E', '#0E1830'];
  const cc = lineup.coachCc ? flagCodeOf(lineup.coachCc) : '';
  return (
    <View style={{ borderRadius: 999, overflow: 'hidden', flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingLeft: 6, paddingRight: 20 }}>
      <LinearGradient colors={[c[0], c[1] || c[0]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.4 }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
      <View style={{ width: 44, height: 44, borderRadius: 22, overflow: 'hidden', backgroundColor: 'rgba(0,0,0,.25)', alignItems: 'center', justifyContent: 'flex-end' }}>
        {lineup.coachId ? <Image source={{ uri: `https://images.fotmob.com/image_resources/playerimages/${lineup.coachId}.png` }} style={{ width: 44, height: 44 }} contentFit="cover" cachePolicy="memory-disk" /> : <Ionicons name="person" size={34} color="rgba(255,255,255,.55)" />}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: 'rgba(255,255,255,.75)', fontSize: 10.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' }}>Allenatore</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text numberOfLines={1} style={{ color: '#fff', fontSize: 15, fontWeight: '800', flexShrink: 1 }}>{lineup.coach}</Text>
          {cc ? <FlagN code={cc} size={18} /> : null}
        </View>
      </View>
    </View>
  );
}

function Bench({ C, lineup, team, valOf, match, pre, openRoute, title = 'Panchina' }) {
  if (!lineup || !lineup.bench || !lineup.bench.length) return null;
  return (
    <Panel C={C} style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
      <Text style={{ color: C.ink, fontSize: 12.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4 }}>{title}</Text>
      {lineup.bench.map((p, i) => (
        <PlayerTap key={String(p.playerId) + i} match={match} p={p} openRoute={openRoute} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: C.hair }}>
          <Face C={C} p={p} team={team} size={36} />
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: C.ink, fontSize: 13.5, fontWeight: '700' }}><Text style={{ color: C.ink3 }}>{p.number} </Text>{p.name}</Text>
            {p.subIn ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><SubIcon size={11} /><Text style={{ color: C.good, fontSize: 10.5 }}>{p.subIn}'</Text></View> : null}
          </View>
          <Badge v={valOf(p)} pre={pre} inline />
        </PlayerTap>
      ))}
    </Panel>
  );
}

function injuredOf(team, lineup, match) {
  if (!team) return [];
  const seen = new Set();
  const out = [];
  const add = (pl) => {
    if (!pl || seen.has(pl.id) || pl.teamId !== team.id) return;
    const i0 = injuryOf(pl.id);
    if (i0 && i0.kind === 'abs') return; // "Fuori dai convocati da N partite" non e' un infortunio: fuori dall'elenco (04/12/2026)
    seen.add(pl.id);
    if (!isOutOn(pl.id, match.date)) return;
    const i = injuryOf(pl.id);
    if (i) out.push({ pl, i });
  };
  playersByTeam(team.id).forEach(add);
  if (lineup) [...(lineup.xi || []), ...(lineup.bench || [])].forEach((p) => add(plOf(p)));
  const have = new Set(out.map((o) => o.pl.fmId || o.pl.fm).filter(Boolean));
  matchOuts(team.fmId, match.date).forEach((x) => {
    if (!x.f || have.has(x.f)) return;
    const pl = playerByFm(x.f);
    if (pl && seen.has(pl.id)) return;
    have.add(x.f);
    out.push({ pl: pl || { id: `fm${x.f}`, name: x.n, photo: playerFace(x.f), ext: true }, i: x.i, ext: !pl });
  });
  return out.sort((a, b) => (a.ext ? 1 : 0) - (b.ext ? 1 : 0) || (b.pl.minutes || 0) - (a.pl.minutes || 0));
}

// Panchina delle formazioni probabili (19/12/2026, come il sito): tutti gli altri giocatori della rosa (non titolari, non infortunati/squalificati) con minuti in stagione,
// stessa riga della panchina vera e voto di affidabilita' che cambia con statistica e linea come per i titolari.
function restOf(team, lineup, match) {
  if (!team) return [];
  const xi = new Set(((lineup && lineup.xi) || []).map((p) => { const pl = plOf(p, match); return pl ? pl.id : p.playerId; }));
  const out = new Set(injuredOf(team, lineup, match).map((o) => o.pl.id));
  return playersByTeam(team.id)
    .filter((pl) => !xi.has(pl.id) && !out.has(pl.id) && (pl.minutes || 0) > 0)
    .sort((a, b) => (b.minutes || 0) - (a.minutes || 0))
    .map((pl) => ({ playerId: pl.id, name: pl.name, fmId: pl.fmId || pl.fm, photo: pl.photo, number: pl.number || '' }));
}
const withRest = (lineup, team, match, pre) => (pre && lineup && !(lineup.bench && lineup.bench.length) ? { ...lineup, bench: restOf(team, lineup, match) } : lineup);

function Injured({ C, list, team }) {
  if (!list.length) return null;
  return (
    <View style={{ borderRadius: 24, overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderColor: 'rgba(229,72,77,.40)', backgroundColor: 'rgba(229,72,77,.10)' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#E5484D', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="add" size={14} color="#fff" /></View>
        <Text style={{ color: C.ink, fontSize: 12.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' }}>Infortunati</Text>
      </View>
      {list.map(({ pl, i }, k) => (
        <Pressable key={pl.id} onPress={() => { if (!pl.ext) openPanel(pl.id); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderTopWidth: k ? 1 : 0, borderTopColor: C.hair }}>
          <Face C={C} p={pl} team={team} size={36} />
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: C.ink, fontSize: 13.5, fontWeight: '700' }}>{pl.name}</Text>
            <Text numberOfLines={1} style={{ color: C.ink3, fontSize: 11 }}>{i.reason}{i.label ? ` · Rientro: ${i.label}` : ''}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const hasSide = (l) => !!(l && (l.coach || (l.bench && l.bench.length)));
function SidePicker({ C, lh, la, home, away, valOf, match, pre, openRoute, benchTitle }) {
  const sides = [[lh, home], [la, away]].map(([l, t], i) => ({ l, t, i, inj: pre ? injuredOf(t, l, match) : [] })).filter((x) => hasSide(x.l) || x.inj.length);
  const [sel, setSel] = useState(0);
  const cur = sides.length > 1 ? Math.min(sel, sides.length - 1) : 0;
  if (!sides.length) return null;
  const x = sides[cur];
  return (
    <View style={{ paddingHorizontal: 16 }}>
      {sides.length > 1 ? (
        <View style={{ flexDirection: 'row', backgroundColor: C.chip, borderRadius: 999, padding: 4, marginBottom: 12 }}>
          {sides.map((s, k) => (
            <Pressable key={s.i} onPress={() => setSel(k)} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 999, backgroundColor: cur === k ? C.thumb : 'transparent', borderWidth: cur === k ? 1 : 0, borderColor: C.thumbBd }}>
              <TeamCrest team={s.t} size={22} C={C} />
              <Text numberOfLines={1} style={{ color: cur === k ? C.ink : C.ink3, fontSize: 13, fontWeight: '800', flexShrink: 1 }}>{s.t ? s.t.name : ''}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={{ gap: 12 }}>
        <CoachPill C={C} lineup={x.l} team={x.t} />
        {pre ? <Injured C={C} list={x.inj} team={x.t} /> : null}
        <Bench C={C} lineup={x.l} team={x.t} valOf={valOf} match={match} pre={pre} openRoute={openRoute} title={benchTitle} />
        {pre ? null : <Injured C={C} list={x.inj} team={x.t} />}
      </View>
    </View>
  );
}

const okSide = (l) => !!(l && l.xi && l.xi.length && l.formation);
const okList = (l) => !!(l && l.list && l.list.length === 11);
export const hasLineups = (view) => {
  const l = view.lineup;
  if (!l) return false;
  return (okSide(l.home) && okSide(l.away)) || (okList(l.home) && okList(l.away));
};

// ── Formazione a soli nomi: due colonne, maglietta nel colore della squadra col numero, portiere col colore evidenziatore.
const rgbOf = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '').trim()); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const lumOf = (rgb) => (rgb ? (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 : 0);
const yellowish = (rgb) => !!rgb && rgb[0] > 150 && rgb[1] > 150 && rgb[2] < 120;
function Shirt({ fill, ink, n, size = 26 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 30">
      <Path d="M8 3 L12 1 Q16 4 20 1 L24 3 L29 9 L25 13 L23 11 L23 28 L9 28 L9 11 L7 13 L3 9 Z" fill={fill} stroke="rgba(0,0,0,.25)" strokeWidth="0.8" />
      {n != null && n !== '' ? <SText x="16" y="21" textAnchor="middle" fontSize={String(n).length > 2 ? 8 : 10} fontWeight="800" fill={ink}>{String(n)}</SText> : null}
    </Svg>
  );
}
function ListColumn({ C, lineup, team, match, right, openRoute }) {
  const c = (team && team.colors && team.colors[0]) || '#1B2C4E';
  const rgb = rgbOf(c);
  const ink = lumOf(rgb) > 0.6 ? '#111' : '#fff';
  const gkFill = yellowish(rgb) ? C.gkAlt : C.gk;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6, justifyContent: right ? 'flex-end' : 'flex-start' }}>
        {right ? null : <TeamCrest team={team} size={20} C={C} />}
        <Text numberOfLines={1} style={{ color: C.ink2, fontSize: 11.5, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', flexShrink: 1 }}>{team ? team.name : ''}</Text>
        {right ? <TeamCrest team={team} size={20} C={C} /> : null}
      </View>
      {lineup.list.map((p, i) => (
        <PlayerTap key={p.name + i} match={match} p={p} openRoute={openRoute} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, borderTopWidth: i ? 1 : 0, borderTopColor: C.hair }}>
          <Shirt fill={p.gk ? gkFill : c} ink={p.gk ? C.gkInk : ink} n={p.number} />
          <Text numberOfLines={1} style={{ color: C.ink, fontSize: 13, fontWeight: '700', flexShrink: 1 }}>{p.name}</Text>
        </PlayerTap>
      ))}
    </View>
  );
}

const LINES = { tiri: [0.5, 1.5, 2.5, 3.5], porta: [0.5, 1.5, 2.5], fc: [0.5, 1.5, 2.5], fs: [0.5, 1.5, 2.5] };
const FOUL_LINES = [0.5, 1.5, 2.5];
const Chip = ({ C, on, onPress, children }) => (
  <Pressable onPress={onPress} style={{ paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, backgroundColor: on ? C.thumb : C.chip, borderWidth: on ? 1 : 0, borderColor: C.thumbBd }}>
    <Text style={{ color: on ? C.ink : C.ink3, fontSize: 12.5, fontWeight: '700' }}>{children}</Text>
  </Pressable>
);

export default function Formazioni({ C, match, view, home, away, pre, openRoute }) {
  const lh = view.lineup ? view.lineup.home : null;
  const la = view.lineup ? view.lineup.away : null;
  const okH = okSide(lh);
  const okA = okSide(la);
  const [stat, setStat] = useState('tiri');
  const [line, setLine] = useState(1.5);
  const [fouls, setFouls] = useState({});
  const isF = stat === 'fc' || stat === 'fs';
  const lastV = useRef({});
  const foulsDone = useRef({}); // statistiche dei falli gia' calcolate per tutti i giocatori (non si rifanno cambiando statistica e tornando)
  const noLine = pre && !hasLineups(view);
  const lhB = withRest(lh || (noLine ? {} : null), home, match, pre);
  const laB = withRest(la || (noLine ? {} : null), away, match, pre);
  const players = [lhB, laB].flatMap((l) => (l ? [...(l.xi || []), ...(l.bench || [])] : []));
  const pk = players.map((p) => p.playerId).join(',');
  // file dei falli e dei ruoli caricati in anticipo (a pagina ferma, senza calcolare nulla) appena si apre una partita non iniziata: scegliendo Falli commessi/subiti
  // restano solo i calcoli e i voti compaiono in 1-2 s tutti insieme
  useEffect(() => {
    if (!pre || !pk) return undefined;
    let on = true;
    let tm = 0;
    const h = InteractionManager.runAfterInteractions(() => {
      tm = setTimeout(() => {
        if (!on) return;
        const all = players.map((p) => plOf(p, match)).filter((x) => x);
        [lhB, laB].forEach((l, i) => {
          const first = l ? [...(l.xi || []), ...(l.bench || [])].map((p) => plOf(p, match)).find((x) => x) : null;
          if (first) warmFouls(first, match.date, i === 0 ? all : []);
        });
      }, 350);
    });
    return () => { on = false; clearTimeout(tm); h.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pre, pk]);
  // voti dei falli (commessi e subiti): si calcolano SUBITO all'apertura delle formazioni, uno dopo l'altro (prima quello scelto), non quando si cambia statistica:
  // cambiando statistica o linea i voti sono gia' pronti e si aggiornano all'istante con l'animazione (prima 7-8 s di caricamento file e calcolo)
  useEffect(() => {
    // solo quando si sceglie davvero Falli commessi/subiti: all'apertura (o con la pagina solo vicina) non parte nessun calcolo, la Home e i tasti restano liberi
    if (!pre || !isF) return undefined;
    let on = true;
    const order = [stat, stat === 'fc' ? 'fs' : 'fc']; // prima quella scelta, poi l'altra: passando da Commessi a Subiti i voti sono gia' pronti
    const start = InteractionManager.runAfterInteractions(async () => {
      for (const k of order) {
        if (!on) return;
        if (foulsDone.current[k]) continue;
        // con i file gia' caricati (`warmFouls`) ogni giocatore costa pochi ms: a blocchi di 8 con una pausa breve il tocco resta libero;
        // i voti di TUTTI i giocatori compaiono insieme (un solo aggiornamento), finche' non sono pronti restano gli scheletri
        const m = {};
        try {
          const rows = [];
          for (let i = 0; i < players.length && on; i += 8) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 12));
            // eslint-disable-next-line no-await-in-loop
            rows.push(...(await Promise.all(players.slice(i, i + 8).map((p) => {
              const pl = plOf(p, match);
              return pl ? loadPlayerFouls(pl, match.date, FOUL_LINES, k).catch(() => null) : Promise.resolve(null);
            }))));
          }
          if (!on) return;
          players.forEach((p, i) => { m[p.playerId] = rows[i]; });
          setFouls((f) => ({ ...f, [k]: m }));
        } catch (e) {
          // calcolo fallito: gli scheletri non restano per sempre, chi non ha voto non mostra niente
          if (!on) return;
          players.forEach((p) => { m[p.playerId] = null; });
          setFouls((f) => ({ ...f, [k]: m }));
        }
        if (!on) return;
        foulsDone.current[k] = true;
      }
    });
    return () => { on = false; start.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pre, pk, isF ? stat : '']);
  const valOf = (p) => {
    const pl = plOf(p, match);
    if (pre) {
      if (!pl) return null;
      if (pl.qualified === false) return 'NC'; // pochi minuti: bollino grigio NC al posto del voto
      if (isF) {
        const tab = fouls[stat];
        if (!tab || !(p.playerId in tab)) return 'load';
        const row = tab[p.playerId];
        const v = row ? row[FOUL_LINES.indexOf(line)] : null;
        return v == null ? null : v;
      }
      const r = playerReliability(pl, match.date, line, true, stat === 'porta' ? 'inPorta' : 'totali');
      lastV.current[p.playerId] = r ? r.voto : null;
      return r ? r.voto : null;
    }
    return p.rating;
  };
  const onStat = (k) => { setStat(k); setLine((l) => (LINES[k].includes(l) ? l : 2.5)); };
  const official = (okH || okA) && (lh || la).confirmed !== false && view.lineupType !== undefined && /^(standard|official|confirm)/i.test(String(view.lineupType || '')) && officialAllowed({ status: pre ? 'scheduled' : 'live', ts: (view && view.ts) || (match && match.ts) }); // ufficiale solo da 1h15 prima (regola fissa)
  let mvpId = null;
  if (!pre) {
    let best = 0;
    [lh, la].forEach((l) => l && [...(l.xi || []), ...(l.bench || [])].forEach((p) => { if (p.rating != null && p.rating > best) { best = p.rating; mvpId = p.playerId; } }));
  }
  const title = pre ? (official ? 'Formazione ufficiale' : 'Formazione probabile') : 'Formazioni';
  const labels = okH && okA && (lh.formation.label || la.formation.label) ? (
    <Text style={{ marginTop: 4, fontSize: 13, fontWeight: '800', textAlign: 'center' }}>
      <Text style={{ color: C.ink2 }}>{lh.formation.label}</Text>
      {lh.formation.label && la.formation.label ? <Text style={{ color: C.ink3 }}>  ·  </Text> : null}
      <Text style={{ color: C.ink2 }}>{la.formation.label}</Text>
    </Text>
  ) : null;
  // formazioni in arrivo (11/12/2026): scheletro con la forma della scheda vera, mai "non disponibili" mentre carica
  if (!hasLineups(view) && lineupPending(match)) {
    const sk = (h, r, w) => <View style={{ height: h, width: w || '100%', borderRadius: r, backgroundColor: C.skBase }} />;
    return (
      <View style={{ gap: 16, paddingTop: 12, paddingBottom: 24, paddingHorizontal: 16 }}>
        {sk(430, 24)}
        <View style={{ flexDirection: 'row', gap: 8 }}><View style={{ flex: 1 }}>{sk(52, 26)}</View><View style={{ flex: 1 }}>{sk(52, 26)}</View></View>
        {sk(64, 20)}
        {sk(150, 24)}
      </View>
    );
  }
  if (noLine && ((lhB && lhB.bench && lhB.bench.length) || (laB && laB.bench && laB.bench.length))) {
    return (
      <View style={{ gap: 20, paddingTop: 12, paddingBottom: 24 }}>
        <View style={{ paddingHorizontal: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
              <Dropdown C={C} options={TOP_STATS} value={stat} onChange={onStat} side="left" width={222} compact pillKey="short" style={{ maxWidth: '100%' }} icon={(o, col) => <StatIconN k={o.icon} size={16} color={col} />} />
            </View>
            <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
              <Dropdown C={C} options={LINES[stat].map((l) => ({ value: l, label: `Over ${String(l).replace('.', ',')}`, short: String(l).replace('.', ',') }))} value={line} onChange={setLine} side="right" width={140} compact pillKey="short" style={{ maxWidth: '100%' }} />
            </View>
          </View>
          <Text style={{ color: C.ink3, fontSize: 14, fontWeight: '700', textAlign: 'center', marginTop: 12 }}>Formazioni non ancora disponibili</Text>
        </View>
        <SidePicker C={C} lh={lhB} la={laB} home={home} away={away} valOf={valOf} match={match} pre={pre} openRoute={openRoute} benchTitle="Giocatori" />
      </View>
    );
  }
  if (!hasLineups(view)) return <View style={{ paddingVertical: 56, paddingHorizontal: 24, alignItems: 'center' }}><Text style={{ color: C.ink3, fontSize: 15, fontWeight: '700', textAlign: 'center' }}>Formazioni non ancora disponibili</Text></View>;
  return (
    <View style={{ gap: 20, paddingTop: 12, paddingBottom: 24 }}>
      {okH && okA ? (
        <View style={{ paddingHorizontal: 16 }}>
          {pre ? (
            <View style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                  <Dropdown C={C} options={TOP_STATS} value={stat} onChange={onStat} side="left" width={222} compact pillKey="short" style={{ maxWidth: '100%' }} icon={(o, col) => <StatIconN k={o.icon} size={16} color={col} />} />
                </View>
                <Text numberOfLines={2} style={{ width: 96, color: C.ink, fontSize: 14, fontWeight: '800', textAlign: 'center' }}>{title}</Text>
                <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
                  <Dropdown C={C} options={LINES[stat].map((l) => ({ value: l, label: `Over ${String(l).replace('.', ',')}`, short: String(l).replace('.', ',') }))} value={line} onChange={setLine} side="right" width={140} compact pillKey="short" style={{ maxWidth: '100%' }} />
                </View>
              </View>
              {labels}
            </View>
          ) : (
            <View style={{ alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ color: C.ink, fontSize: 15, fontWeight: '800' }}>{title}</Text>
              {labels}
            </View>
          )}
          <DualPitch C={C} lh={lh} la={la} home={home} away={away} valOf={valOf} match={official ? { ...match, officialXI: true } : match} mvpId={mvpId} pre={pre} openRoute={openRoute} />
          {pre ? null : <Text style={{ color: C.ink3, fontSize: 10.5, textAlign: 'center', marginTop: 8 }}>Voto = prestazione in partita</Text>}
        </View>
      ) : okList(lh) && okList(la) ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Text style={{ color: C.ink, fontSize: 15, fontWeight: '800', textAlign: 'center', marginBottom: 12 }}>{pre ? 'Formazione ufficiale' : 'Formazioni'}</Text>
          <Panel C={C} style={{ flexDirection: 'row', gap: 12, padding: 12 }}>
            <ListColumn C={C} lineup={lh} team={home} match={match} openRoute={openRoute} />
            <ListColumn C={C} lineup={la} team={away} match={match} right openRoute={openRoute} />
          </Panel>
        </View>
      ) : null}
      <SidePicker C={C} lh={lhB} la={laB} home={home} away={away} valOf={valOf} match={official ? { ...match, officialXI: true } : match} pre={pre} openRoute={openRoute} />
    </View>
  );
}
