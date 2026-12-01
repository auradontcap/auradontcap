import { useEffect, useRef } from 'react';
import { accent, buildBrain, holoQuality, type HoloState } from './Hologram';
import { holoSignal } from './holoSignal';






const VS_COMMON = `
precision highp float;
uniform vec2 uRes; uniform vec2 uCenter; uniform float uR; uniform float uPulse; uniform float uBob;
uniform float uCa; uniform float uSa; uniform float uDpr;
const float CT = 0.98006657; const float ST = 0.19866933;
vec4 proj(vec3 p, out float z2) {
  float x1 = p.x * uCa + p.z * uSa;
  float z1 = -p.x * uSa + p.z * uCa;
  float y2 = p.y * CT - z1 * ST;
  z2 = p.y * ST + z1 * CT;
  float persp = 3.4 / (3.4 - z2);
  vec2 px = vec2(uCenter.x + x1 * persp * uR * uPulse, uCenter.y + uBob - y2 * persp * uR * uPulse);
  return vec4(px.x / uRes.x * 2.0 - 1.0, 1.0 - px.y / uRes.y * 2.0, 0.0, 1.0);
}`;
const VS_POINT = `${VS_COMMON}
attribute vec4 aPos; 
uniform float uScan; uniform float uThink; uniform float uFlick;
varying float vAlpha; varying float vInner;
void main() {
  float z2;
  gl_Position = proj(aPos.xyz, z2);
  float sc = 0.35 + 0.65 * ((z2 + 1.3) / 2.6);
  float dy = aPos.y - uScan;
  sc += 1.6 * exp(-(dy * dy) / 0.018) * uThink;
  float r = mix(7.0, 9.0, aPos.w) * (0.5 + sc * 0.6) * (uR / 170.0);
  gl_PointSize = max(2.0, r * 2.0 * uDpr);
  vAlpha = min(1.0, sc * uFlick);
  vInner = aPos.w;
}`;
const VS_LINE = `${VS_COMMON}
attribute vec3 aPos;
uniform float uFlick; uniform float uEnergy;
varying float vAlpha;
void main() {
  float z2;
  gl_Position = proj(aPos, z2);
  float k = clamp((z2 + 1.3) / 2.6, 0.0, 1.0);
  vAlpha = (0.1 + 0.3 * k) * uFlick * (1.0 + uEnergy * 0.5);
}`;
const VS_PART = `
precision highp float;
attribute vec2 aP; 
uniform vec2 uRes; uniform vec2 uCenter; uniform float uR; uniform float uBase; uniform float uTime; uniform float uDpr;
varying float vAlpha;
void main() {
  float life = fract(uTime * 0.00009 * (0.6 + mod(aP.y, 5.0) * 0.18) + aP.x);
  float px = uCenter.x + sin(aP.x) * uR * 1.1 * (1.0 - life * 0.4);
  float py = uBase - life * uR * 2.3;
  gl_Position = vec4(px / uRes.x * 2.0 - 1.0, 1.0 - py / uRes.y * 2.0, 0.0, 1.0);
  gl_PointSize = (4.0 + mod(aP.y, 3.0) * 2.0) * 2.0 * uDpr;
  vAlpha = sin(life * 3.14159) * 0.7;
}`;
const FS_SPRITE = `
precision mediump float;
uniform vec3 uColor; varying float vAlpha; varying float vInner;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float core = smoothstep(0.24, 0.0, d);
  float glow = pow(1.0 - d, 2.2) * 0.45;
  float a = (core + glow) * vAlpha;
  vec3 c = mix(uColor, vec3(1.0), core * (0.55 + 0.4 * vInner));
  gl_FragColor = vec4(c * a, a);
}`;
const FS_PART = FS_SPRITE.replace('varying float vAlpha; varying float vInner;', 'varying float vAlpha; float vInner = 0.0;');
const FS_LINE = `
precision mediump float;
uniform vec3 uColor; varying float vAlpha;
void main() { gl_FragColor = vec4(uColor * vAlpha, vAlpha); }`;

function program(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
  const mk = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader');
    return sh;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
  return p;
}

