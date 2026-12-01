import { describe, expect, it } from 'vitest';
import type { MetricsSample, ModelInfo, ProviderConfig, TaskRouting } from '../src/shared/types';
import { resolveModel } from '../src/main/modules/ai/router';
import { evaluateAlerts, metricValue, DEFAULT_RULES } from '../src/main/modules/monitoring/alerts';
import { Sampler } from '../src/main/modules/monitoring/sampler';
import { ttl } from '../src/main/modules/monitoring/collector';
import { buildDiagnostic, decodeProductState, isSafeScanPath, isSafeToken, mapDefenderEvent, parseQuarantineList } from '../src/main/modules/security/parsers';

const prov = (id: string, enabled = true, defaultModel: string | null = null): ProviderConfig => ({
  id, label: id, protocol: 'openai', baseUrl: 'https://x', enabled, local: false, keys: [], activeKeyId: null, defaultModel,
  params: { temperature: 0.7, maxTokens: 1000 }, lastError: null,
});
const m = (providerId: string, id: string): ModelInfo => ({ id, providerId, label: id });
const auto: TaskRouting = { overrides: {}, autoSelect: true };

describe('routage des modèles', () => {
  const models = [m('a', 'claude-haiku-x'), m('a', 'claude-opus-x'), m('b', 'deepseek-coder-v2'), m('b', 'text-embedding-3')];
  const providers = [prov('a'), prov('b')];
  it('choisit un modèle spécialisé pour le code', () => expect(resolveModel('code', auto, providers, models)?.modelId).toBe('deepseek-coder-v2'));
  it('choisit un modèle rapide pour la conversation', () => expect(resolveModel('conversation', auto, providers, models)?.modelId).toBe('claude-haiku-x'));
  it('choisit un modèle puissant pour le raisonnement', () => expect(resolveModel('reasoning', auto, providers, models)?.modelId).toBe('claude-opus-x'));
  it('préfère la version la plus récente parmi les modèles équivalents', () => {
    const g = [m('a', 'gemini-2.5-flash'), m('a', 'gemini-3.8-flash'), m('a', 'gemini-3.1-flash-lite'), m('a', 'gemini-2.0-flash')];
    expect(resolveModel('conversation', auto, [prov('a')], g)?.modelId).toBe('gemini-3.8-flash');
  });
  it('respecte un choix manuel même si une version plus récente existe', () => {
    const g = [m('a', 'gemini-2.5-flash'), m('a', 'gemini-3.8-flash')];
    expect(resolveModel('conversation', { overrides: { conversation: 'a::gemini-2.5-flash' }, autoSelect: true }, [prov('a')], g)?.modelId).toBe('gemini-2.5-flash');
  });
  it('n’utilise jamais un modèle d’embedding', () => expect(resolveModel('system', auto, providers, [m('b', 'text-embedding-3')])).toBeNull());
  it('ignore les fournisseurs désactivés', () => expect(resolveModel('code', auto, [prov('a')], models)?.providerId).toBe('a'));
  it('respecte le choix manuel', () => {
    const r = resolveModel('code', { overrides: { code: 'a::claude-opus-x' }, autoSelect: true }, providers, models);
    expect(r).toMatchObject({ providerId: 'a', modelId: 'claude-opus-x' });
  });
  it('ignore un choix manuel vers un fournisseur désactivé', () => {
    const r = resolveModel('code', { overrides: { code: 'b::deepseek-coder-v2' }, autoSelect: true }, [prov('a'), prov('b', false)], models);
    expect(r?.providerId).toBe('a');
  });
  it('utilise le modèle par défaut quand l’auto est coupé', () => {
    const r = resolveModel('code', { overrides: {}, autoSelect: false }, [prov('a', true, 'my-model')], models);
    expect(r?.modelId).toBe('my-model');
  });
  it('renvoie null sans aucun modèle', () => expect(resolveModel('code', auto, [prov('a')], [])).toBeNull());
});

