import { useEffect, useRef } from 'react';

import { holoSignal } from './holoSignal';


export type HoloQuality = 'full' | 'eco' | 'off';
export const holoQuality = (): HoloQuality => {
  try {
    const v = localStorage.getItem('holoQuality');
    return v === 'full' || v === 'off' ? v : 'eco';
  } catch {
    return 'eco';
  }
};

export type HoloState = 'idle' | 'thinking' | 'speaking' | 'listening';

interface P {
  x: number;
  y: number;
  z: number;
  inner: boolean;
}
interface Model {
  pts: P[];
  edges: [number, number][];
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


export function buildBrain(): Model {
  const pts: P[] = [];
  const rand = rng(7);
  const N = 460;
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const phi = Math.acos(1 - 2 * t);
    const th = Math.PI * (1 + Math.sqrt(5)) * i;
    let x = Math.sin(phi) * Math.cos(th);
    let y = Math.cos(phi);
    let z = Math.sin(phi) * Math.sin(th);
    const gyri = 1 + 0.07 * Math.sin(7 * x + 2 * y) * Math.cos(6 * z - 3 * y) + 0.04 * Math.sin(12 * y + 5 * z);
    
    x *= 0.86 * gyri;
    y *= 0.92 * gyri;
    z *= 1.28 * gyri;
    if (y < -0.3) y = -0.3 + (y + 0.3) * 0.4; 
    if (y > 0) y -= 0.2 * Math.exp(-(x * x) / 0.012); 
    if (z < -0.5 && y < -0.1) y -= 0.08; 
    pts.push({ x, y, z, inner: false });
  }
  for (let i = 0; i < 110; i++) {
    const th = 2 * Math.PI * rand();
    const ph = Math.acos(2 * rand() - 1);
    const r = 0.25 + 0.4 * Math.cbrt(rand());
    pts.push({ x: r * Math.sin(ph) * Math.cos(th) * 1.15, y: r * Math.cos(ph) * 0.8, z: r * Math.sin(ph) * Math.sin(th), inner: true });
  }
  const edges: [number, number][] = [];
  const seen = new Set<number>();
  const connect = (lo: number, hi: number, k: number) => {
    for (let i = lo; i < hi; i++) {
      const a = pts[i]!;
      const d: { j: number; d: number }[] = [];
      for (let j = lo; j < hi; j++) {
        if (j === i) continue;
        const b = pts[j]!;
        d.push({ j, d: (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 });
      }
      d.sort((p, q) => p.d - q.d);
      for (const { j } of d.slice(0, k)) {
        const key = Math.min(i, j) * 10000 + Math.max(i, j);
        if (!seen.has(key)) {
          seen.add(key);
          edges.push([i, j]);
        }
      }
    }
  };
  connect(0, N, 3);
  connect(N, pts.length, 2);
  return { pts, edges };
}


export const accent = (): [number, number, number] => {
  const m = /(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(getComputedStyle(document.documentElement).getPropertyValue('--ar'));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [255, 31, 75];
};
const lighten = (c: number[], k: number): string => c.map((v) => Math.round(v + (255 - v) * k)).join(',');

function sprite(inner: string, mid: string, glow: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, inner);
  gr.addColorStop(0.18, mid);
  gr.addColorStop(0.5, `rgba(${glow},0.18)`);
  gr.addColorStop(1, `rgba(${glow},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/**
 * Hologramme animé (canvas 2D) : cerveau en réseau rouge néon, cône de projection, anneaux, particules.
 * Il est purement visuel : il reflète l'état de l'assistant (attente / réflexion / parole).
 */
export function Hologram2D({ state }: { state: HoloState }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const model = buildBrain();
    let A = accent().join(',');
    let outer: HTMLCanvasElement;
    let core: HTMLCanvasElement;
    const rebuild = () => {
      const c = accent();
      A = c.join(',');
      outer = sprite(`rgba(${lighten(c, 0.9)},1)`, `rgba(${lighten(c, 0.2)},0.9)`, A);
      core = sprite(`rgba(${lighten(c, 0.94)},1)`, `rgba(${lighten(c, 0.45)},0.95)`, A);
    };
    rebuild();
    const onTheme = () => {
      rebuild();
      buildBase();
    };
    window.addEventListener('aura:theme', onTheme);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const n = model.pts.length;
    const sx = new Float32Array(n);
    const sy = new Float32Array(n);
    const sz = new Float32Array(n);
    const sc = new Float32Array(n);
    let W = 0;
    let H = 0;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let angle = 0.6;
    let speed = 1;
    let energy = 0;
    let lastDraw = 0;
    let drawn = false;
    // Couche statique (halo + anneaux du socle) dessinée UNE fois, puis simplement recopiée à chaque image.
    let base: HTMLCanvasElement | null = null;
    const buildBase = () => {
      if (W < 10 || H < 10) return;
      const b = document.createElement('canvas');
      b.width = canvas.width;
      b.height = canvas.height;
      const g = b.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const R = Math.min(W * 0.36, H * 0.3);
      const cx = W / 2;
      const baseY = H * 0.44 + R * 1.38;
      // Halo étiré vers le haut ; vers le bas, son étirement est limité pour qu'il s'éteigne AVANT le bord du canevas
      // (pas de coupure visible, et aucun masque CSS à recalculer à chaque image).
      const lowerK = Math.max(0.3, Math.min(1.9, (H - baseY - 2) / (R * 1.25)));
      for (const [y0, y1, k] of [[0, baseY, 1.9], [baseY, H, lowerK]] as const) {
        g.save();
        g.beginPath();
        g.rect(0, y0, W, y1 - y0);
        g.clip();
        g.translate(cx, baseY);
        g.scale(1, k);
        const halo = g.createRadialGradient(0, 0, 0, 0, 0, R * 1.25);
        halo.addColorStop(0, `rgba(${A},0.34)`);
        halo.addColorStop(0.55, `rgba(${A},0.1)`);
        halo.addColorStop(1, `rgba(${A},0)`);
        g.fillStyle = halo;
        g.fillRect(-R * 1.3, -R * 1.3, R * 2.6, R * 2.6);
        g.restore();
      }
      for (let k = 0; k < 3; k++) {
        const rr = R * (1.25 - k * 0.28);
        g.strokeStyle = `rgba(${A},${0.55 - k * 0.14})`;
        g.lineWidth = k === 0 ? 2 : 1.2;
        g.beginPath();
        g.ellipse(cx, baseY, rr, rr * 0.24, 0, 0, Math.PI * 2);
        g.stroke();
      }
      base = b;
    };

    const resize = () => {
      // Plafond à 1,25 : le rendu est un halo doux, la résolution Retina coûte cher pour rien.
      dpr = Math.min(1.25, window.devicePixelRatio || 1);
      W = canvas.clientWidth;
      H = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      buildBase();
      drawn = false;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden || W < 10 || H < 10) {
        last = now;
        return;
      }
      // Économie de processeur : fenêtre sans focus (ex. pendant un jeu) = animation à l'arrêt (une image suffit),
      // sinon ~20 images/s au repos et 30 images/s quand l'assistant travaille.
      const active = stateRef.current !== 'idle';
      if (!document.hasFocus() && drawn) {
        last = now;
        return;
      }
      const q = holoQuality();
      if (q === 'off' && drawn && !active) {
        last = now;
        return;
      }
      if (now - lastDraw < (q === 'full' ? (active ? 22 : 33) : active ? 33 : 48)) return;
      lastDraw = now;
      drawn = true;
      const dt = Math.min(50, now - last);
      last = now;
      const st = stateRef.current;
      holoSignal.speech *= 0.9;
      speed += ((st === 'thinking' ? 2.6 : st === 'speaking' ? 1.5 : st === 'listening' ? 1.2 : 1) - speed) * 0.05;
      energy += ((st === 'idle' ? 0 : 1) - energy) * 0.06;
      angle += dt * 0.00028 * speed * (reduce ? 0.15 : 1);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';

      const R = Math.min(W * 0.36, H * 0.3);
      const cx = W / 2;
      const cy = H * 0.44;
      const baseY = cy + R * 1.38;
      const flicker = reduce ? 1 : 0.93 + 0.07 * Math.sin(now * 0.021) * Math.sin(now * 0.0073);
      const pulse =
        st === 'speaking' ? 1 + 0.02 * Math.sin(now * 0.013) + 0.05 * holoSignal.speech
        : st === 'listening' ? 1 + 0.012 * Math.sin(now * 0.002) + 0.06 * holoSignal.mic
        : 1 + 0.012 * Math.sin(now * 0.002);

      // Faisceau de projection + socle : couche prérendue (voir buildBase)
      if (base) {
        ctx.globalAlpha = flicker;
        ctx.drawImage(base, 0, 0, W, H);
        ctx.globalAlpha = 1;
      }

      // Impulsions pendant la parole
      if (energy > 0.02 && (st === 'speaking' || st === 'listening')) {
        for (let k = 0; k < 3; k++) {
          const ph = (now * 0.0008 + k / 3) % 1;
          const amp = st === 'listening' ? 0.25 + holoSignal.mic : 0.5 + holoSignal.speech;
          ctx.strokeStyle = `rgba(${A},${Math.min(1, (1 - ph) * 0.6 * energy * amp)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(cx, baseY, R * (0.4 + ph * 1.1), R * (0.4 + ph * 1.1) * 0.24, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Projection du modèle 3D
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      const tilt = 0.2;
      const ct = Math.cos(tilt);
      const stl = Math.sin(tilt);
      const scanY = Math.sin(now * 0.0021) * 0.85;
      const bob = reduce ? 0 : Math.sin(now * 0.0013) * R * 0.025;
      for (let i = 0; i < n; i++) {
        const p = model.pts[i]!;
        const x1 = p.x * ca + p.z * sa;
        const z1 = -p.x * sa + p.z * ca;
        const y2 = p.y * ct - z1 * stl;
        const z2 = p.y * stl + z1 * ct;
        const persp = 3.4 / (3.4 - z2);
        sx[i] = cx + x1 * persp * R * pulse;
        sy[i] = cy + bob - y2 * persp * R * pulse;
        sz[i] = z2;
        let b = 0.35 + 0.65 * ((z2 + 1.3) / 2.6);
        if (st === 'thinking') b += 1.6 * Math.exp(-((p.y - scanY) ** 2) / 0.018);
        sc[i] = b;
      }

      // Arêtes, regroupées par profondeur pour limiter les changements d'état du contexte
      const buckets: number[][] = [[], [], [], []];
      for (let e = 0; e < model.edges.length; e++) {
        const [a, b] = model.edges[e]!;
        const z = (sz[a]! + sz[b]!) / 2;
        const k = Math.max(0, Math.min(3, Math.floor(((z + 1.3) / 2.6) * 4)));
        buckets[k]!.push(e);
      }
      ctx.lineWidth = 1;
      for (let k = 0; k < 4; k++) {
        ctx.strokeStyle = `rgba(${A},${(0.1 + k * 0.1) * flicker * (1 + energy * 0.5)})`;
        ctx.beginPath();
        for (const e of buckets[k]!) {
          const [a, b] = model.edges[e]!;
          ctx.moveTo(sx[a]!, sy[a]!);
          ctx.lineTo(sx[b]!, sy[b]!);
        }
        ctx.stroke();
      }

      // Nœuds lumineux
      for (let i = 0; i < n; i++) {
        const p = model.pts[i]!;
        const r = (p.inner ? 9 : 7) * (0.5 + sc[i]! * 0.6) * (R / 170);
        ctx.globalAlpha = Math.min(1, sc[i]! * flicker);
        if (sc[i]! < 0.55 && !p.inner) {
          // nœuds de l'arrière : simple point (bien moins coûteux qu'un halo, invisible à l'œil)
          ctx.fillStyle = `rgb(${A})`;
          ctx.fillRect(sx[i]! - 1, sy[i]! - 1, 2, 2);
        } else {
          ctx.drawImage(p.inner ? core : outer, sx[i]! - r, sy[i]! - r, r * 2, r * 2);
        }
      }
      ctx.globalAlpha = 1;

      // Particules qui montent depuis le socle
      if (!reduce && holoQuality() !== 'off') {
        for (let i = 0; i < 20; i++) {
          const seed = i * 97.13;
          const life = ((now * 0.00009 * (0.6 + (i % 5) * 0.18) + seed) % 1 + 1) % 1;
          const px = cx + Math.sin(seed) * R * 1.1 * (1 - life * 0.4);
          const py = baseY - life * R * 2.3;
          const r = 4 + (i % 3) * 2;
          ctx.globalAlpha = Math.sin(life * Math.PI) * 0.7;
          ctx.drawImage(outer, px - r, py - r, r * 2, r * 2);
        }
        ctx.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = 'source-over';
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('aura:theme', onTheme);
      ro.disconnect();
    };
  }, []);

  return (
    <div className="holo">
      <canvas ref={ref} aria-hidden />
    </div>
  );
}
