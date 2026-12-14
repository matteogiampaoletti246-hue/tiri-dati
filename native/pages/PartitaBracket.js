// Tabellone delle coppe a eliminazione diretta (nativo): due fasi per schermata, le pillole dei turni fanno scorrere il tabellone.
// Un solo valore animato `p` (turno in primo piano): riquadri e fondale ne derivano per interpolazione, i connettori si ridisegnano da p.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, Dimensions } from 'react-native';
import Animated, { useSharedValue, useAnimatedStyle, useAnimatedProps, withTiming, interpolate, Extrapolation, Easing } from 'react-native-reanimated';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path } from 'react-native-svg';
import useAsync from '@/hooks/useAsync';
import { teamLogo, loadColors, FM_ID } from '@/data/archive';
import { loadBracket, peekBracket, CUP_NAME } from '@/data/bracket';
import { teamByName } from '@/data/teams';
import { fixedColors } from '@/data/teamColorFix';
import { LEAGUES, leagueTint } from '@/data/leagues';
import { matchTint } from '@/data/matchTint';
import { useSel } from '../shared/hooks';
import { logoFm } from '@/data/util';
import { SplitCrest } from '../shared/ui';

const H = 62; const U = 74; const X0 = 16; const GAP = 18; const POSTER_H = 250;
const POSTER_GOLD = '#ffd66b'; // la finale e' un manifesto scuro fisso (come i colori del campo): l'oro vale in entrambi i temi

