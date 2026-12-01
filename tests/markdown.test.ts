import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/renderer/markdown';

describe('rendu Markdown sûr', () => {
  it('échappe le HTML brut et les scripts', () => {
    const h = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(h).not.toContain('<script');
    expect(h).not.toContain('<img');
    expect(h).toContain('&lt;script&gt;');
  });
  it('titres, listes, gras, code et liens [[ ]]', () => {
    const h = renderMarkdown('# T\n- a **b**\n- c\n\nvoir [[Note X|alias]] et `[[pas]]` #tag');
    expect(h).toContain('<h1>T</h1>');
    expect(h).toContain('<li>a <b>b</b></li>');
    expect(h).toContain('<a class="wl" data-t="Note X">alias</a>');
    expect(h).toContain('<code>[[pas]]</code>');
    expect(h).toContain('<span class="tg">#tag</span>');
  });
  it('un lien externe n’est pas cliquable, une cible ne peut pas sortir de l’attribut', () => {
    expect(renderMarkdown('[x](https://a.b)')).not.toContain('<a');
    expect(renderMarkdown('[[a" onclick="x]]')).not.toContain('onclick="');
  });
});
