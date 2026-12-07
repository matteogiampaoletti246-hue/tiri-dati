// Hit rate della scheda giocatore (pagina Affidabilita', concept A, 07/12/2026). Solo li': il Calcolatore usa sempre `HitChart.js`.
// - Quante partite: 5-10 oppure "Stagione completa"; interruttore "Solo titolare" (spento = tutte le partite giocate, un pallino sullo stemma segna le titolari).
// - Competizioni: tasti rotondi (Tutte = due trofei, bordo del colore della squadra; le altre col logo e il bordo del colore della competizione).
// - Oltre 6 colonne: scorrimento laterale (la settima spunta a sinistra), barra di avanzamento sotto; la partita piu' recente sta a destra.
// - Pillola "x/N" non toccabile: partite del grafico sopra la linea su partite del grafico. Nessun calcolo cambia: e' solo la vista.
// Fluidita': lista virtualizzata (solo le colonne vicine sono montate), altezze fisse (niente salti), animazioni sul thread UI,
// la lista riparte (colonne che salgono) solo quando cambia scelta, mai durante lo scorrimento.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { useSharedValue, useAnimatedStyle, useAnimatedScrollHandler, withTiming, withDelay, cancelAnimation, runOnJS, interpolateColor, Easing } from 'react-native-reanimated';
import { scoreColorSmooth } from '@/lib/calc';
import { useInView } from './inView';
import { TeamCrest, CompLogo } from './ui';
import Dropdown from './Dropdown';
import { TAB_MEM } from './tabMem';
import { pagerTouch, innerPagerTouch } from './backGate';
import { GFill, TickLbl, TickLine, ValTxt, okP, PLOT_H, AXIS_W, LINE_MS } from './HitChart';

const LABEL_H = 66; // stemma + nome + "Partita ›" (altezza fissa: scegliere una colonna non sposta nulla)
const PEEK = 6.5; // 6 colonne intere e meta' della settima
const COUNTS = [5, 6, 7, 8, 9, 10];
export const RICH_H = 499; // altezza di tutto il riquadro (serve allo scheletro mentre arrivano i dati)

