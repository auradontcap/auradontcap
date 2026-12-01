







export interface ModelCaps {
  textIn: boolean;
  textOut: boolean;
  imageIn: boolean;
  vision: boolean;
  tools: boolean;
  json: boolean;
  reasoning: boolean;
}
export const CAP_KEYS: (keyof ModelCaps)[] = ['textIn', 'textOut', 'imageIn', 'vision', 'tools', 'json', 'reasoning'];
export const CAP_LABEL: Record<keyof ModelCaps, string> = {
  textIn: 'Texte en entrée', textOut: 'Texte en sortie', imageIn: 'Image en entrée', vision: 'Vision', tools: 'Appel d’outils', json: 'Sortie JSON', reasoning: 'Raisonnement',
};

export type CapSource = 'tested' | 'declared' | 'catalog' | 'inferred' | 'unknown';


export interface CapRecord {
  
  declared?: Partial<ModelCaps>;
  
  tested?: { at: number; image?: boolean; tools?: boolean; cause: string; detail: string };
}

export interface CatalogRow {
  match: RegExp;
  caps: Partial<ModelCaps>;
  note: string;
}


export const CATALOG: CatalogRow[] = [
  { match: /(^|\/)qwen\/?qwen3\.8/i, caps: { imageIn: true, vision: true, tools: true, json: true, reasoning: true }, note: 'Qwen 3.8 : multimodal et appels d’outils (indiqué par l’utilisateur ; à confirmer par le test)' },
  { match: /llama-4-(scout|maverick)/i, caps: { imageIn: true, vision: true, tools: true, json: true }, note: 'Llama 4 : multimodal' },
  { match: /gpt-4o|gpt-4\.1|gpt-5|\bo4/i, caps: { imageIn: true, vision: true, tools: true, json: true }, note: 'OpenAI multimodal' },
  { match: /claude/i, caps: { imageIn: true, vision: true, tools: true, json: true }, note: 'Claude : multimodal' },
  { match: /gemini/i, caps: { imageIn: true, vision: true, tools: true, json: true }, note: 'Gemini : multimodal' },
  { match: /pixtral/i, caps: { imageIn: true, vision: true, tools: true }, note: 'Pixtral : multimodal' },
];


export const NON_CHAT = /(whisper|tts|embed|guard|moderation|rerank|transcri|speech|dall-e|imagen)/i;


const IMAGE_HINT = /(vision|\bvl\b|-vl|\bvl-|llava|gemma-3|minicpm-v|moondream|omni|multimodal|qvq)/i;
const REASONING_HINT = /(reason|\br1\b|\bo[134]\b|qwq|qwen3|thinking|deepseek-r)/i;

export interface Resolved {
  caps: ModelCaps;
  
  source: Record<keyof ModelCaps, CapSource>;
  note: string;
}

export function resolveCaps(modelId: string, rec?: CapRecord): Resolved {
  const chat = !NON_CHAT.test(modelId);
  const caps: ModelCaps = { textIn: chat, textOut: chat, imageIn: false, vision: false, tools: false, json: false, reasoning: false };
  const source = Object.fromEntries(CAP_KEYS.map((k) => [k, 'unknown'])) as Resolved['source'];
  let note = '';
  const set = (k: keyof ModelCaps, v: boolean, s: CapSource) => { caps[k] = v; source[k] = s; };

  if (chat && IMAGE_HINT.test(modelId)) { set('imageIn', true, 'inferred'); set('vision', true, 'inferred'); }
  if (REASONING_HINT.test(modelId)) set('reasoning', true, 'inferred');
  for (const row of CATALOG) {
    if (!row.match.test(modelId)) continue;
    for (const [k, v] of Object.entries(row.caps) as [keyof ModelCaps, boolean][]) set(k, v, 'catalog');
    note = row.note;
    break;
  }
  for (const [k, v] of Object.entries(rec?.declared ?? {}) as [keyof ModelCaps, boolean][]) set(k, v, 'declared');
  if (rec?.tested) {
    if (rec.tested.image !== undefined) { set('imageIn', rec.tested.image, 'tested'); set('vision', rec.tested.image, 'tested'); }
    if (rec.tested.tools !== undefined) set('tools', rec.tested.tools, 'tested');
  }
  return { caps, source, note };
}


export function visionRank(r: Resolved): number {
  if (!r.caps.imageIn || !r.caps.textIn) return 0;
  const s = r.source.imageIn;
  return s === 'tested' ? 4 : s === 'declared' ? 3 : s === 'catalog' ? 2 : s === 'inferred' ? 1 : 0;
}



export type VisionCause =
  | 'ok' | 'no-key' | 'api-unreachable' | 'bad-key' | 'model-missing' | 'model-unavailable' | 'rate-limit'
  | 'image-rejected' | 'no-image-support' | 'wrong-answer' | 'empty-answer' | 'config';

export const CAUSE_LABEL: Record<VisionCause, string> = {
  ok: 'Le modèle voit bien les images.',
  'no-key': 'Aucune clé API configurée pour ce fournisseur (erreur de configuration locale).',
  'api-unreachable': 'API inaccessible : le fournisseur ne répond pas (réseau, adresse ou service hors ligne).',
  'bad-key': 'Clé API refusée par le fournisseur (incorrecte, expirée ou sans droit sur ce modèle).',
  'model-missing': 'Modèle inexistant chez ce fournisseur (identifiant incorrect).',
  'model-unavailable': 'Modèle indisponible ou surchargé chez le fournisseur.',
  'rate-limit': 'Limite de débit atteinte : réessaie dans un moment.',
  'image-rejected': 'Image mal transmise : le fournisseur a refusé le format ou la taille de l’image.',
  'no-image-support': 'Le modèle existe mais ne sait pas traiter les images.',
  'wrong-answer': 'Le modèle a répondu mais n’a pas décrit l’image correctement : il ne la voit pas, ou la voit mal.',
  'empty-answer': 'Le modèle n’a renvoyé aucun texte (sa limite de sortie a peut-être été consommée par son raisonnement).',
  config: 'Erreur de configuration locale.',
};


export function classifyAiError(message: string, imageStep: boolean): VisionCause {
  const m = message.toLowerCase();
  const code = /http (\d{3})/.exec(m)?.[1];
  if (/fetch failed|enotfound|econnrefused|econnreset|etimedout|timeout|timed out|network|aborted|eai_again|certificate/.test(m) && !code) return 'api-unreachable';
  if (code === '401' || code === '403' || /invalid api key|incorrect api key|unauthorized|api key not valid/.test(m)) return 'bad-key';
  if (code === '429' || /rate.?limit|too many requests|quota/.test(m)) return 'rate-limit';
  if (code === '404' || /model_not_found|does not exist|not found|unknown model|no such model|decommissioned/.test(m)) return 'model-missing';
  if (code === '503' || code === '502' || code === '500' || code === '529' || /overloaded|unavailable|capacity/.test(m)) return 'model-unavailable';
  if (imageStep && (/image|multimodal|vision|modality|content.?type|unsupported.*(input|content)|does not support/.test(m))) {
    return /too large|size|resolution|dimension|format|base64|decode|invalid image|mime/.test(m) ? 'image-rejected' : 'no-image-support';
  }
  if (code === '413') return 'image-rejected';
  if (code === '400' || code === '422') return imageStep ? 'image-rejected' : 'config';
  return 'config';
}
