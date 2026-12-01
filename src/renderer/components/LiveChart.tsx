import { useId, useSyncExternalStore } from 'react';
import type { MetricsSample } from '../../shared/types';


let cursorT: number | null = null;
const subs = new Set<() => void>();
const setCursor = (t: number | null) => {
  if (t === cursorT) return;
  cursorT = t;
  subs.forEach((f) => f());
};
const useCursor = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => cursorT);

export interface LiveSeries {
  label: string;
  get: (s: MetricsSample) => number | null;
  
  color?: string;
  fmt?: (v: number) => string;
}

const W = 600;






export function LiveChart({ samples, series, windowSec = 60, max, unit = '', height = 92, compact = false }: {
  samples: MetricsSample[]; series: LiveSeries[]; windowSec?: number; max?: number; unit?: string; height?: number; compact?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const cur = useCursor();
  const end = samples.length ? samples[samples.length - 1]!.t : 0;
  const start = end - windowSec * 1000;
  const vis = samples.filter((s) => s.t >= start - 2000);
  const vals = vis.flatMap((s) => series.map((x) => x.get(s))).filter((v): v is number => v !== null && Number.isFinite(v));
  const top = max ?? niceMax(Math.max(1, ...vals));
  const empty = samples.length > 1 && vals.length === 0;
  const x = (t: number) => ((t - start) / (windowSec * 1000)) * W;
  const y = (v: number) => height - 4 - (Math.min(Math.max(v, 0), top) / top) * (height - 10);
  const colors = ['var(--red)', 'var(--green, #4ade80)', 'var(--amber, #fbbf24)'];

  const paths = series.map((ser, i) => {
    const segs: string[][] = [];
    let curSeg: string[] = [];
    for (const s of vis) {
      const v = ser.get(s);
      if (v === null || !Number.isFinite(v)) {
        if (curSeg.length) segs.push(curSeg), (curSeg = []);
        continue;
      }
      curSeg.push(`${x(s.t).toFixed(1)},${y(v).toFixed(1)}`);
    }
    if (curSeg.length) segs.push(curSeg);
    return { ser, color: ser.color ?? colors[i % colors.length]!, segs };
  });

  const nearest = cur !== null && vis.length ? vis.reduce((a, b) => (Math.abs(b.t - cur) < Math.abs(a.t - cur) ? b : a)) : null;
  const shown = nearest ?? vis[vis.length - 1] ?? null;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setCursor(start + ((e.clientX - r.left) / r.width) * windowSec * 1000);
  };

  if (empty && !compact) return <div className="label" style={{ margin: '6px 0' }}>{series.map((x) => x.label).join(' / ')} : indisponible sur cette machine</div>;
  return (
    <div className="lchart">
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" width="100%" height={height} onPointerMove={onMove} onPointerLeave={() => setCursor(null)} role="img" aria-label="Courbe en temps réel">
        <defs>
          {paths.map((p, i) => (
            <linearGradient key={i} id={`${id}a${i}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={p.color} stopOpacity={0.22} />
              <stop offset="1" stopColor={p.color} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        {[0, 0.5, 1].map((f) => <line key={f} x1={0} x2={W} y1={y(top * f)} y2={y(top * f)} stroke="currentColor" strokeOpacity={0.1} strokeDasharray={f === 0 ? undefined : '3 5'} vectorEffect="non-scaling-stroke" />)}
        {paths.map((p, i) =>
          p.segs.map((seg, j) => (
            <g key={`${i}-${j}`}>
              {i === 0 && seg.length > 1 && <polygon points={`${seg[0]!.split(',')[0]},${height - 4} ${seg.join(' ')} ${seg[seg.length - 1]!.split(',')[0]},${height - 4}`} fill={`url(#${id}a${i})`} />}
              <polyline points={seg.join(' ')} fill="none" stroke={p.color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </g>
          )),
        )}
        {cur !== null && <line x1={x(cur)} x2={x(cur)} y1={0} y2={height} stroke="currentColor" strokeOpacity={0.35} vectorEffect="non-scaling-stroke" />}
      </svg>
      {!compact && (
        <div className="lc-axis"><span>−{windowSec} s</span><span>{top}{unit}</span><span>{nearest ? new Date(nearest.t).toLocaleTimeString('fr-FR') : 'maintenant'}</span></div>
      )}
      {!compact && shown && (
        <div className="lc-legend">
          {paths.map((p, i) => {
            const v = p.ser.get(shown);
            return <span key={i}><i style={{ background: p.color }} />{p.ser.label} <b>{v === null ? 'indisponible' : p.ser.fmt ? p.ser.fmt(v) : `${Math.round(v * 10) / 10}${unit}`}</b></span>;
          })}
        </div>
      )}
    </div>
  );
}

export function niceMax(v: number): number {
  const steps = [10, 20, 25, 50, 100, 200, 250, 500, 1000];
  const hit = steps.find((s) => v * 1.1 <= s);
  if (hit) return hit;
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil((v * 1.1) / p) * p;
}