const hexN = (c) => { if (typeof c !== 'string' || !/^#[0-9a-f]{3,8}$/i.test(c)) return null; return c.length === 4 ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c.slice(0, 7); };
const lum = (h) => { const x = hexN(h); if (!x) return 0; const r = parseInt(x.slice(1, 3), 16); const g = parseInt(x.slice(3, 5), 16); const b = parseInt(x.slice(5, 7), 16); return 0.299 * r + 0.587 * g + 0.114 * b; };
// colore della squadra schiarito se troppo scuro (sul fondo scuro dei riquadri bordi e pallini sparirebbero)
const vivid = (h, fb) => { const x = hexN(h); if (!x) return fb; if (lum(x) >= 80) return x; const m = (i) => Math.round(parseInt(x.slice(i, i + 2), 16) * 0.55 + 255 * 0.45).toString(16).padStart(2, '0'); return `#${m(1)}${m(3)}${m(5)}`; };
const onCol = (h) => (lum(h) > 160 ? '#10141c' : '#FFFFFF');
const alpha = (h, a) => { const x = hexN(h); return x ? `${x}${Math.round(a * 255).toString(16).padStart(2, '0')}` : h; };

// colonna: sale dal basso quando entra nel grafico (stessa curva e stesso bagliore del grafico del Calcolatore)
const Col = React.memo(function Col({ it, i, n, go, on, dim, dot, itemW, barW, max, mx, ln, lt, hasLine, under, C, onSel, onOpen }) {
  const instant = i < n - 7; // fuori dalla prima vista: nessuna animazione mentre si scorre
  const p = useSharedValue(instant ? 1 : 0);
  useEffect(() => {
    if (go && p.value < 1) p.value = withDelay(Math.max(0, i - (n - 7)) * 55, withTiming(1, { duration: 600, easing: Easing.linear }));
  }, [go]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => cancelAnimation(p), []); // eslint-disable-line react-hooks/exhaustive-deps
  const v = it.v;
  const so = on ? 0.95 : 0.5;
  const bar = useAnimatedStyle(() => {
    const q = p.value;
    const bh = Math.max(3, (v / mx.value) * PLOT_H);
    const ok = okP(v, ln.value, lt.value, hasLine, under);
    return { height: bh * (1 - Math.pow(1 - q, 3)), shadowOpacity: q < 0.88 ? 0 : so * Math.min(1, (q - 0.88) / 0.12), shadowColor: interpolateColor(ok, [0, 1], [C.bad, C.good]) };
  }, [v, so, hasLine, under, C.good, C.bad]);
  const fade = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, (p.value - 0.25) / 0.5)) }), []);
  const lab = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, (p.value - 0.1) / 0.5)) }), []);
  const mn = it.min != null ? Math.round(it.min) : null;
  const short = Math.max(3, (v / max) * PLOT_H) < 24;
  const sub = mn != null && mn < 90;
  const g = it.game;
  const rad = { borderTopLeftRadius: 12, borderTopRightRadius: 12, borderBottomLeftRadius: 4, borderBottomRightRadius: 4 };
  return (
    <View style={{ width: itemW, opacity: dim && !on ? 0.28 : 1 }}>
      <Pressable onPress={() => onSel(it.k)} style={{ height: PLOT_H, alignItems: 'center', justifyContent: 'flex-end' }}>
        {mn != null && short ? <Animated.View style={fade}><Text style={{ color: sub ? C.warn || '#ffb454' : C.ink3, fontSize: 9.5, fontWeight: '800', marginBottom: 1 }}>{mn}'</Text></Animated.View> : null}
        <Animated.View style={fade}><ValTxt v={v} ln={ln} lt={lt} hasLine={hasLine} under={under} C={C} size={on ? 17 : 14} /></Animated.View>
        <Animated.View style={[{ width: on ? barW + 4 : barW, ...rad, shadowRadius: on ? 16 : 10, shadowOffset: { width: 0, height: 0 }, borderWidth: on ? 1.5 : 0, borderColor: '#FFFFFF88' }, bar]}>
          <GFill v={v} ln={ln} lt={lt} hasLine={hasLine} under={under} C={C} radius={rad} />
          {mn != null && !short ? <Animated.View style={[{ position: 'absolute', left: 0, right: 0, bottom: 4 }, fade]}><Text style={{ textAlign: 'center', fontSize: 9.5, fontWeight: '900', color: sub ? '#FFFFFF' : 'rgba(5,30,18,.78)' }}>{mn}'</Text></Animated.View> : null}
        </Animated.View>
      </Pressable>
      <Animated.View style={lab}>
        <Pressable onPress={() => (g && it.matchId ? onOpen(it) : onSel(it.k))} style={{ height: LABEL_H, marginTop: 8, alignItems: 'center', paddingHorizontal: 1 }}>
          <View style={{ width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }}>
            {g && g.team ? <TeamCrest team={g.team} size={on ? 24 : 20} C={C} /> : null}
            {it.st ? <View style={{ position: 'absolute', top: -1, right: 0, width: 9, height: 9, borderRadius: 5, backgroundColor: dot, borderWidth: 1.5, borderColor: C.card2 }} /> : null}
          </View>
          {g ? <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8} style={{ marginTop: 3, color: on ? C.ink : C.ink2, fontSize: 9.5, fontWeight: on ? '800' : '600', textAlign: 'center', lineHeight: 11 }}>vs {g.label || g.opp}</Text> : null}
          {on && g && it.matchId ? <Text style={{ color: dot, fontSize: 9, fontWeight: '800', marginTop: 2 }}>Partita ›</Text> : null}
        </Pressable>
      </Animated.View>
    </View>
  );
});

// interruttore piccolo: spento = tutte le partite, acceso = solo da titolare
function Switch2({ on, onChange, C, color }) {
  const x = useSharedValue(on ? 1 : 0);
  useEffect(() => { x.value = withTiming(on ? 1 : 0, { duration: 180, easing: Easing.out(Easing.cubic) }); }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * 16 }] }), []);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(x.value, [0, 1], [C.hair, color]) }), [color, C.hair]);
  return (
    <Pressable onPress={() => onChange(!on)} hitSlop={10} accessibilityRole="switch" accessibilityState={{ checked: on }}>
      <Animated.View style={[{ width: 38, height: 22, borderRadius: 11, padding: 2 }, track]}>
        <Animated.View style={[{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } }, knob]} />
      </Animated.View>
    </Pressable>
  );
}

// tasto rotondo: Tutte (due trofei) o logo della competizione, bordo nel colore
function RoundBtn({ sel, ring, onPress, C, children }) {
  return (
    <Pressable onPress={onPress} hitSlop={4} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: C.card2, borderWidth: sel ? 3 : 2, borderColor: sel ? ring : alpha(ring, 0.5), opacity: sel ? 1 : 0.8, shadowColor: ring, shadowOpacity: sel ? 0.6 : 0, shadowRadius: 8, shadowOffset: { width: 0, height: 0 } }}>
      {children}
    </Pressable>
  );
}