const sigla = (name) => {
  const t = teamByName(name);
  if (t && t.initials) return String(t.initials).toUpperCase();
  return String(name || '?').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z ]/g, '').split(/\s+/)[0].slice(0, 3).toUpperCase();
};
const lgFor = (fm) => { const e = Object.entries(FM_ID).find(([, v]) => Number(v) === Number(fm)); return e ? LEAGUES.find((l) => l.id === e[0]) : null; };
const legsText = (t) => {
  const s = t.legs.filter((l) => l.score).map((l) => { const sc = l.h === t.a ? l.score : [l.score[1], l.score[0]]; return `${sc[0]}–${sc[1]}`; });
  if (t.pen) s.push(`rig. ${t.pen[0]}–${t.pen[1]}`);
  return t.legs.length > 1 || t.pen ? s.join(' · ') : '';
};
const dayText = (d) => new Date(d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', timeZone: 'Europe/Rome' }).replace('.', '');
const hexA = (h, a) => { const m = /^#?([0-9a-f]{6})/i.exec(String(h || '')); if (!m) return `rgba(77,168,255,${a})`; const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; };
const shade = (hex, k) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '#1B2C4E'; const n = parseInt(m[1], 16); const ch = (v) => Math.max(0, Math.min(255, Math.round(v * k))); return `#${((1 << 24) | (ch((n >> 16) & 255) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255)).toString(16).slice(1)}`; };

// colore sociale: file generato dagli stemmi, altrimenti la squadra gia' presente nell'app, altrimenti un blu neutro
function useTeamCol() {
  const { data } = useAsync(() => loadColors(), []);
  return useMemo(() => (id, name) => {
    const fx = fixedColors(name);
    if (fx) return fx[0];
    const t = name ? teamByName(name) : null;
    let c = t && t.colors && t.colors[0];
    if (!c || c === '#2C3E66') c = (data && data[String(id)]) || c || '#2C3E66';
    return c || shade('#2C3E66', 1);
  }, [data]);
}

// il lato passato e' luminoso con una barretta dorata, quello eliminato e' piu' piccolo e spento
function Side({ C, id, name, state, cand, names }) {
  if (cand) {
    return (
      <View style={{ width: 56, alignItems: 'center', gap: 2 }}>
        <View style={{ height: 34, justifyContent: 'center' }}><SplitCrest a={teamLogo(cand[0])} b={teamLogo(cand[1])} size={34} C={C} /></View>
        <Text numberOfLines={1} style={{ color: C.ink, fontSize: 8, fontWeight: '800', letterSpacing: 0.3 }}>{cand.map((i) => sigla(names[i])).join(' / ')}</Text>
        <View style={{ height: 3, width: 22 }} />
      </View>
    );
  }
  const win = state === 'win'; const lose = state === 'lose';
  const z = win ? 30 : lose ? 24 : 28;
  return (
    <View style={{ width: 44, alignItems: 'center', gap: 2 }}>
      <View style={{ height: 30, justifyContent: 'center' }}><Image source={{ uri: teamLogo(id) }} style={{ width: z, height: z, opacity: lose ? 0.42 : 1 }} contentFit="contain" cachePolicy="memory-disk" /></View>
      <Text style={{ color: C.ink, fontSize: 9, fontWeight: '800', letterSpacing: 0.7, opacity: lose ? 0.4 : 1 }}>{sigla(name)}</Text>
      <View style={{ height: 3, width: 22, borderRadius: 2, backgroundColor: win ? C.gold : 'transparent' }} />
    </View>
  );
}

function Tie({ C, t, names, col, w }) {
  const na = names[t.a] || '—'; const nb = names[t.b] || '—';
  const ca = col(t.a, na); const cb = col(t.b, nb);
  const done = t.played;
  const sa = t.win === 'a' ? 'win' : t.win === 'b' ? 'lose' : 'even';
  const sb = t.win === 'b' ? 'win' : t.win === 'a' ? 'lose' : 'even';
  return (
    <View style={{ width: w, height: H, borderRadius: 22, overflow: 'hidden', borderWidth: 1, borderColor: C.hair, backgroundColor: C.sheet, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 }}>
      <LinearGradient colors={[hexA(ca, sa === 'lose' ? 0.27 : 0.8), 'rgba(0,0,0,0)']} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '45%' }} />
      <LinearGradient colors={['rgba(0,0,0,0)', hexA(cb, sb === 'lose' ? 0.27 : 0.8)]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: '45%' }} />
      <Side C={C} id={t.a} name={na} state={sa} cand={t.ca} names={names} />
      <View style={{ flex: 1, alignItems: 'center', minWidth: 0 }}>
        {done || t.legs.some((l) => l.score) ? (
          <Text style={{ color: C.ink, fontSize: 19, fontWeight: '800', letterSpacing: 0.4 }}>
            <Text style={{ opacity: sa === 'lose' ? 0.45 : 1 }}>{t.sa}</Text><Text style={{ opacity: 0.4 }}>–</Text><Text style={{ opacity: sb === 'lose' ? 0.45 : 1 }}>{t.sb}</Text>
          </Text>
        ) : <Text style={{ color: C.ink2, fontSize: 12, fontWeight: '700' }}>{dayText(t.date)}</Text>}
        <Text numberOfLines={1} style={{ color: C.ink2, fontSize: 9.5, fontWeight: '700' }}>{legsText(t)}</Text>
      </View>
      <Side C={C} id={t.b} name={nb} state={sb} cand={t.cb} names={names} />
    </View>
  );
}

