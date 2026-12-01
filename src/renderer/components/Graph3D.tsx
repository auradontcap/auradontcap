import { useEffect, useRef } from 'react';
import { holoQuality } from './Hologram';

export interface GNode { id: string; title: string; links: number; folder: string }
export interface GEdge { from: string; to: string }


const MAX_NODES = 1200;

const layoutCache = new Map<string, [number, number, number]>();

export function Graph3D({ nodes: allNodes, edges, activeId, onOpen, highlight = null, platform = true }: { nodes: GNode[]; edges: GEdge[]; activeId: string | null; onOpen: (id: string) => void; highlight?: Set<string> | null; platform?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const hlRef = useRef(highlight);
  hlRef.current = highlight;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    
    const nodes = allNodes.length > MAX_NODES ? [...allNodes].sort((a, b) => b.links - a.links).slice(0, MAX_NODES) : allNodes;
    const n = nodes.length;
    const idx = new Map(nodes.map((x, i) => [x.id, i]));
    const seenE = new Set<number>();
    const E = edges
      .map((e) => [idx.get(e.from)!, idx.get(e.to)!] as const)
      .filter(([a, b]) => a !== undefined && b !== undefined && a !== b)
      .filter(([a, b]) => {
        const k = Math.min(a, b) * 100003 + Math.max(a, b); 
        return seenE.has(k) ? false : (seenE.add(k), true);
      });
    
    let cached = 0;
    const P = nodes.map((nd, i) => {
      const c = layoutCache.get(nd.id);
      if (c) { cached++; return { x: c[0], y: c[1], z: c[2], vx: 0, vy: 0, vz: 0 }; }
      const a = i * 2.399963, y = 1 - (2 * (i + 0.5)) / Math.max(1, n), r = Math.sqrt(1 - y * y);
      return { x: Math.cos(a) * r * 120, y: y * 120, z: Math.sin(a) * r * 120, vx: 0, vy: 0, vz: 0 };
    });
    let steps = cached > n * 0.8 ? 25 : n > 900 ? 60 : n > 400 ? 140 : 260;
    const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--ar').trim() || '91,140,255';
    let A = accent();
    let glow: HTMLCanvasElement, glowHi: HTMLCanvasElement;
    const mkGlow = (rgb: string) => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d')!;
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, `rgba(${rgb},0.95)`);
      gr.addColorStop(0.3, `rgba(${A},0.35)`);
      gr.addColorStop(1, `rgba(${A},0)`);
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
      return c;
    };
    // Socle holographique (halo + anneaux) : dessiné une seule fois, recopié à chaque image.
    let base: HTMLCanvasElement | null = null;
    const buildBase = () => {
      if (!platform || W < 10 || H < 10) return (base = null);
      const b = document.createElement('canvas');
      b.width = canvas.width; b.height = canvas.height;
      const g = b.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const R = Math.min(W * 0.34, H * 0.36), cx = W / 2, by = H * 0.9;
      const lowerK = Math.max(0.2, Math.min(1.5, (H - by - 2) / (R * 1.2)));
      for (const [y0, y1, k] of [[0, by, 1.5], [by, H, lowerK]] as const) {
        g.save(); g.beginPath(); g.rect(0, y0, W, y1 - y0); g.clip(); g.translate(cx, by); g.scale(1, k);
        const h = g.createRadialGradient(0, 0, 0, 0, 0, R * 1.2);
        h.addColorStop(0, `rgba(${A},0.26)`); h.addColorStop(0.55, `rgba(${A},0.08)`); h.addColorStop(1, `rgba(${A},0)`);
        g.fillStyle = h; g.fillRect(-R * 1.25, -R * 1.25, R * 2.5, R * 2.5); g.restore();
      }
      for (let k = 0; k < 3; k++) {
        const rr = R * (1.1 - k * 0.26);
        g.strokeStyle = `rgba(${A},${0.5 - k * 0.13})`; g.lineWidth = k === 0 ? 1.8 : 1.1;
        g.beginPath(); g.ellipse(cx, by, rr, rr * 0.22, 0, 0, Math.PI * 2); g.stroke();
      }
      base = b;
    };
    const rebuild = () => {
      glow = mkGlow(A);
      glowHi = mkGlow('255,255,255');
      buildBase();
    };

    const onTheme = () => {
      A = accent();
      rebuild();
    };
    window.addEventListener('aura:theme', onTheme);

    const density = Math.max(0.3, Math.min(1, Math.sqrt(70 / Math.max(1, n)))); // beaucoup de notes : points plus petits (pas de tache lumineuse)
    const hubs = new Set(nodes.map((x, i) => [x.links, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 6).map(([, i]) => i));
    let zoom = 1;
    const widths = new Map<string, number>();
    const byLinks = nodes.map((_, i) => i).sort((a, b) => nodes[b]!.links - nodes[a]!.links);
    const lighten = (rgb: string, k: number) => rgb.split(',').map((v) => Math.round(+v + (255 - +v) * k)).join(',');
    let fit = 1;
    let rRef = 120;
    let frame = 0;
    let drawn = false;
    let W = 0, H = 0, dpr = 1, yaw = 0.6, pitch = 0.25, drag: { x: number; y: number } | null = null, moved = false, hover = -1, raf = 0, lastDraw = 0;
    let mouse = { x: -1, y: -1 };
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1); // résolution native : traits et texte nets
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
    rebuild();

    const simulate = () => {
      const k = 1 - Math.min(0.9, steps / 300);
      for (let i = 0; i < n; i++) {
        const a = P[i]!;
        for (let j = i + 1; j < n; j++) {
          const b = P[j]!;
          let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
          const d2 = dx * dx + dy * dy + dz * dz + 40;
          const f = (2600 * (1 + n / 40)) / d2; // plus il y a de notes, plus elles se repoussent (le nuage reste lisible)
          const d = Math.sqrt(d2);
          dx = (dx / d) * f; dy = (dy / d) * f; dz = (dz / d) * f;
          a.vx += dx; a.vy += dy; a.vz += dz; b.vx -= dx; b.vy -= dy; b.vz -= dz;
        }
        const gr = n > 150 ? 0.004 : 0.012; a.vx -= a.x * gr; a.vy -= a.y * gr; a.vz -= a.z * gr; // gravité vers le centre
      }
      for (const [i, j] of E) {
        const a = P[i]!, b = P[j]!;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01;
        const f = (d - 70) * 0.02;
        a.vx += (dx / d) * f; a.vy += (dy / d) * f; a.vz += (dz / d) * f;
        b.vx -= (dx / d) * f; b.vy -= (dy / d) * f; b.vz -= (dz / d) * f;
      }
      for (const p of P) {
        p.x += p.vx * 0.5 * (1 - k * 0.6); p.y += p.vy * 0.5 * (1 - k * 0.6); p.z += p.vz * 0.5 * (1 - k * 0.6);
        p.vx *= 0.82; p.vy *= 0.82; p.vz *= 0.82;
        const d = Math.hypot(p.x, p.y, p.z);
        if (d > 320) { p.x *= 320 / d; p.y *= 320 / d; p.z *= 320 / d; } // aucune note ne part à l'infini
      }
    };

    const proj = (p: { x: number; y: number; z: number }) => {
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      const x1 = p.x * cy - p.z * sy, z1 = p.x * sy + p.z * cy;
      const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp;
      const f = 520 / (520 + z2 + 140);
      const s = fit * zoom;
      return { x: W / 2 + x1 * f * s, y: H / 2 + y2 * f * s, f, z: z2 };
    };

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden || W < 10) return;
      // Économie de processeur : à l'arrêt sans focus (jeu en cours) ; sinon ~30 images/s en mouvement, ~20 au repos.
      const focused = document.hasFocus();
      if (!focused && drawn && !drag) return;
      const calm = steps <= 0 && !drag && hover < 0;
      if (calm && holoQuality() === 'off' && drawn) return;
      if (now - lastDraw < (calm ? 48 : 33)) return;
      lastDraw = now;
      drawn = true;
      if (steps > 0) {
        const t0 = performance.now();
        while (steps > 0 && performance.now() - t0 < 5) { simulate(); steps--; } // jamais plus de 5 ms par image
      }
      if (!drag && holoQuality() !== 'off') yaw += 0.0016 * (calm ? 2 : 1);
      // ajuste l'échelle pour que le nuage remplisse la zone, quel que soit le nombre de notes
      // (le 85e centile, pas le maximum : quelques notes isolées ne doivent pas rétrécir tout le nuage)
      if (steps > 0 || frame++ % 20 === 0) {
        const rs = P.map((p) => Math.hypot(p.x, p.y, p.z)).sort((a, b) => a - b);
        rRef = Math.max(40, rs[Math.floor(rs.length * 0.85)] ?? 40);
      }
      fit += ((Math.min(W, H) * 0.42) / (rRef * 1.15) - fit) * 0.1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (base) { ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(base, 0, 0, W, H); ctx.globalCompositeOperation = 'source-over'; }
      const hl = hlRef.current;
      const pr = P.map(proj);
      const act = activeRef.current ? idx.get(activeRef.current) ?? -1 : -1;
      // survol
      hover = -1;
      let best = 14;
      pr.forEach((q, i) => {
        const d = Math.hypot(q.x - mouse.x, q.y - mouse.y);
        if (d < best) { best = d; hover = i; }
      });
      const near = new Set<number>();
      if (hover >= 0) for (const [a, b] of E) { if (a === hover) near.add(b); if (b === hover) near.add(a); }
      // ─── Arêtes : traits fins de 1 px, nets ───
      ctx.lineWidth = 1;
      for (const [a, b] of E) {
        const hot = hover >= 0 && (a === hover || b === hover);
        const q = pr[a]!, r = pr[b]!;
        const lit = !hl || (hl.has(nodes[a]!.id) && hl.has(nodes[b]!.id));
        const dim = hover >= 0 && !hot ? 0.35 : 1;
        ctx.strokeStyle = `rgba(${A},${hot ? 0.95 : (0.22 + 0.18 * Math.min(q.f, r.f)) * (n > 150 ? 0.6 : 1) * (lit ? 1 : 0.2) * dim})`;
        ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(r.x, r.y); ctx.stroke();
      }
      // ─── Nœuds : disques pleins et nets (halo seulement pour la note active / survolée) ───
      const order = pr.map((_, i) => i).sort((a, b) => pr[b]!.z - pr[a]!.z);
      const rad = (i: number) => (2 + Math.sqrt(nodes[i]!.links) * 1.25) * pr[i]!.f * Math.max(0.55, density) * (0.85 + 0.15 * Math.min(zoom, 3));
      for (const i of order) {
        const q = pr[i]!, nd = nodes[i]!;
        const r = rad(i) * (hover === i || act === i ? 1.35 : 1);
        const on = !hl || hl.has(nd.id);
        const dim = (hover >= 0 && hover !== i && !near.has(i) ? 0.4 : 1) * (on ? 1 : 0.18);
        if (hover === i || act === i) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.9;
          ctx.drawImage(i === act ? glowHi : glow, q.x - r * 3.6, q.y - r * 3.6, r * 7.2, r * 7.2);
          ctx.globalCompositeOperation = 'source-over';
        }
        ctx.globalAlpha = dim * Math.min(1, 0.5 + 0.5 * q.f);
        ctx.fillStyle = i === act ? '#ffffff' : hover === i ? `rgb(${lighten(A, 0.55)})` : `rgb(${A})`;
        ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, 6.2832); ctx.fill();
        if (r > 3.2) { ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.stroke(); }
      }
      ctx.globalAlpha = 1;
      // ─── Étiquettes : contour sombre pour la lisibilité, sans chevauchement ───
      ctx.font = '12px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      const cands: number[] = [];
      if (hover >= 0) cands.push(hover);
      if (act >= 0 && act !== hover) cands.push(act);
      for (const i of near) cands.push(i);
      const budget = n <= 40 ? n : Math.floor(Math.min(6 + 16 * zoom * zoom, (W * H) / 22000));
      for (let k = 0; k < byLinks.length && cands.length < budget + near.size + 2; k++) cands.push(byLinks[k]!);
      const placed: [number, number, number, number][] = [];
      for (const i of cands) {
        const q = pr[i]!, nd = nodes[i]!;
        const special = i === hover || i === act || near.has(i);
        if (!special && q.f < 0.88) continue;
        if (hl && !hl.has(nd.id) && !special) continue;
        const txt = nd.title.length > 30 ? nd.title.slice(0, 29) + '…' : nd.title;
        let w = widths.get(txt);
        if (w === undefined) { w = ctx.measureText(txt).width; widths.set(txt, w); }
        const x = q.x, y = q.y - rad(i) - 6;
        const box: [number, number, number, number] = [x - w / 2 - 3, y - 13, w + 6, 16];
        if (!special && placed.some((o) => box[0] < o[0] + o[2] && box[0] + box[2] > o[0] && box[1] < o[1] + o[3] && box[1] + box[3] > o[1])) continue;
        placed.push(box);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(6,7,11,0.92)';
        ctx.strokeText(txt, x, y);
        ctx.fillStyle = i === hover || i === act ? '#ffffff' : 'rgba(226,231,244,0.92)';
        ctx.fillText(txt, x, y);
      }
      // ─── Info-bulle précise au survol ───
      if (hover >= 0) {
        const nd = nodes[hover]!;
        const l1 = nd.title.slice(0, 48);
        const l2 = `${nd.links} lien${nd.links > 1 ? 's' : ''} · ${nd.folder || 'racine du coffre'}`;
        ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
        const w1 = ctx.measureText(l1).width;
        ctx.font = '11px "Segoe UI", system-ui, sans-serif';
        const bw = Math.max(w1, ctx.measureText(l2).width) + 20;
        const bx = Math.min(W - bw - 6, mouse.x + 16), by = Math.min(H - 48, mouse.y + 16);
        ctx.fillStyle = 'rgba(14,16,23,0.96)';
        ctx.strokeStyle = `rgba(${A},0.55)`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(bx, by, bw, 40, 8); ctx.fill(); ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillStyle = '#fff'; ctx.font = '600 12px "Segoe UI", system-ui, sans-serif'; ctx.fillText(l1, bx + 10, by + 17);
        ctx.fillStyle = 'rgba(170,179,200,0.95)'; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; ctx.fillText(l2, bx + 10, by + 32);
        ctx.textAlign = 'center';
      }
      canvas.style.cursor = hover >= 0 ? 'pointer' : drag ? 'grabbing' : 'grab';
    };
    raf = requestAnimationFrame(draw);

    const pos = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const down = (e: PointerEvent) => { drag = pos(e); moved = false; canvas.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      const p = pos(e); mouse = p;
      if (drag) {
        if (Math.abs(p.x - drag.x) + Math.abs(p.y - drag.y) > 3) moved = true;
        yaw += (p.x - drag.x) * 0.006; pitch = Math.max(-1.3, Math.min(1.3, pitch + (p.y - drag.y) * 0.006)); drag = p;
      }
    };
    const up = () => { if (!moved && hover >= 0) openRef.current(nodes[hover]!.id); drag = null; };
    const leave = () => { mouse = { x: -1, y: -1 }; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoom = Math.max(0.5, Math.min(5, zoom * Math.exp(-e.deltaY * 0.0015))); lastDraw = 0; };
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointerleave', leave);
    return () => {
      nodes.forEach((nd, i) => layoutCache.set(nd.id, [P[i]!.x, P[i]!.y, P[i]!.z]));
      cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('aura:theme', onTheme);
      canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointerleave', leave);
    };
  }, [allNodes, edges, platform]);

  return <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none', willChange: 'transform' }} aria-label="Graphe des notes en 3D" />;
}