// Lista orizzontale fatta a mano (ScrollView con larghezza esatta, colonne in posizione assoluta, solo quelle vicine sono montate):
// la larghezza scorrevole e' sempre n * larghezza colonna, quindi la prima e l'ultima partita si raggiungono SEMPRE per intero.
function ColList({ items, itemW, W, cw, scrollable, sx, snaps, renderCol, release }) {
  const n = items.length;
  const start = scrollable ? Math.max(0, cw - W) : 0; // la partita piu' recente sta a destra
  const [first, setFirst] = useState(Math.floor(start / itemW));
  const iw = useSharedValue(itemW);
  const lastF = useSharedValue(Math.floor(start / itemW));
  const ref = useRef(null);
  useLayoutEffect(() => { iw.value = itemW; if (scrollable && ref.current) ref.current.scrollTo({ x: start, y: 0, animated: false }); sx.value = start; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = useAnimatedScrollHandler((e) => {
    sx.value = e.contentOffset.x;
    const f = Math.floor(e.contentOffset.x / iw.value);
    if (f !== lastF.value) { lastF.value = f; runOnJS(setFirst)(f); }
  });
  const a = Math.max(0, first - 5);
  const b = Math.min(n, first + 13);
  const left = scrollable ? 0 : Math.max(0, Math.floor((W - cw) / 2));
  return (
    <Animated.ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      scrollEnabled={scrollable}
      bounces={scrollable}
      snapToOffsets={snaps}
      decelerationRate="fast"
      contentOffset={{ x: start, y: 0 }}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onTouchStart={() => { if (scrollable) { pagerTouch.value = Date.now(); innerPagerTouch.value = 1; } }}
      onTouchEnd={() => { release(); innerPagerTouch.value = 0; }}
      onTouchCancel={() => { release(); innerPagerTouch.value = 0; }}
      onScrollEndDrag={release}
      onMomentumScrollEnd={() => { innerPagerTouch.value = 0; release(); }}
      style={{ overflow: 'hidden' }}
      contentContainerStyle={{ width: scrollable ? cw : W, height: PLOT_H + 8 + LABEL_H }}
    >
      {items.slice(a, b).map((it, k) => <View key={it.k} style={{ position: 'absolute', left: left + (a + k) * itemW, top: 0, width: itemW }}>{renderCol(it, a + k)}</View>)}
    </Animated.ScrollView>
  );
}

export default function HitChartPlayer({ C, comps, line, under, statLabel, openRoute, who, teamColor, statKey, seasons, season, onSeason }) {
  const [ck, setCk] = useState('tutte'); // competizione scelta (per chiave: cambiando stagione resta la stessa se c'e')
  const [cnt, setCnt] = useState(5); // 5..10 oppure 'all'
  const [only, setOnly] = useState(false); // solo titolare
  const [sel, setSel] = useState(null);
  const [W, setW] = useState(0);
  const plotRef = useRef(null);
  const { vis, check } = useInView(plotRef, 0.5);
  const ci0 = Math.max(0, comps.findIndex((c) => c.key === ck));
  const cur = comps[ci0];
  const teamCol = vivid(teamColor, C.accent);
  const hasLine = Number.isFinite(line);

  // partite mostrate: dalla piu' recente, solo titolari se l'interruttore e' acceso; in ordine "la piu' vecchia a sinistra"
  const canOnly = useMemo(() => cur.items.some((x) => x.st === true), [cur]);
  const onlyEff = only && canOnly;
  const items = useMemo(() => {
    const src = onlyEff ? cur.items.filter((x) => x.st === true) : cur.items;
    const cut = cnt === 'all' ? src : src.slice(0, cnt);
    return cut.map((x, i) => ({ ...x, k: `${x.matchId || x.date}:${i}` })).reverse();
  }, [cur, onlyEff, cnt]);
  const avail = useMemo(() => (onlyEff ? cur.items.filter((x) => x.st === true).length : cur.items.length), [cur, onlyEff]);
  const n = items.length;
  const hits = hasLine ? items.filter((x) => (under ? x.v < line : x.v > line)).length : 0;

  const top = Math.max(0, ...items.map((x) => x.v), hasLine ? line : 0);
  const max = Math.max(4, Math.ceil(top + 0.5));
  const tgt = hasLine ? line : 0;
  const mx = useSharedValue(max);
  const ln = useSharedValue(tgt);
  const lt = useSharedValue(tgt);
  const sig = `${statKey}|${cur.key}|${onlyEff ? 1 : 0}|${cnt}|${n}`; // la lista riparte solo quando cambia una scelta
  const prevSig = useRef(null);
  useLayoutEffect(() => {
    lt.value = tgt;
    if (prevSig.current !== sig) { prevSig.current = sig; cancelAnimation(ln); cancelAnimation(mx); ln.value = tgt; mx.value = max; setSel(null); return; }
    const cfg = { duration: LINE_MS, easing: Easing.inOut(Easing.cubic) };
    ln.value = withTiming(tgt, cfg);
    mx.value = withTiming(max, cfg);
  }, [tgt, max, sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const lineSt = useAnimatedStyle(() => ({ top: PLOT_H - (ln.value / mx.value) * PLOT_H - 1 }), []);
  const tagSt = useAnimatedStyle(() => ({ top: PLOT_H - (ln.value / mx.value) * PLOT_H - 9 }), []);

  // scorrimento: barra di avanzamento sul thread UI (nessun re-render mentre si scorre)
  const itemW = W > 0 ? Math.floor(W / PEEK) : 50;
  const barW = Math.min(34, itemW - 12);
  const cw = n * itemW;
  const scrollable = W > 0 && cw > W + 2;
  const sx = useSharedValue(0);
  const trackW = Math.max(40, W - 100); // barra tra le scritte Vecchie / Recenti
  const thumbW = scrollable ? Math.max(24, (W * trackW) / cw) : 0;
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: scrollable ? Math.min(1, Math.max(0, sx.value / Math.max(1, cw - W))) * (trackW - thumbW) : 0 }] }), [scrollable, cw, W, thumbW, trackW]);
  const release = useCallback(() => { pagerTouch.value = 0; }, []);

  const goMatch = useCallback((m) => {
    if (!m || !m.matchId || !openRoute) return;
    if (who && who.name) { TAB_MEM.delete(String(m.matchId)); openRoute(`/match/${m.matchId}/g/${who.fm || ''}/${encodeURIComponent(who.name)}`); return; }
    TAB_MEM.set(String(m.matchId), 'lineups'); openRoute(`/match/${m.matchId}`);
  }, [openRoute, who && who.name, who && who.fm]); // eslint-disable-line react-hooks/exhaustive-deps
  const onSel = useCallback((k) => setSel((c) => (c === k ? null : k)), []);

  const step = max > 14 ? 5 : max > 8 ? 2 : 1;
  const ticks = [];
  for (let t = 0; t <= max; t += step) ticks.push(t);
  const dim = sel != null;
  const renderCol = useCallback((item, index) => (
    <Col key={item.k} it={item} i={index} n={n} go={vis} on={sel === item.k} dim={dim} dot={teamCol} itemW={itemW} barW={barW} max={max} mx={mx} ln={ln} lt={lt} hasLine={hasLine} under={!!under} C={C} onSel={onSel} onOpen={goMatch} />
  ), [n, vis, sel, dim, teamCol, itemW, barW, max, hasLine, under, C, onSel, goMatch]); // eslint-disable-line react-hooks/exhaustive-deps
  // si ferma sempre allineata a una colonna, e la prima/ultima partita si vedono intere (mai tagliate a riposo)
  const snaps = useMemo(() => { if (!scrollable) return undefined; const o = []; for (let k = 0; k <= n - 7; k += 1) o.push(k * itemW); o.push(Math.max(0, cw - W)); return o; }, [scrollable, n, itemW, cw, W]);

  const pill = hasLine && n > 0 ? `${hits}/${n}` : null;
  // colore della pillola = voto dell'Hit rate sulla scala dei voti (100% = azzurro, come sopra 9,1; poi verde, giallo, arancio, rosso)
  const pcol = hexN(scoreColorSmooth(n > 0 ? (hits / n) * 10 : 0)) || teamCol;
  return (
    <View style={{ paddingHorizontal: 14, paddingTop: 16, paddingBottom: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, paddingHorizontal: 2, gap: 10, minHeight: 34 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: C.ink, fontSize: 15, fontWeight: '800' }}>{statLabel}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {seasons && seasons.length > 1 ? <Dropdown C={C} slim options={seasons} value={season} onChange={onSeason} pillKey="label" labelKey="label" width={120} /> : null}
          {pill ? <View style={{ minWidth: 64, height: 34, paddingHorizontal: 14, borderRadius: 17, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: pcol, backgroundColor: alpha(pcol, 0.16), shadowColor: pcol, shadowOpacity: 0.5, shadowRadius: 9, shadowOffset: { width: 0, height: 0 } }}><Text style={{ color: pcol, fontSize: 16, fontWeight: '900', fontVariant: ['tabular-nums'] }}>{pill}</Text></View> : null}
        </View>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
        {comps.map((c, i) => {
          const on = i === ci0;
          const isAll = c.key === 'tutte';
          const col = isAll ? teamCol : (c.color || C.accent);
          return (
            <RoundBtn key={c.key} sel={on} ring={col} C={C} onPress={() => { setCk(c.key); }}>
              {isAll ? (
                <View style={{ width: 28, height: 26 }}>
                  <Ionicons name="trophy" size={15} color={C.gold} style={{ position: 'absolute', left: 1, top: 0, opacity: 0.55 }} />
                  <Ionicons name="trophy" size={19} color={C.gold} style={{ position: 'absolute', left: 8, top: 6 }} />
                </View>
              ) : <CompLogo uri={c.logo} size={22} C={C} />}
            </RoundBtn>
          );
        })}
      </View>
      <Text numberOfLines={1} style={{ height: 16, textAlign: 'center', color: C.ink2, fontSize: 12, fontWeight: '800', marginBottom: 8 }}>{cur.name}</Text>

      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: AXIS_W, height: PLOT_H }}>
          {ticks.map((t) => <TickLbl key={t} v={t} mx={mx} C={C} />)}
        </View>
        <View ref={plotRef} collapsable={false} style={{ flex: 1, height: PLOT_H + 8 + LABEL_H }} onLayout={(e) => { setW(Math.round(e.nativeEvent.layout.width)); setTimeout(check, 80); }}>
          {ticks.map((t) => <TickLine key={t} v={t} mx={mx} C={C} />)}
          {W > 0 && n > 0 ? (
            <ColList key={sig} items={items} itemW={itemW} W={W} cw={cw} scrollable={scrollable} sx={sx} snaps={snaps} renderCol={renderCol} release={release} />
          ) : null}
          {hasLine ? (
            <>
              <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: C.gold, shadowColor: C.gold, shadowOpacity: 0.8, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } }, lineSt]} />
              <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: -30, height: 18, minWidth: 26, paddingHorizontal: 5, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: C.gold }, tagSt]}><Text style={{ color: '#2b2000', fontSize: 10, fontWeight: '900' }}>{String(line).replace('.', ',')}</Text></Animated.View>
            </>
          ) : null}
        </View>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', height: 12, marginLeft: AXIS_W, marginTop: 8, gap: 8 }}>
        <Text style={{ width: 40, color: C.ink3, fontSize: 9.5, fontWeight: '700' }}>Vecchie</Text>
        <View style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: scrollable ? C.hair : 'transparent', overflow: 'hidden' }}>
          {scrollable ? <Animated.View style={[{ width: thumbW, height: 3, borderRadius: 2, backgroundColor: teamCol }, thumb]} /> : null}
        </View>
        <Text style={{ width: 44, textAlign: 'right', color: C.ink3, fontSize: 9.5, fontWeight: '700' }}>Recenti</Text>
      </View>

      <View style={{ flexDirection: 'row', gap: 6, marginTop: 14 }}>
        {COUNTS.map((k) => {
          const on = cnt === k;
          return (
            <Pressable key={k} onPress={() => setCnt(k)} style={{ flex: 1, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? teamCol : C.hair, opacity: !on && k > avail ? 0.4 : 1 }}>
              <Text style={{ color: on ? onCol(teamCol) : C.ink2, fontSize: 12.5, fontWeight: '800' }}>{k}</Text>
            </Pressable>
          );
        })}
        <Pressable onPress={() => setCnt('all')} style={{ flex: 3.3, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, backgroundColor: cnt === 'all' ? teamCol : C.hair }}>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ color: cnt === 'all' ? onCol(teamCol) : C.ink2, fontSize: 11.5, fontWeight: '800' }}>Stagione completa</Text>
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 14, height: 24 }}>
        <Pressable onPress={() => setOnly(false)} hitSlop={8}><Text style={{ color: !onlyEff ? C.ink : C.ink3, fontSize: 13, fontWeight: !onlyEff ? '800' : '600' }}>Tutte</Text></Pressable>
        <View style={{ opacity: canOnly ? 1 : 0.4 }}><Switch2 on={onlyEff} onChange={(v) => canOnly && setOnly(v)} C={C} color={teamCol} /></View>
        <Pressable onPress={() => canOnly && setOnly(true)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: canOnly ? 1 : 0.4 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: teamCol }} />
          <Text style={{ color: onlyEff ? C.ink : C.ink3, fontSize: 13, fontWeight: onlyEff ? '800' : '600' }}>Da titolare</Text>
        </Pressable>
      </View>
    </View>
  );
}