// finale: i colori e il logo della competizione, stemmi nitidi e risultato in primo piano
function Poster({ t, names, fm, tint, mid, name, w }) {
  const na = names[t.a] || '—'; const nb = names[t.b] || '—';
  const wn = t.win === 'a' ? na : t.win === 'b' ? nb : null;
  const done = t.played || t.legs.some((l) => l.score);
  const ring = (on) => (on ? { borderWidth: 2, borderColor: POSTER_GOLD, shadowColor: POSTER_GOLD, shadowOpacity: 0.55, shadowRadius: 14 } : null);
  return (
    <View style={{ width: w, height: POSTER_H, borderRadius: 30, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,.22)' }}>
      <LinearGradient colors={[tint, mid, '#050912']} locations={[0, 0.6, 1]} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <Image source={{ uri: `https://images.fotmob.com/image_resources/logo/leaguelogo/dark/${logoFm(fm)}.png` }} style={{ position: 'absolute', left: w / 2 - 165, top: POSTER_H / 2 - 165, width: 330, height: 330, opacity: 0.14 }} contentFit="contain" />
      <Text style={{ position: 'absolute', left: 0, right: 0, top: 16, textAlign: 'center', color: 'rgba(255,255,255,.8)', fontSize: 11, fontWeight: '800', letterSpacing: 1.8, textTransform: 'uppercase' }}>{name} · Finale</Text>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 20 }}>
        <View style={[{ borderRadius: 999, padding: 6, backgroundColor: 'rgba(255,255,255,.1)' }, ring(t.win === 'a')]}><Image source={{ uri: teamLogo(t.a) }} style={{ width: 68, height: 68, opacity: t.win === 'b' ? 0.85 : 1 }} contentFit="contain" cachePolicy="memory-disk" /></View>
        {done ? <Text style={{ color: '#fff', fontSize: 42, fontWeight: '800' }}>{t.sa}<Text style={{ opacity: 0.5 }}> – </Text>{t.sb}</Text> : <Text style={{ color: 'rgba(255,255,255,.7)', fontSize: 26, fontWeight: '800' }}>vs</Text>}
        <View style={[{ borderRadius: 999, padding: 6, backgroundColor: 'rgba(255,255,255,.1)' }, ring(t.win === 'b')]}><Image source={{ uri: teamLogo(t.b) }} style={{ width: 68, height: 68, opacity: t.win === 'a' ? 0.85 : 1 }} contentFit="contain" cachePolicy="memory-disk" /></View>
      </View>
      <View style={{ position: 'absolute', left: 16, right: 16, bottom: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        {wn ? <Ionicons name="trophy" size={14} color={POSTER_GOLD} /> : null}
        <Text style={{ color: '#d8e4ff', fontSize: 12.5, fontWeight: '700', textAlign: 'center' }}>
          {wn ? `${wn} vince${t.pen ? ` ai rigori ${Math.max(...t.pen)}–${Math.min(...t.pen)}` : ''}` : done ? '' : new Date(t.date).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Rome' })}
        </Text>
      </View>
    </View>
  );
}

// connettori: il tracciato si ricalcola da p sul thread dell'interfaccia (nessun render React a ogni fotogramma)
const APath = Animated.createAnimatedComponent(Path);
function pathAt(pv, Ya, edges, step, cw, L, hasFinal, finalOnly) {
  'worklet';
  const k0 = Math.min(Math.max(Math.floor(pv), 0), L - 1); const k1 = Math.min(k0 + 1, L - 1); const f = Math.min(Math.max(pv - k0, 0), 1);
  let d = '';
  for (let e = 0; e < edges.length; e += 1) {
    const E = edges[e];
    const isFinal = hasFinal && E.rt === L - 1;
    if (isFinal !== finalOnly) continue;
    const yf = Ya[k0][E.rf][E.fi] + (Ya[k1][E.rf][E.fi] - Ya[k0][E.rf][E.fi]) * f;
    const yt = Ya[k0][E.rt][E.ti] + (Ya[k1][E.rt][E.ti] - Ya[k0][E.rt][E.ti]) * f;
    const x1 = X0 + (E.rf - pv) * step + cw; const y1 = yf + H / 2; const x2 = X0 + (E.rt - pv) * step; const y2 = yt + H / 2; const mx = (x1 + x2) / 2;
    d += `M${x1.toFixed(1)} ${y1.toFixed(1)}H${mx.toFixed(1)}V${y2.toFixed(1)}H${x2.toFixed(1)}`;
  }
  return d;
}
function Lines({ C, p, Ya, edges, step, cw, L, hasFinal, height }) {
  const a1 = useAnimatedProps(() => ({ d: pathAt(p.value, Ya, edges, step, cw, L, hasFinal, false) }));
  const a2 = useAnimatedProps(() => {
    const pv = p.value;
    const s = hasFinal ? Math.min(1, Math.max(0, (pv - (L - 1) + 0.45) / 0.45)) : 0;
    return { d: pathAt(pv, Ya, edges, step, cw, L, hasFinal, true), opacity: 1 - s };
  });
  return (
    <Svg style={{ position: 'absolute', left: 0, top: 0 }} width="100%" height={height} pointerEvents="none">
      <APath animatedProps={a1} stroke={C.hair} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <APath animatedProps={a2} stroke={C.hair} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

// riquadro di una sfida: posizione e opacita' calcolate da p sul thread dell'interfaccia
const TieSlot = React.memo(function TieSlot({ p, ri, ys, ks, step, cw, hasFinal, L, children }) {
  const st = useAnimatedStyle(() => {
    const pv = p.value;
    const y = L > 1 ? interpolate(pv, ks, ys, Extrapolation.CLAMP) : ys[0];
    const sp = hasFinal && ri === L - 1 ? Math.min(1, Math.max(0, (pv - (L - 1.45)) / 0.45)) : 0;
    return { opacity: 1 - sp, transform: [{ translateX: X0 + (ri - pv) * step }, { translateY: y }] };
  });
  return <Animated.View style={[{ position: 'absolute', left: 0, top: 0, width: cw, height: H }, st]}>{children}</Animated.View>;
});

function BracketView({ C, data, fm, sk, openRoute }) {
  const col = useTeamCol();
  const { rounds, slots, names, gaps } = data;
  const L = rounds.length;
  const hasFinal = rounds[L - 1].key === 'final';
  const lg = lgFor(fm);
  const tint = leagueTint(lg ? lg.id : '');
  const glow = matchTint(lg ? lg.id : '', lg);
  const mid = (lg && lg.colors && lg.colors[0]) || '#0A1C5E';
  const [W, setW] = useState(Dimensions.get('window').width);
  const cw = Math.max(120, (W - 2 * X0 - GAP) / 2);
  const step = cw + GAP;

  const start = useMemo(() => {
    const open = rounds.findIndex((r) => r.ties.some((t) => !t.played));
    if (open >= 0) return Math.min(open, Math.max(0, L - 1));
    return Math.max(0, L - 3);
  }, [rounds, L]);
  const [saved, setSaved] = useSel(`lg-${fm}`, `ph-${sk}`, null);
  const first = saved != null && saved < L ? saved : start;
  const [active, setActive] = useState(first);
  const p = useSharedValue(first);

  // ordine verticale dei riquadri di ogni turno (mai uno dentro l'altro)
  const ord = useMemo(() => rounds.map((r) => r.ties.map((_, i) => i).sort((a, b) => r.ties[a].cy - r.ties[b].cy)), [rounds]);
  const scale = useMemo(() => { const a = rounds.map((r, k) => 1 / Math.max(0.5, Math.min((gaps && gaps[k]) || 1, (gaps && gaps[Math.min(k + 1, L - 1)]) || 1))); if (L > 1) a[L - 1] = a[L - 2]; return a; }, [rounds, gaps, L]);
  // posizioni verticali ai turni interi (con la distanza minima); fra due interi si interpola
  const grid = useMemo(() => {
    const Y = []; const B = [];
    for (let k = 0; k < L; k += 1) {
      const sy = scale[k]; const y = {}; let maxB = 0;
      rounds.forEach((r, ri) => {
        let prev = -1e9;
        ord[ri].forEach((i) => {
          const t = r.ties[i];
          let yy = 8 + t.cy * U * sy - H / 2;
          if (yy < prev + H + 10) yy = prev + H + 10;
          prev = yy; y[`${ri}-${i}`] = yy;
          if (ri >= k && ri <= k + 1 && !(hasFinal && ri === L - 1 && k === L - 1)) maxB = Math.max(maxB, yy + H);
        });
      });
      Y.push(y);
      B.push(Math.max(hasFinal ? POSTER_H + 40 : 200, Math.max(slots * U * sy, maxB) + 24));
    }
    return { Y, B };
  }, [rounds, ord, scale, slots, L, hasFinal]);

  const ks = L > 1 ? rounds.map((_, i) => i) : [0, 1];
  // posizioni verticali come matrici di numeri (leggibili dal thread dell'interfaccia): Ya[turno in primo piano][turno][sfida]
  const Ya = useMemo(() => grid.Y.map((y) => rounds.map((r, ri) => r.ties.map((_, i) => y[`${ri}-${i}`]))), [grid, rounds]);
  // connettori: da ogni sfida del turno prima alla sua del turno dopo
  const edges = useMemo(() => {
    const out = [];
    rounds.forEach((r, ri) => {
      if (!ri) return;
      r.ties.forEach((t, ti) => (t.kids || []).forEach((kid) => { const fi = rounds[ri - 1].ties.indexOf(kid); if (fi >= 0) out.push({ rf: ri - 1, fi, rt: ri, ti }); }));
    });
    return out;
  }, [rounds]);
  const Bs = grid.B;
  const boxSt = useAnimatedStyle(() => ({ height: L > 1 ? interpolate(p.value, ks, Bs, Extrapolation.CLAMP) : Bs[0] }));

  // pillole dei turni: posizione/larghezza misurate, l'indicatore le segue
  const pillsX = useRef([]); const [pillGeo, setPillGeo] = useState(null);
  const pillsOk = !!pillGeo;
  const rowRef = useRef(null); const rowW = useRef(0);
  const onPill = (i) => (e) => {
    pillsX.current[i] = e.nativeEvent.layout;
    if (pillsX.current.filter(Boolean).length === L) setPillGeo({ xs: pillsX.current.map((l) => l.x), ws: pillsX.current.map((l) => l.width) });
  };
  const centerOn = (to, animated) => {
    const l = pillsX.current[to]; if (!l || !rowRef.current) return;
    rowRef.current.scrollTo({ x: Math.max(0, l.x + l.width / 2 - rowW.current / 2), animated });
  };
  useEffect(() => { if (pillsOk) centerOn(first, false); }, [pillsOk]); // eslint-disable-line react-hooks/exhaustive-deps
  const pxs = pillGeo ? pillGeo.xs : ks.map(() => 0); const pws = pillGeo ? pillGeo.ws : ks.map(() => 0);
  const indSt = useAnimatedStyle(() => ({
    width: L > 1 ? interpolate(p.value, ks, pws, Extrapolation.CLAMP) : pws[0],
    transform: [{ translateX: L > 1 ? interpolate(p.value, ks, pxs, Extrapolation.CLAMP) : pxs[0] }],
  }));

  const go = (to) => {
    setActive(to); setSaved(to);
    const from = p.value;
    if (from === to) return;
    // un solo movimento continuo sul thread dell'interfaccia: nessun lavoro JS durante lo scorrimento
    p.value = withTiming(to, { duration: 460 + 70 * Math.max(0, Math.abs(to - from) - 1), easing: Easing.inOut(Easing.cubic) });
    centerOn(to, true);
  };
  const open = (t) => {
    const l = [...t.legs].reverse().find((x) => x.score) || t.legs[t.legs.length - 1];
    if (l) openRoute(`/match/a-${fm}-${sk}-${l.mid}`);
  };

  const openRef = useRef(open); openRef.current = open;
  // i riquadri non si ricostruiscono quando cambia solo la pillola attiva
  const tiles = useMemo(() => rounds.map((r, ri) => r.ties.map((t, i) => (
    <TieSlot key={`${ri}-${i}`} p={p} ri={ri} ys={grid.Y.map((yy) => yy[`${ri}-${i}`])} ks={ks} step={step} cw={cw} hasFinal={hasFinal} L={L}>
      <Pressable onPress={() => openRef.current(t)} style={({ pressed }) => pressed && { opacity: 0.8 }}><Tie C={C} t={t} names={names} col={col} w={cw} /></Pressable>
    </TieSlot>
  ))), [rounds, grid, ks, step, cw, hasFinal, L, C, names, col, p]);
  const pw = W - 2 * X0;
  const finalTie = rounds[L - 1].ties[0];
  const finYs = hasFinal ? grid.Y.map((y) => y[`${L - 1}-0`]) : [0, 0];
  const posterSt = useAnimatedStyle(() => {
    const pv = p.value;
    const sp = Math.min(1, Math.max(0, (pv - (L - 1.45)) / 0.45));
    const fy = L > 1 ? interpolate(pv, ks, finYs, Extrapolation.CLAMP) : finYs[0];
    return { opacity: sp, transform: [{ translateX: X0 + (L - 1 - pv) * step }, { translateY: fy + (14 - fy) * sp }] };
  });
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ paddingBottom: 24, overflow: 'hidden' }}>
      <LinearGradient pointerEvents="none" colors={[hexA(glow, C.dark ? 0.28 : 0.2), hexA(glow, 0)]} style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 360 }} />
      <ScrollView ref={rowRef} horizontal showsHorizontalScrollIndicator={false} onLayout={(e) => { rowW.current = e.nativeEvent.layout.width; }} style={{ marginHorizontal: 16, marginTop: 12, flexGrow: 0 }} contentContainerStyle={{ alignItems: 'center', gap: 6 }}>
        {pillsOk ? <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 999, backgroundColor: C.accent }, indSt]} /> : null}
        {rounds.map((r, i) => (
          <Pressable key={r.key} onLayout={onPill(i)} onPress={() => go(i)} style={{ paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999 }}>
            <Text style={{ color: active === i ? '#fff' : C.ink3, fontSize: 12.5, fontWeight: '800' }}>{r.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <Animated.View style={[{ marginTop: 12, overflow: 'hidden' }, boxSt]}>
        <Lines C={C} p={p} Ya={Ya} edges={edges} step={step} cw={cw} L={L} hasFinal={hasFinal} height={Math.max(...grid.B) + 40} />
        {tiles}
        {hasFinal ? (
          <Animated.View pointerEvents={active === L - 1 ? 'box-none' : 'none'} style={[{ position: 'absolute', left: 0, top: 0, width: pw, height: POSTER_H }, posterSt]}>
            <Pressable onPress={() => open(finalTie)}><Poster t={finalTie} names={names} fm={fm} tint={tint} mid={mid} name={CUP_NAME[fm] || (lg && lg.name) || ''} w={pw} /></Pressable>
          </Animated.View>
        ) : null}
      </Animated.View>
    </View>
  );
}

// segnaposto con la forma del tabellone (pillole + due riquadri)
function BracketSkel({ C }) {
  const b = (h, w, r = 22) => <View style={{ height: h, width: w, borderRadius: r, backgroundColor: C.skBase }} />;
  return <View style={{ padding: 16, gap: 14 }}><View style={{ flexDirection: 'row', gap: 6 }}>{b(32, 74, 999)}{b(32, 74, 999)}{b(32, 74, 999)}</View>{b(H, '48%')}{b(H, '48%')}{b(H, '48%')}</View>;
}

export default function Tabellone({ C, match, openRoute }) {
  const { fm, sk } = match.archive;
  const hit = peekBracket(fm, sk);
  const { data: d0, loading } = useAsync(() => (sk ? loadBracket(fm, sk) : null), [fm, sk]);
  const data = d0 || hit;
  if (loading && !data) return <BracketSkel C={C} />;
  if (!data || !data.rounds || !data.rounds.length) return null;
  return <BracketView key={`${fm}-${sk}`} C={C} data={data} fm={fm} sk={sk} openRoute={openRoute} />;
}
