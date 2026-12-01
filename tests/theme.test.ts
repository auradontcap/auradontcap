import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, sanitize, themeVars } from '../src/renderer/theme';

describe('personnalisation', () => {
  it('dérive les variables CSS de la couleur d’accent', () => {
    const v = themeVars({ ...DEFAULT_THEME, accent: '#1fc8ff' });
    expect(v['--red']).toBe('#1fc8ff');
    expect(v['--line']).toBe('rgba(31, 200, 255, 0.24)');
    expect(v['--red-deep']).toMatch(/^#[0-9a-f]{6}$/);
    expect(v['--red-hi']).toMatch(/^#[0-9a-f]{6}$/);
  });
  it('rejette les valeurs invalides (aucune injection CSS)', () => {
    expect(sanitize({ accent: 'red; background:url(x)' }).accent).toBe(DEFAULT_THEME.accent);
    expect(sanitize({ accent: '#FF00AA' }).accent).toBe('#ff00aa');
    expect(sanitize({ scale: 9 }).scale).toBe(1);
    expect(sanitize(null)).toEqual(DEFAULT_THEME);
  });
});