const sample = (over: Partial<MetricsSample> = {}): MetricsSample => ({
  t: 1_000_000,
  cpu: { load: 50, perCore: [], speedGHz: 3, tempC: { ok: false, reason: 'x' }, powerW: { ok: false, reason: 'x' } },
  mem: { totalB: 100, usedB: 50, availableB: 50 },
  gpu: { ok: false, reason: 'x' },
  disks: [{ mount: 'C:', fs: 'NTFS', sizeB: 100, usedB: 95, usePct: 95 }],
  diskIO: { ok: false, reason: 'x' },
  net: { ok: false, reason: 'x' },
  ...over,
});

describe('alertes matérielles', () => {
  it('ne déclenche rien pour un capteur indisponible', () => {
    expect(metricValue(sample(), 'cpu.temp')).toBeNull();
    expect(evaluateAlerts(sample(), DEFAULT_RULES, new Map()).some((e) => e.metric === 'cpu.temp')).toBe(false);
  });
  it('déclenche sur dépassement de seuil', () => {
    const ev = evaluateAlerts(sample(), DEFAULT_RULES, new Map());
    expect(ev.map((e) => e.metric)).toContain('disk.usePct');
    expect(ev.map((e) => e.metric)).not.toContain('cpu.load');
  });
  it('applique un délai entre deux alertes identiques', () => {
    const fired = new Map<string, number>();
    expect(evaluateAlerts(sample(), DEFAULT_RULES, fired)).toHaveLength(1);
    expect(evaluateAlerts(sample({ t: 1_000_000 + 60_000 }), DEFAULT_RULES, fired)).toHaveLength(0);
    expect(evaluateAlerts(sample({ t: 1_000_000 + 6 * 60_000 }), DEFAULT_RULES, fired)).toHaveLength(1);
  });
  it('lit la température quand elle existe', () => {
    const s = sample({ cpu: { load: 10, perCore: [], speedGHz: 3, tempC: { ok: true, value: 91 }, powerW: { ok: false, reason: 'x' } } });
    expect(evaluateAlerts(s, DEFAULT_RULES, new Map()).map((e) => e.metric)).toContain('cpu.temp');
  });
});

describe('économie de processeur', () => {
  it('ttl : réutilise la mesure pendant sa durée de vie puis la rafraîchit, et oublie les échecs', async () => {
    let t = 0;
    let n = 0;
    const get = ttl(async () => ++n, 1000, () => t);
    expect(await get()).toBe(1);
    t = 999;
    expect(await get()).toBe(1);
    t = 1000;
    expect(await get()).toBe(2);
    let fail = true;
    const g2 = ttl(async () => { if (fail) throw new Error('x'); return 'ok'; }, 1000, () => t);
    await g2().catch(() => undefined);
    fail = false;
    await new Promise((r) => setTimeout(r, 0));
    expect(await g2()).toBe('ok');
  });
  it('setPace : pause sans perdre l’abonnement, reprise au rythme demandé', async () => {
    let calls = 0;
    const s = new Sampler(async () => (calls++, sample()), () => undefined, 10);
    s.subscribe('a');
    await new Promise((r) => setTimeout(r, 30));
    s.setPace(0);
    expect(s.active).toBe(false);
    await new Promise((r) => setTimeout(r, 15));
    const n = calls;
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(n);
    s.setPace(10);
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBeGreaterThan(n);
    s.unsubscribe('a');
    expect(s.active).toBe(false);
  });
});

describe('échantillonneur', () => {
  it('ne mesure rien sans abonné et s’arrête au dernier désabonnement', async () => {
    let calls = 0;
    const s = new Sampler(async () => (calls++, sample()), () => undefined, 10);
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(0);
    s.subscribe('a');
    s.subscribe('b');
    await new Promise((r) => setTimeout(r, 45));
    expect(calls).toBeGreaterThan(1);
    s.unsubscribe('a');
    expect(s.active).toBe(true);
    s.unsubscribe('b');
    expect(s.active).toBe(false);
    const n = calls;
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(n);
  });
  it('borne l’historique', async () => {
    const s = new Sampler(async () => sample(), () => undefined, 5, 3);
    s.subscribe('a');
    await new Promise((r) => setTimeout(r, 60));
    s.stop();
    expect(s.getHistory().length).toBe(3);
  });
});

