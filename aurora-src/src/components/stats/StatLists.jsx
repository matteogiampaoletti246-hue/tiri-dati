import { useModalLock } from '@/lib/modal';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ListTree, X } from 'lucide-react';

// Classifiche impilate (una per statistica) con il tasto "Vai a" per saltare a quella che serve.
// sections: [{ id, group, title, rows: [{ id, to, left, name, sub, value }] }]
const MEDAL = ['#F5C451', '#C9D1DC', '#D08A52'];
// Podio (21st "Leaderboard Podium", trophyso): i primi tre della statistica sul podio (secondo, primo, terzo), poi il resto
// della classifica. Segue i filtri (casa, trasferta, competizione) e l'ordine scelto, come la lista.
function Podium({ rows, rev, total }) {
  const pos = [1, 0, 2].filter((i) => rows[i]);
  const H = [74, 56, 44];
  return (
    <div className="flex items-end justify-center gap-2 px-3 pb-3 pt-1">
      {pos.map((i, k) => {
        const r = rows[i];
        const c = MEDAL[i];
        const body = (
          <>
            <span className="pod-face mb-1.5 flex items-center justify-center" style={{ transform: `scale(${i === 0 ? 1.45 : 1.2})`, ...(r.tc ? { '--pod-tc': r.tc } : null) }}>{r.left}</span>
            <span className="block w-full truncate text-center text-[12px] font-bold leading-tight">{r.name}</span>
            <span className="tnum mt-0.5 block text-center text-[15px] font-extrabold">{r.value}</span>
            <span className="pod-bar mt-1.5 flex w-full items-start justify-center rounded-t-[12px] pt-1.5" style={{ height: H[i], background: `linear-gradient(${c}55, ${c}10)`, border: `1px solid ${c}77`, borderBottom: 0, animationDelay: `${k * 90}ms` }}>
              <span className="tnum text-[18px] font-extrabold" style={{ color: c }}>{rev ? total - i : i + 1}</span>
            </span>
          </>
        );
        const cls = 'press flex min-w-0 flex-1 flex-col items-center';
        return r.to ? <Link key={r.id} to={r.to} className={cls} style={{ maxWidth: 118 }}>{body}</Link> : <div key={r.id} className={cls} style={{ maxWidth: 118 }}>{body}</div>;
      })}
    </div>
  );
}

