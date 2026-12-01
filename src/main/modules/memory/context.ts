import type { MemoryItem, MemoryKind } from '../../../shared/types';

export const MEMORY_CHAR_LIMIT = 6000;

const SECTIONS: { kind: MemoryKind; title: string }[] = [
  { kind: 'instruction', title: 'Instructions personnelles (à respecter)' },
  { kind: 'preference', title: 'Préférences' },
  { kind: 'info', title: 'Informations sur l’utilisateur' },
  { kind: 'project', title: 'Contexte de projets' },
];





export function buildMemoryContext(items: MemoryItem[]): { text: string; count: number; truncated: boolean } {
  const active = items.filter((i) => i.enabled && i.text.trim());
  if (active.length === 0) return { text: '', count: 0, truncated: false };
  const header = 'Mémoire fournie par l’utilisateur (stockée localement par AURADONTCAP). Respecte les instructions et préférences ; n’y fais référence que si c’est utile.';
  let out = header;
  let count = 0;
  let truncated = false;
  for (const { kind, title } of SECTIONS) {
    const list = active.filter((i) => i.kind === kind).sort((a, b) => a.createdAt - b.createdAt);
    if (!list.length) continue;
    const block = `\n\n${title} :`;
    if (out.length + block.length > MEMORY_CHAR_LIMIT) {
      truncated = true;
      break;
    }
    out += block;
    for (const it of list) {
      const line = `\n- ${it.text.trim().replace(/\s*\n\s*/g, ' ')}`;
      if (out.length + line.length > MEMORY_CHAR_LIMIT) {
        truncated = true;
        break;
      }
      out += line;
      count++;
    }
  }
  if (truncated) out += '\n(Mémoire tronquée : limite de taille atteinte.)';
  return { text: out, count, truncated };
}
