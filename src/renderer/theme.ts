
export interface ThemePrefs { accent: string; scale: number; reduceMotion: boolean }
export const ACCENTS: { name: string; hex: string }[] = [
  { name: 'Bleu électrique', hex: '#5b8cff' },
  { name: 'Rouge néon', hex: '#ff1f4b' },
  { name: 'Orange', hex: '#ff7a1a' },
  { name: 'Ambre', hex: '#ffb020' },
  { name: 'Vert', hex: '#22d67a' },
  { name: 'Cyan', hex: '#1fc8ff' },
  { name: 'Violet', hex: '#a45bff' },
  { name: 'Rose', hex: '#ff3fb0' },
];
export const DEFAULT_THEME: ThemePrefs = { accent: '#5b8cff', scale: 1, reduceMotion: false };

const HEX = /^#[0-9a-f]{6}$/i;
const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const mix = (c: [number, number, number], t: [number, number, number], k: number) => c.map((v, i) => Math.round(v + (t[i]! - v) * k)) as [number, number, number];
const toHex = (c: number[]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

export function sanitize(p: Partial<ThemePrefs> | null | undefined): ThemePrefs {
  return {
    accent: p?.accent && HEX.test(p.accent) ? p.accent.toLowerCase() : DEFAULT_THEME.accent,
    scale: typeof p?.scale === 'number' && p.scale >= 0.85 && p.scale <= 1.3 ? Math.round(p.scale * 20) / 20 : 1,
    reduceMotion: p?.reduceMotion === true,
  };
}


export function themeVars(t: ThemePrefs): Record<string, string> {
  const c = rgb(t.accent);
  const [r, g, b] = c;
  
  const dk = mix([13, 15, 21], c, 0.05);
  const bg = mix([6, 7, 11], c, 0.035);
  return {
    '--ar': `${r}, ${g}, ${b}`,
    '--ar-deep': mix(c, [0, 0, 0], 0.45).join(', '),
    '--dk': dk.join(', '),
    '--bg': toHex(bg),
    '--panel-solid': toHex(mix([17, 19, 27], c, 0.05)),
    '--red': t.accent,
    '--red-hi': toHex(mix(c, [255, 255, 255], 0.35)),
    '--red-deep': toHex(mix(c, [0, 0, 0], 0.45)),
    '--line': `rgba(${r}, ${g}, ${b}, 0.24)`,
    '--line-hi': `rgba(${r}, ${g}, ${b}, 0.6)`,
    '--glow': `0 0 18px rgba(${r}, ${g}, ${b}, 0.5)`,
  };
}

export function loadTheme(): ThemePrefs {
  try {
    return sanitize(JSON.parse(localStorage.getItem('theme') ?? 'null') as Partial<ThemePrefs> | null);
  } catch {
    return DEFAULT_THEME;
  }
}
export function saveTheme(t: ThemePrefs): void {
  try {
    localStorage.setItem('theme', JSON.stringify(t));
  } catch {
    /* stockage indisponible */
  }
}
export function applyTheme(t: ThemePrefs, root: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(themeVars(t))) root.style.setProperty(k, v);
  root.style.setProperty('zoom', String(t.scale));
  root.dataset.reduceMotion = t.reduceMotion ? '1' : '0';
  window.dispatchEvent(new CustomEvent('aura:theme'));
}