export default function StatLists({ sections, controls = null, limit = 8, wide = false, podium = false }) {
  const [sheet, setSheet] = useState(false);
  useModalLock(sheet);
  const [open, setOpen] = useState({});
  const [rev, setRev] = useState({});
  const [vsOn, setVsOn] = useState({});
  const concept = 'b';
  // "Vai a" e' fisso sullo schermo (non appiccicoso): non puo' quindi muoversi mentre si scorre. Si vede solo se questo elenco e' sullo schermo.
  const rootRef = useRef(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    let raf = 0;
    const check = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const ok = r.width > 0 && r.left > -40 && r.left < window.innerWidth - 40 && r.bottom > 140 && r.top < window.innerHeight && getComputedStyle(el).visibility !== 'hidden';
      setOnScreen((v) => (v === ok ? v : ok));
    };
    const sched = () => { if (!raf) raf = requestAnimationFrame(check); };
    // mentre il dito e' sullo schermo (swipe tra schede o pagine) si controlla a ogni fotogramma: il tasto compare e sparisce subito
    let loop = 0;
    let until = 0;
    const tick = () => {
      check();
      loop = Date.now() < until ? requestAnimationFrame(tick) : 0;
    };
    const run = (ms) => { until = Math.max(until, Date.now() + ms); if (!loop) loop = requestAnimationFrame(tick); };
    const onTouchStart = () => run(60000);
    const onTouchEnd = () => { until = Date.now() + 700; run(700); };
    const onShown = () => { check(); run(450); };
    check();
    window.addEventListener('scroll', sched, { passive: true });
    window.addEventListener('resize', sched);
    window.addEventListener('sl-tab-shown', onShown);
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', onTouchEnd, { passive: true });
    const iv = setInterval(sched, 1000);
    run(600);
    return () => {
      cancelAnimationFrame(raf); cancelAnimationFrame(loop); clearInterval(iv);
      window.removeEventListener('scroll', sched); window.removeEventListener('resize', sched); window.removeEventListener('sl-tab-shown', onShown);
      document.removeEventListener('touchstart', onTouchStart); document.removeEventListener('touchend', onTouchEnd); document.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);
  // le classifiche si disegnano a blocchi: all'apertura (e durante lo swipe) ne servono poche, le altre arrivano a app ferma
  const [lim, setLim] = useState(4);
  useEffect(() => {
    if (lim >= sections.length) return undefined;
    const id = setTimeout(() => setLim((n) => n + 3), document.documentElement.dataset.tch ? 400 : 160);
    return () => clearTimeout(id);
  }, [lim, sections.length]);
  const groups = [];
  sections.forEach((s) => {
    let g = groups.find((x) => x.name === s.group);
    if (!g) groups.push((g = { name: s.group, items: [] }));
    g.items.push(s);
  });

  useEffect(() => {
    if (!sheet) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [sheet]);

  const go = (id) => {
    setSheet(false);
    setTimeout(() => {
      const el = document.getElementById(`st-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  return (
    <div ref={rootRef} className="pb-6 pt-2">
      <div className="flex items-center gap-3 px-4">
        <div className="min-w-0 flex-1">{controls}</div>
        {wide ? null : <span aria-hidden="true" className="h-[38px] w-[78px] shrink-0" />}
      </div>

      {sections.slice(0, lim).map((s0) => {
        // interruttore VS (concept C): la stessa statistica vista dal lato opposto, cio' che le avversarie fanno contro ogni squadra
        const vsHere = !!(s0.vs && vsOn[s0.id]);
        const s = vsHere ? { ...s0, title: s0.vs.title, rows: s0.vs.rows } : s0;
        const all = !!open[s.id];
        const r0 = !!rev[s.id];
        const flip = () => setRev({ ...rev, [s.id]: !r0 });
        const ordered = r0 ? [...s.rows].reverse() : s.rows;
        const pod = podium && ordered.length >= 3;
        const rest = pod ? ordered.slice(3) : ordered;
        const rows = all ? rest : rest.slice(0, pod ? limit - 3 : limit);
        const arrow = r0 ? '↑' : '↓';
        return (
          <section key={s.id} id={`st-${s.id}`} className="glass stat-card mx-4 mt-4 overflow-hidden rounded-[24px]" style={{ scrollMarginTop: 150, contain: 'layout paint' }}>
            <div className="flex items-baseline justify-between px-4 pb-2 pt-3.5">
              {concept === 'a' ? (
                <button type="button" onClick={flip} className="press text-left text-[12.5px] font-extrabold uppercase tracking-wider"><h3 className="inline">{s.title}</h3> <span style={{ color: 'var(--accent)' }}>{arrow}</span></button>
              ) : <h3 className="text-[12.5px] font-extrabold uppercase tracking-wider">{s.title}</h3>}
              {s0.vs ? (
                <button type="button" role="switch" aria-checked={vsHere} onClick={() => setVsOn({ ...vsOn, [s0.id]: !vsHere })} className="press mx-2 flex shrink-0 items-center gap-2 self-center rounded-full px-2.5 py-[3px] text-[11.5px] font-black tracking-wider" style={{ background: 'var(--chip, rgba(255,255,255,.06))', border: '1px solid var(--hair)', color: vsHere ? 'var(--accent)' : 'var(--ink-2)' }}>
                  VS
                  <span className="relative block h-[18px] w-[34px] rounded-full" style={{ background: vsHere ? 'var(--accent)' : 'var(--hair)', transition: 'background .25s' }}>
                    <span className="absolute top-[2px] block h-[14px] w-[14px] rounded-full bg-white" style={{ left: 2, transform: `translateX(${vsHere ? 16 : 0}px)`, transition: 'transform .25s cubic-bezier(.22,.8,.24,1)' }} />
                  </span>
                </button>
              ) : null}
              {concept === 'b' ? (
                <button type="button" onClick={flip} className="press text-[10.5px] font-bold" style={{ color: 'var(--accent)' }}>{r0 ? 'Dal peggiore' : 'Dal migliore'} {arrow}</button>
              ) : <span className="text-[10.5px]" style={{ color: 'var(--ink-3)' }}>{s.group}</span>}
            </div>
            {pod ? <Podium rows={ordered} rev={r0} total={s.rows.length} /> : null}
            {rows.map((r, i0) => {
              const i = pod ? i0 + 3 : i0;
              const inner = (
                <>
                  <span
                    className="tnum w-[22px] shrink-0 text-[11.5px]"
                    style={{ color: concept === 'c' ? 'var(--accent)' : 'var(--ink-3)' }}
                    onClick={concept === 'c' ? (e) => { e.preventDefault(); e.stopPropagation(); flip(); } : undefined}
                  >{r0 ? s.rows.length - i : i + 1}{concept === 'c' && i === 0 ? <span className="text-[8px]">{arrow}</span> : null}</span>
                  {r.tc ? <span className="pod-face flex shrink-0" style={{ '--pod-tc': r.tc }}>{r.left}</span> : r.left}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-semibold">{r.name}</span>
                    {r.sub ? <span className="block truncate text-[10.5px]" style={{ color: 'var(--ink-3)' }}>{r.sub}</span> : null}
                  </span>
                  {r.color ? (
                    <span className="flex flex-col items-end gap-[3px]">
                      <span className="tnum text-[14.5px] font-extrabold">{r.value}</span>
                      <span className="h-[3px] w-full min-w-[26px] rounded-full" style={{ background: r.color }} />
                    </span>
                  ) : <span className="tnum text-[14.5px] font-extrabold">{r.value}</span>}
                </>
              );
              // righe aggiunte da "Mostra tutti" (Pagination concept A, 21st Load More): entrano a cascata
              const extra = all && i0 >= (pod ? limit - 3 : limit);
              const cls = `press flex items-center gap-3 px-4 py-2.5${extra ? ' lm-in' : ''}`;
              const st0 = r.bg ? { background: r.bg, borderRadius: 16, margin: '0 8px 6px' } : { borderTop: '1px solid var(--hair-2)' };
              const st = extra ? { ...st0, animationDelay: `${Math.min(i0 - (pod ? limit - 3 : limit), 12) * 35}ms` } : st0;
              return r.to ? (
                <Link key={r.id} to={r.to} className={cls} style={st}>{inner}</Link>
              ) : (
                <div key={r.id} className={cls} style={st}>{inner}</div>
              );
            })}
            {s.rows.length > limit ? (
              <div className="flex justify-center px-4 pb-3.5 pt-2" style={{ borderTop: '1px solid var(--hair-2)' }}>
                <button
                  type="button"
                  onClick={() => setOpen({ ...open, [s.id]: !all })}
                  aria-expanded={all}
                  className="lm-btn press flex items-center gap-2 rounded-full px-4 py-[7px] text-[12.5px] font-extrabold"
                >
                  {all ? 'Mostra meno' : <>Mostra tutti <span className="tnum" style={{ opacity: 0.7 }}>+{s.rows.length - rows.length - (pod ? 3 : 0)}</span></>}
                </button>
              </div>
            ) : null}
          </section>
        );
      })}

      {onScreen || sheet ? createPortal(
        <>
          {/* tocco fuori dal riquadro aperto: si richiude */}
          {sheet ? <div data-no-back="1" className="fixed inset-0 z-[89]" onClick={() => setSheet(false)} onTouchMove={(e) => { if (e.cancelable) e.preventDefault(); }} style={{ touchAction: 'none', background: 'rgba(0,0,0,.25)', animation: 'vai-dim .3s ease both' }} /> : null}
          {/* Popover concept A (21st "Morphing Popover", Motion Primitives): il tasto "Vai a" si allarga e diventa l'elenco nello stesso punto,
              scelta la voce si richiude nel tasto. Si anima il ritaglio (clip-path), il contenuto non si muove. */}
          <div data-pf="1" data-fast-ok="1" data-no-back="1" className={`vai-pop${sheet ? ' open' : ''}`} style={{ position: 'fixed', right: 'max(16px, calc((100vw - var(--app-w)) / 2 + 16px))', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 96px)', zIndex: 90 }}>
            <div className="vai-panel" style={{ background: 'var(--sky-2)', border: '1px solid var(--glass-border)' }}>
              <div className="vai-list overflow-y-auto overscroll-contain px-2 pb-[46px] pt-2" style={{ touchAction: 'pan-y' }}>
                {groups.map((g) => (
                  <div key={g.name} className="mb-1">
                    <div className="px-2.5 pb-1 pt-2 text-[10px] font-extrabold uppercase tracking-[.12em]" style={{ color: 'var(--ink-3)' }}>{g.name}</div>
                    {g.items.map((s) => (
                      <button key={s.id} type="button" tabIndex={sheet ? 0 : -1} onClick={() => go(s.id)} className="press block w-full rounded-[11px] px-2.5 py-[7px] text-left text-[13px] font-semibold" style={{ color: 'var(--ink-2)' }}>
                        {s.title}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <button type="button" onClick={() => { if (sheet) setSheet(false); else { setLim(sections.length); setSheet(true); } }} aria-expanded={sheet} className="vai-btn press absolute bottom-0 right-0 flex h-[38px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-bold">
                {sheet ? <X size={14} /> : <ListTree size={14} />}
                {sheet ? 'Chiudi' : 'Vai a'}
              </button>
            </div>
          </div>
        </>,
        document.body,
      ) : null}
    </div>
  );
}
