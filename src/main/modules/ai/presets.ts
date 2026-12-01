import type { ProviderConfig } from '../../../shared/types';

export type Preset = Omit<ProviderConfig, 'id' | 'keys' | 'activeKeyId' | 'lastError' | 'enabled'> & { presetId: string };

const params = { temperature: 0.7, maxTokens: 2048 };


export const PRESETS: Preset[] = [
  { presetId: 'openai', label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', local: false, defaultModel: null, params },
  { presetId: 'anthropic', label: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', local: false, defaultModel: null, params },
  { presetId: 'gemini', label: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', local: false, defaultModel: null, params },
  { presetId: 'deepseek', label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', local: false, defaultModel: null, params },
  { presetId: 'mistral', label: 'Mistral', protocol: 'openai', baseUrl: 'https://api.mistral.ai/v1', local: false, defaultModel: null, params },
  { presetId: 'openrouter', label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', local: false, defaultModel: null, params },
  { presetId: 'groq', label: 'Groq', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1', local: false, defaultModel: null, params },
  { presetId: 'huggingface', label: 'Hugging Face', protocol: 'openai', baseUrl: 'https://router.huggingface.co/v1', local: false, defaultModel: null, params },
  { presetId: 'ollama', label: 'Ollama (local)', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', local: true, defaultModel: null, params },
  { presetId: 'lmstudio', label: 'LM Studio (local)', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', local: true, defaultModel: null, params },
  { presetId: 'custom', label: 'API compatible OpenAI (personnalisée)', protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', local: false, defaultModel: null, params },
];


export const KEY_PAGES: Record<string, string> = {
  groq: 'https://console.groq.com/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  openrouter: 'https://openrouter.ai/keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  gemini: 'https://aistudio.google.com/apikey',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  huggingface: 'https://huggingface.co/settings/tokens',
};


const PREFERRED: Record<string, (string | RegExp)[]> = {
  groq: ['llama-3.3-70b-versatile', /^llama-3\.1-8b/, /^openai\/gpt-oss-20b/, /llama/],
  mistral: ['mistral-small-latest', 'mistral-medium-latest', /^mistral-/],
  openrouter: [/llama-3\.3-70b-instruct:free/, /:free$/],
  deepseek: ['deepseek-chat'],
  gemini: [/^gemini-.*flash(?!.*(lite|image|tts|live|thinking))/, /^gemini-/],
};
const NOT_CHAT = /(whisper|tts|embed|guard|moderation|transcri|image|vision-preview|speech|distil-whisper|orpheus|playai)/i;


export function pickDefaultModel(presetId: string, ids: string[]): string | null {
  const chat = ids.filter((id) => !NOT_CHAT.test(id));
  for (const want of PREFERRED[presetId] ?? []) {
    const hit = typeof want === 'string' ? chat.find((i) => i === want || i.endsWith(`/${want}`)) : chat.find((i) => want.test(i));
    if (hit) return hit;
  }
  return chat[0] ?? null;
}
