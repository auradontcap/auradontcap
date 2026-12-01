import { checkUrl } from './scriptGuard';










export type ScriptStep =
  | { type: 'url'; url: string }
  | { type: 'wait'; ms: number }
  | { type: 'keys'; keys: string }
  | { type: 'click'; name: string }
  | { type: 'expect'; name: string; absent: boolean };

export const MAX_SCRIPT_STEPS = 40;

export function parseDeskScript(text: string): { ok: true; steps: ScriptStep[] } | { ok: false; error: string; line: number } {
  const steps: ScriptStep[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw || raw.startsWith('#')) continue;
    const bad = (error: string) => ({ ok: false as const, error, line: i + 1 });
    const m = /^(\S+)\s*(.*)$/.exec(raw)!;
    const cmd = m[1]!.toLowerCase().replace(/[éè]/g, 'e');
    const arg = m[2]!.trim();
    const quoted = /^"([^"]{1,120})"$/.exec(arg)?.[1];
    if (cmd === 'ouvrir') {
      const c = checkUrl(arg);
      if (!c.ok) return bad(`Lien refusé : ${c.reason}`);
      steps.push({ type: 'url', url: c.url });
    } else if (cmd === 'attendre') {
      const mm = /^(\d+(?:[.,]\d+)?)\s*(ms|s)?$/i.exec(arg);
      if (!mm) return bad('Durée invalide (ex. « attendre 3 » ou « attendre 1500ms »).');
      const ms = Math.round(parseFloat(mm[1]!.replace(',', '.')) * ((mm[2] ?? 's').toLowerCase() === 'ms' ? 1 : 1000));
      if (ms < 100 || ms > 60_000) return bad('Durée entre 100 ms et 60 s.');
      steps.push({ type: 'wait', ms });
    } else if (cmd === 'touches') {
      if (!/^(ctrl|shift|alt)(\+(ctrl|shift|alt))*\+[a-z0-9]$|^(ctrl\+|shift\+|alt\+)*(f([1-9]|1[0-2])|enter|tab|esc|escape|backspace|delete|home|end|pageup|pagedown|up|down|left|right|space|[a-z0-9])$/i.test(arg)) return bad('Combinaison invalide (ex. « ctrl+shift+m »).');
      steps.push({ type: 'keys', keys: arg.toLowerCase() });
    } else if (cmd === 'cliquer') {
      if (!quoted) return bad('Écris le nom entre guillemets : cliquer "Couper le micro".');
      steps.push({ type: 'click', name: quoted });
    } else if (cmd === 'verifier') {
      const abs = /^absent\s+"([^"]{1,120})"$/i.exec(arg)?.[1];
      const name = abs ?? quoted;
      if (!name) return bad('Écris le texte entre guillemets : verifier "Micro coupé".');
      steps.push({ type: 'expect', name, absent: abs !== undefined });
    } else return bad(`Commande inconnue « ${m[1]} » (ouvrir, attendre, touches, cliquer, verifier).`);
    if (steps.length > MAX_SCRIPT_STEPS) return bad(`Maximum ${MAX_SCRIPT_STEPS} étapes.`);
  }
  if (!steps.length) return { ok: false, error: 'Scénario vide.', line: 0 };
  return { ok: true, steps };
}

export interface UiElement { id: number; name: string; type: string; x: number; y: number; w: number; h: number }

/** Trouve un élément par son nom : exact d'abord (sans casse), puis « contient ». */
export function findUiElement(els: UiElement[], name: string): UiElement | null {
  const n = name.trim().toLowerCase();
  return els.find((e) => e.name.toLowerCase() === n) ?? els.find((e) => e.name.toLowerCase().includes(n)) ?? null;
}