describe('sécurité : validation', () => {
  it.each([
    ['C:\\Users\\moi\\Downloads', true],
    ['D:/jeux/test.exe', true],
    ['\\\\serveur\\partage\\dossier', true],
    ['C:\\*', false],
    ['C:\\a\\..\\Windows', false],
    ['relatif\\chemin', false],
    ['C:\\a|b', false],
    ['C:\\a"; calc; "', false],
    ['', false],
  ])('chemin %s → %s', (p, ok) => expect(isSafeScanPath(p)).toBe(ok));
  it('refuse les jetons ressemblant à des options', () => {
    expect(isSafeToken('-Restore')).toBe(false);
    expect(isSafeToken('Trojan:Win32/Test')).toBe(true);
    expect(isSafeToken('')).toBe(false);
    expect(isSafeToken('a\nb')).toBe(false);
  });
});

describe('sécurité : décodage', () => {
  it('décode productState', () => {
    expect(decodeProductState('X', 0x061100)).toMatchObject({ realTimeOn: true, signaturesUpToDate: true });
    expect(decodeProductState('X', 0x060100)).toMatchObject({ realTimeOn: false, signaturesUpToDate: true });
    expect(decodeProductState('X', 0x061110)).toMatchObject({ realTimeOn: true, signaturesUpToDate: false });
    expect(decodeProductState('X', null)).toMatchObject({ realTimeOn: null, signaturesUpToDate: null });
  });
  it('analyse une liste de quarantaine tolérante', () => {
    const txt = 'Listing items\nThreat Name: Virus:DOS/EICAR_Test_File\nId: {abc}\nPath: file:_C:\\t\\eicar.com\n\nThreat Name: Trojan:X\nId: {def}\n';
    const items = parseQuarantineList(txt);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ name: 'Virus:DOS/EICAR_Test_File', id: '{abc}', originalPath: 'C:\\t\\eicar.com' });
    expect(items[1]!.originalPath).toBeNull();
    expect(parseQuarantineList('texte sans rapport')).toEqual([]);
  });
  it('mappe les événements Defender', () => {
    expect(mapDefenderEvent(5001, '2026-01-01T00:00:00.000Z', 'x')?.level).toBe('critical');
    expect(mapDefenderEvent(9999, null, null)).toBeNull();
  });
});

describe('diagnostic de sécurité', () => {
  const base = { defender: { antivirusEnabled: true, realTimeProtection: true, tamperProtection: true, signatureAgeDays: 1 }, firewallProfiles: [{ name: 'Public', enabled: true }], controlledFolderAccess: 1, others: [], startupCount: 12 };
  const state = (c: ReturnType<typeof buildDiagnostic>, id: string) => c.find((x) => x.id === id)?.state;
  it('tout est OK quand tout est actif', () => {
    const c = buildDiagnostic(base);
    expect(state(c, 'realtime')).toBe('ok');
    expect(state(c, 'firewall')).toBe('ok');
    expect(state(c, 'ransomware')).toBe('ok');
  });
  it('signale un temps réel coupé comme critique, sauf si un autre antivirus est actif', () => {
    const off = { ...base, defender: { ...base.defender, realTimeProtection: false } };
    expect(state(buildDiagnostic(off), 'realtime')).toBe('critical');
    expect(state(buildDiagnostic({ ...off, others: [{ name: 'Autre AV', realTimeOn: true, signaturesUpToDate: true }] }), 'realtime')).toBe('warning');
  });
  it('signale des signatures anciennes et un pare-feu coupé', () => {
    const c = buildDiagnostic({ ...base, defender: { ...base.defender, signatureAgeDays: 20 }, firewallProfiles: [{ name: 'Public', enabled: false }] });
    expect(state(c, 'signatures')).toBe('critical');
    expect(state(c, 'firewall')).toBe('warning');
  });
  it('reste « inconnu » quand une lecture échoue, sans rien inventer', () => {
    const c = buildDiagnostic({ defender: null, defenderError: 'indisponible', firewallProfiles: null, controlledFolderAccess: null, others: [], startupCount: null });
    expect(state(c, 'defender')).toBe('unknown');
    expect(state(c, 'firewall')).toBe('unknown');
    expect(state(c, 'ransomware')).toBe('unknown');
    expect(state(c, 'backups')).toBe('unknown');
  });
});
