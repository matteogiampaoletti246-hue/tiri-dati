import { useState } from 'react';
import { splitTeams } from '@/data/teams';

// stemma diviso in diagonale (squadre ancora da decidere): prima in alto a sinistra, seconda in basso a destra, ognuna spostata un po' in fuori per vederne di piu'
export function SplitCrest({ a, b, size = 34, className = '' }) {
  const d = Math.round(size * 0.1);
  const im = (src, clip, dx) => <img src={src} alt="" width={size} height={size} decoding="async" className="absolute inset-0 object-contain" style={{ width: size, height: size, clipPath: clip, transform: `translate(${dx}px, ${dx}px)` }} />;
  return (
    <span className={`crest relative ${className}`} style={{ width: size, height: size }}>
      <span className="absolute inset-0" style={{ clipPath: 'polygon(0 0, 100% 0, 0 100%)' }}>{im(a, undefined, -d)}</span>
      <span className="absolute inset-0" style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' }}>{im(b, undefined, d)}</span>
      <svg className="absolute inset-0" width={size} height={size} viewBox="0 0 10 10" aria-hidden="true"><line x1="10" y1="0" x2="0" y2="10" stroke="var(--ink)" strokeOpacity=".55" strokeWidth=".35" /></svg>
    </span>
  );
}

const luminance = (hex) => {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return 0;
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const readable = (colors = []) => {
  const list = (colors || []).filter(Boolean);
  if (!list.length) return 'var(--ink-2)';
  const base = [...list].sort((a, b) => luminance(b) - luminance(a))[0];
  return `color-mix(in srgb, ${base} 74%, var(--ink))`;
};

// Stemma senza cornice: solo il logo (o le iniziali) appoggiato sullo sfondo.
export default function Crest({ team, size = 34, className = '' }) {
  const [failed, setFailed] = useState(false);
  if (!team) return null;
  const sp = !team.crest ? splitTeams(team.name) : null;
  if (sp) return <SplitCrest a={sp[0].crest} b={sp[1].crest} size={size} className={className} />;
  return (
    <span className={`crest ${className}`} style={{ width: size, height: size, color: readable(team.colors) }}>
      {team.crest && !failed ? (
        <img
          src={team.crest}
          alt={team.name}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <span className="tnum" style={{ fontSize: Math.max(10, Math.round(size * 0.44)) }}>
          {team.initials}
        </span>
      )}
    </span>
  );
}
