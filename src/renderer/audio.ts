

export const SAMPLE_RATE = 16000;


export function downsample(input: Float32Array, from: number, to = SAMPLE_RATE): Float32Array {
  if (from === to) return input;
  if (from < to) throw new Error('Fréquence d’échantillonnage trop basse.');
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = a; k < b; k++) sum += input[k]!;
    out[i] = sum / Math.max(1, b - a);
  }
  return out;
}


export function encodeWav(samples: Float32Array, rate = SAMPLE_RATE): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); 
  v.setUint16(22, 1, true); 
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const rms = (b: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < b.length; i++) s += b[i]! * b[i]!;
  return Math.sqrt(s / Math.max(1, b.length));
};

export interface VadOptions {
  
  endSilenceSec: number;
  
  minSpeechSec: number;
  
  maxSpeechSec: number;
}
export const DEFAULT_VAD: VadOptions = { endSilenceSec: 0.9, minSpeechSec: 0.4, maxSpeechSec: 20 };





export class Vad {
  private floor = 0.005;
  private speaking = false;
  private chunks: Float32Array[] = [];
  private pre: Float32Array[] = [];
  private silence = 0;
  private speech = 0;
  private voiced = 0;

  constructor(private rate = SAMPLE_RATE, private opt: VadOptions = DEFAULT_VAD) {}

  
  get isSpeaking(): boolean {
    return this.speaking;
  }

  reset(): void {
    this.speaking = false;
    this.chunks = [];
    this.pre = [];
    this.silence = 0;
    this.speech = 0;
    this.voiced = 0;
  }

  push(block: Float32Array): Float32Array | null {
    const level = rms(block);
    const dur = block.length / this.rate;
    const loud = level > Math.max(0.012, this.floor * 3);
    if (!this.speaking) {
      
      this.floor = this.floor * 0.95 + level * 0.05;
      this.pre.push(block);
      if (this.pre.length > 4) this.pre.shift(); 
      this.voiced = loud ? this.voiced + 1 : 0;
      if (this.voiced >= 2) {
        this.speaking = true;
        this.chunks = [...this.pre];
        this.pre = [];
        this.silence = 0;
        this.speech = this.chunks.length * dur;
      }
      return null;
    }
    this.chunks.push(block);
    this.speech += dur;
    this.silence = loud ? 0 : this.silence + dur;
    if (this.silence >= this.opt.endSilenceSec || this.speech >= this.opt.maxSpeechSec) {
      const speechOnly = this.speech - this.silence;
      const out = speechOnly >= this.opt.minSpeechSec ? concat(this.chunks) : null;
      this.reset();
      return out;
    }
    return null;
  }

  
  flush(): Float32Array | null {
    const out = this.speaking && this.speech - this.silence >= this.opt.minSpeechSec ? concat(this.chunks) : null;
    this.reset();
    return out;
  }
}

export function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();





export function matchWake(transcript: string, wake: string): string | null {
  const w = norm(wake);
  const words = norm(transcript).split(' ').filter(Boolean);
  if (!w || words.length === 0) return null;
  const ww = w.split(' ').length;
  for (let i = 0; i <= Math.min(2, words.length - ww); i++) {
    if (words.slice(i, i + ww).join(' ') === w) return words.slice(i + ww).join(' ');
  }
  return null;
}
