import type { ReactNode } from 'react';
import type { Reading } from '../../shared/types';

export const Card = ({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) => (
  <section className="card">
    {(title || right) && (
      <div className="spread" style={{ marginBottom: 10 }}>
        {title && <h2 style={{ margin: 0 }}>{title}</h2>}
        {right}
      </div>
    )}
    {children}
  </section>
);

export const Badge = ({ kind, children }: { kind: string; children: ReactNode }) => <span className={`badge ${kind}`}>{children}</span>;

export const Bar = ({ pct, hotAt = 85 }: { pct: number; hotAt?: number }) => (
  <div className={`bar ${pct >= hotAt ? 'hot' : ''}`}>
    <i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
  </div>
);

export const PageHead = ({ title, sub }: { title: string; sub?: string }) => (
  <>
    <h1>{title}</h1>
    {sub && <p className="sub">{sub}</p>}
  </>
);

export const ErrorNote = ({ error }: { error: string | null }) => (error ? <p className="err">⚠ {error}</p> : null);

/** Affiche un capteur : la valeur, ou la raison explicite de son indisponibilité. */
export function Sensor<T>({ r, fmt }: { r: Reading<T> | undefined; fmt: (v: T) => string }) {
  if (!r) return <span className="label">—</span>;
  return r.ok ? <>{fmt(r.value)}</> : <span className="label" title={r.reason}>indisponible ⓘ</span>;
}

export function Spark({ values, max = 100, height = 44 }: { values: number[]; max?: number; height?: number }) {
  if (values.length < 2) return <svg width="100%" height={height} />;
  const w = 300;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, height - (Math.min(v, max) / max) * (height - 6) - 3] as const);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" width="100%" height={height} aria-hidden>
      <defs>
        <linearGradient id="sg" x1="0" x2="1"><stop offset="0" style={{ stopColor: 'var(--red)' }} /><stop offset="1" style={{ stopColor: 'var(--red-hi)' }} /></linearGradient>
        <linearGradient id="sa" x1="0" x2="0" y1="0" y2="1"><stop offset="0" style={{ stopColor: 'var(--red)', stopOpacity: 0.28 }} /><stop offset="1" style={{ stopColor: 'var(--red)', stopOpacity: 0 }} /></linearGradient>
      </defs>
      <polygon points={`0,${height} ${line} ${w},${height}`} fill="url(#sa)" />
      <polyline points={line} fill="none" stroke="url(#sg)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export const gb = (b: number) => (b / 2 ** 30).toFixed(1);
export const mbps = (bps: number) => (bps >= 1_048_576 ? `${(bps / 1_048_576).toFixed(1)} Mo/s` : `${(bps / 1024).toFixed(0)} Ko/s`);
export const when = (iso: string | number | null) => (iso ? new Date(iso).toLocaleString('fr-FR') : 'jamais / inconnu');