export function HologramGL({ state, onFail }: { state: HoloState; onFail: () => void }) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = glRef.current!;
    const baseC = baseRef.current!;
    const fx = fxRef.current!;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true, powerPreference: 'low-power' });
    } catch {
      gl = null;
    }
    if (!gl) {
      onFail();
      return;
    }
    let pPoint: WebGLProgram, pLine: WebGLProgram, pPart: WebGLProgram;
    try {
      pPoint = program(gl, VS_POINT, FS_SPRITE);
      pLine = program(gl, VS_LINE, FS_LINE);
      pPart = program(gl, VS_PART, FS_PART);
    } catch {
      onFail();
      return;
    }
    const G = gl;
    // Rendu logiciel (pas de vraie carte graphique) : WebGL tournerait sur le processeur, on ralentit donc fortement.
    const dbg = G.getExtension('WEBGL_debug_renderer_info');
    const rendererName = dbg ? String(G.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    const soft = /swiftshader|llvmpipe|software|basic render/i.test(rendererName);
    const model = buildBrain();
    const N = model.pts.length;
    const pts = new Float32Array(N * 4);
    model.pts.forEach((p, i) => pts.set([p.x, p.y, p.z, p.inner ? 1 : 0], i * 4));
    const lines = new Float32Array(model.edges.length * 6);
    model.edges.forEach(([a, b], i) => {
      const A = model.pts[a]!, B = model.pts[b]!;
      lines.set([A.x, A.y, A.z, B.x, B.y, B.z], i * 6);
    });
    const NP = 20;
    const parts = new Float32Array(NP * 2);
    for (let i = 0; i < NP; i++) parts.set([i * 97.13, i], i * 2);
    const buf = (data: Float32Array) => {
      const b = G.createBuffer()!;
      G.bindBuffer(G.ARRAY_BUFFER, b);
      G.bufferData(G.ARRAY_BUFFER, data, G.STATIC_DRAW);
      return b;
    };
    const bPts = buf(pts), bLines = buf(lines), bParts = buf(parts);
    const locs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
    const loc = (p: WebGLProgram, n: string) => {
      let m = locs.get(p);
      if (!m) locs.set(p, (m = new Map()));
      if (!m.has(n)) m.set(n, G.getUniformLocation(p, n));
      return m.get(n)!;
    };
    const attr = (p: WebGLProgram, n: string, b: WebGLBuffer, size: number) => {
      const l = G.getAttribLocation(p, n);
      G.bindBuffer(G.ARRAY_BUFFER, b);
      G.enableVertexAttribArray(l);
      G.vertexAttribPointer(l, size, G.FLOAT, false, 0, 0);
    };

    let A = accent();
    let W = 0, H = 0, dpr = 1, raf = 0, last = performance.now(), lastDraw = 0, drawn = false, ctxLost = false;
    let angle = 0.6, speed = 1, energy = 0;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const geom = () => {
      const R = Math.min(W * 0.36, H * 0.3);
      return { R, cx: W / 2, cy: H * 0.44, baseY: H * 0.44 + R * 1.38 };
    };
    // Couche statique : halo + anneaux du socle (dessinée une fois ; seul son scintillement est animé par le CSS)
    const paintBase = () => {
      baseC.width = Math.max(1, Math.round(W * dpr));
      baseC.height = Math.max(1, Math.round(H * dpr));
      const g = baseC.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const { R, cx, baseY } = geom();
      const col = A.join(',');
      const lowerK = Math.max(0.3, Math.min(1.9, (H - baseY - 2) / (R * 1.25)));
      for (const [y0, y1, k] of [[0, baseY, 1.9], [baseY, H, lowerK]] as const) {
        g.save(); g.beginPath(); g.rect(0, y0, W, y1 - y0); g.clip(); g.translate(cx, baseY); g.scale(1, k);
        const h = g.createRadialGradient(0, 0, 0, 0, 0, R * 1.25);
        h.addColorStop(0, `rgba(${col},0.34)`); h.addColorStop(0.55, `rgba(${col},0.1)`); h.addColorStop(1, `rgba(${col},0)`);
        g.fillStyle = h; g.fillRect(-R * 1.3, -R * 1.3, R * 2.6, R * 2.6); g.restore();
      }
      for (let k = 0; k < 3; k++) {
        const rr = R * (1.25 - k * 0.28);
        g.strokeStyle = `rgba(${col},${0.55 - k * 0.14})`; g.lineWidth = k === 0 ? 2 : 1.2;
        g.beginPath(); g.ellipse(cx, baseY, rr, rr * 0.24, 0, 0, Math.PI * 2); g.stroke();
      }
    };
    const resize = () => {
      dpr = Math.min(holoQuality() === 'full' ? 2 : 1.5, window.devicePixelRatio || 1);
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      fx.width = canvas.width; fx.height = canvas.height;
      if (W > 10 && H > 10) paintBase();
      drawn = false;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    const onTheme = () => { A = accent(); paintBase(); drawn = false; };
    window.addEventListener('aura:theme', onTheme);
    const onLost = (e: Event) => { e.preventDefault(); ctxLost = true; onFail(); };
    canvas.addEventListener('webglcontextlost', onLost);

    G.enable(G.BLEND);
    G.blendFunc(G.ONE, G.ONE); // addition de lumière (premultiplied) : même rendu « néon » qu'avant
    const fctx = fx.getContext('2d')!;
    let fxActive = false;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (ctxLost || document.hidden || W < 10 || H < 10) { last = now; return; }
      const st = stateRef.current;
      const q = holoQuality();
      // Sans focus (jeu en cours) : on fige l'image, zéro travail.
      if (!document.hasFocus() && drawn) { last = now; return; }
      if (q === 'off' && drawn && st === 'idle') { last = now; return; }
      if (now - lastDraw < (soft ? 100 : 14)) return; // ≈ 60 images/s ; 10 seulement si le rendu est logiciel (processeur)
      lastDraw = now;
      drawn = true;
      const dt = Math.min(50, now - last);
      last = now;
      holoSignal.speech *= 0.9;
      speed += ((st === 'thinking' ? 2.6 : st === 'speaking' ? 1.5 : st === 'listening' ? 1.2 : 1) - speed) * 0.05;
      energy += ((st === 'idle' ? 0 : 1) - energy) * 0.06;
      angle += dt * 0.00028 * speed * (reduce || q === 'off' ? 0.15 : 1);
      const { R, cx, cy, baseY } = geom();
      const flick = reduce ? 1 : 0.93 + 0.07 * Math.sin(now * 0.021) * Math.sin(now * 0.0073);
      const pulse = st === 'speaking' ? 1 + 0.02 * Math.sin(now * 0.013) + 0.05 * holoSignal.speech
        : st === 'listening' ? 1 + 0.012 * Math.sin(now * 0.002) + 0.06 * holoSignal.mic
        : 1 + 0.012 * Math.sin(now * 0.002);
      const bob = reduce ? 0 : Math.sin(now * 0.0013) * R * 0.025;
      const col: [number, number, number] = [A[0] / 255, A[1] / 255, A[2] / 255];

      G.viewport(0, 0, canvas.width, canvas.height);
      G.clearColor(0, 0, 0, 0);
      G.clear(G.COLOR_BUFFER_BIT);
      const common = (p: WebGLProgram) => {
        G.useProgram(p);
        G.uniform2f(loc(p, 'uRes'), W, H);
        G.uniform2f(loc(p, 'uCenter'), cx, cy);
        G.uniform1f(loc(p, 'uR'), R);
        G.uniform1f(loc(p, 'uDpr'), dpr);
        G.uniform3f(loc(p, 'uColor'), col[0], col[1], col[2]);
      };
      const model3d = (p: WebGLProgram) => {
        G.uniform1f(loc(p, 'uPulse'), pulse);
        G.uniform1f(loc(p, 'uBob'), bob);
        G.uniform1f(loc(p, 'uCa'), Math.cos(angle));
        G.uniform1f(loc(p, 'uSa'), Math.sin(angle));
        G.uniform1f(loc(p, 'uFlick'), flick);
      };
      // arêtes
      common(pLine); model3d(pLine);
      G.uniform1f(loc(pLine, 'uEnergy'), energy);
      attr(pLine, 'aPos', bLines, 3);
      G.drawArrays(G.LINES, 0, model.edges.length * 2);
      // nœuds
      common(pPoint); model3d(pPoint);
      G.uniform1f(loc(pPoint, 'uScan'), Math.sin(now * 0.0021) * 0.85);
      G.uniform1f(loc(pPoint, 'uThink'), st === 'thinking' ? 1 : 0);
      attr(pPoint, 'aPos', bPts, 4);
      G.drawArrays(G.POINTS, 0, N);
      // particules
      if (!reduce && q !== 'off' && !soft) {
        common(pPart);
        G.uniform1f(loc(pPart, 'uBase'), baseY);
        G.uniform1f(loc(pPart, 'uTime'), now);
        attr(pPart, 'aP', bParts, 2);
        G.drawArrays(G.POINTS, 0, NP);
      }
      // impulsions pendant la parole / l'écoute : petit canevas 2D, seulement quand c'est actif
      const wantFx = energy > 0.02 && (st === 'speaking' || st === 'listening');
      if (wantFx) {
        fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        fctx.clearRect(0, 0, W, H);
        fctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 3; k++) {
          const ph = (now * 0.0008 + k / 3) % 1;
          const amp = st === 'listening' ? 0.25 + holoSignal.mic : 0.5 + holoSignal.speech;
          fctx.strokeStyle = `rgba(${A.join(',')},${Math.min(1, (1 - ph) * 0.6 * energy * amp)})`;
          fctx.lineWidth = 1.6;
          fctx.beginPath();
          fctx.ellipse(cx, baseY, R * (0.4 + ph * 1.1), R * (0.4 + ph * 1.1) * 0.24, 0, 0, Math.PI * 2);
          fctx.stroke();
        }
        fxActive = true;
      } else if (fxActive) {
        fctx.setTransform(1, 0, 0, 1, 0, 0);
        fctx.clearRect(0, 0, fx.width, fx.height);
        fxActive = false;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('aura:theme', onTheme);
      canvas.removeEventListener('webglcontextlost', onLost);
      G.getExtension('WEBGL_lose_context')?.loseContext();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="holo">
      <canvas ref={baseRef} className="holo-base" aria-hidden />
      <canvas ref={glRef} className="holo-gl" aria-hidden />
      <canvas ref={fxRef} className="holo-fx" aria-hidden />
    </div>
  );
}
