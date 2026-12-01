import { z } from 'zod';
import type { Registry } from '../../core/registry';
import { runPowerShell } from '../security/powershell';
import { isGuid, parsePowerPlans, runPowercfg, type PowercfgRunner } from './power';
import { APPS_SCRIPT, DEVICES_SCRIPT, DISK_HEALTH_SCRIPT, DRIVERS_SCRIPT, RESTORE_POINTS_SCRIPT, HOTFIX_SCRIPT, PROTECTED_SERVICES, SERVICES_SCRIPT, SERVICE_ACTION_SCRIPT, SERVICE_NAME, STARTUP_SCRIPT } from './scripts';

export type PsRunner = (script: string, env: Record<string, string>) => Promise<string>;
export interface WinMgrDeps {
  run?: PsRunner;
  openUri?: (uri: string) => Promise<void> | void;
  powercfg?: PowercfgRunner;
}


export const SETTINGS_URIS = {
  update: 'ms-settings:windowsupdate',
  backup: 'ms-settings:backup',
  recovery: 'ms-settings:recovery',
  apps: 'ms-settings:appsfeatures',
  startup: 'ms-settings:startupapps',
  security: 'windowsdefender:',
} as const;

const asArray = (out: string): Record<string, unknown>[] => {
  const t = out.trim();
  if (!t) return [];
  const p: unknown = JSON.parse(t);
  return (Array.isArray(p) ? p : [p]) as Record<string, unknown>[];
};
const str = (v: unknown): string => (v == null ? '' : String(v));

export function registerWinMgrModule(reg: Registry, deps: WinMgrDeps = {}): void {
  const { logger, confirm } = reg.services;
  const run: PsRunner = deps.run ?? ((s, env) => runPowerShell(s, env, 90_000));

  reg.handle('win:services', null, async () =>
    asArray(await run(SERVICES_SCRIPT, {})).map((s) => ({
      name: str(s.Name),
      displayName: str(s.DisplayName),
      state: str(s.State),
      startMode: str(s.StartMode),
      account: str(s.Account),
      path: str(s.Path),
      protected: PROTECTED_SERVICES.has(str(s.Name).toLowerCase()),
    })),
  );

  reg.handle(
    'win:service:action',
    z.object({ name: z.string().regex(SERVICE_NAME), action: z.enum(['start', 'stop', 'restart', 'auto', 'manual', 'disabled']) }),
    async ({ name, action }) => {
      const risky = action === 'stop' || action === 'restart' || action === 'disabled';
      if (PROTECTED_SERVICES.has(name.toLowerCase()) && action !== 'start') {
        throw new Error(`« ${name} » est un service protégé (sécurité ou cœur de Windows) : AURADONTCAP ne l'arrête ni ne le modifie.`);
      }
      const label = { start: 'Démarrer', stop: 'Arrêter', restart: 'Redémarrer', auto: 'Démarrage automatique', manual: 'Démarrage manuel', disabled: 'Désactiver' }[action];
      const ok = await confirm({
        title: 'Modifier un service Windows',
        message: `${label} le service « ${name} » ?`,
        detail: risky ? 'Arrêter ou désactiver un service peut faire cesser de fonctionner un programme ou une fonction de Windows. Nécessite les droits administrateur.' : 'Nécessite les droits administrateur.',
        danger: risky,
      });
      if (!ok) return null;
      try {
        const out = await run(SERVICE_ACTION_SCRIPT, { AURA_SVC: name, AURA_ACTION: action });
        logger.audit('windows', `Service ${name} : ${action}`);
        return asArray(out)[0] ?? null;
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        logger.audit('windows', `Échec service ${name} : ${action} — ${m.slice(0, 200)}`);
        throw new Error(/access|accès|denied|refus/i.test(m) ? `Accès refusé : relance AURADONTCAP en administrateur pour modifier les services. (${m.slice(0, 160)})` : m);
      }
    },
  );

  reg.handle('win:apps', null, async () =>
    asArray(await run(APPS_SCRIPT, {})).map((a) => ({
      name: str(a.name), version: str(a.version), publisher: str(a.publisher), installDate: str(a.installDate),
      sizeMB: typeof a.sizeKB === 'number' ? Math.round(a.sizeKB / 1024) : null,
    })),
  );
  reg.handle('win:startup', null, async () =>
    asArray(await run(STARTUP_SCRIPT, {})).map((s) => ({ name: str(s.Name), command: str(s.Command), location: str(s.Location), user: str(s.User) })),
  );
  reg.handle('win:drivers', null, async () =>
    asArray(await run(DRIVERS_SCRIPT, {})).map((d) => ({ device: str(d.device), manufacturer: str(d.manufacturer), version: str(d.version), date: d.date ? str(d.date) : null, class: str(d.class) })),
  );
  reg.handle('win:devices', null, async () =>
    asArray(await run(DEVICES_SCRIPT, {})).map((d) => ({ name: str(d.name), class: str(d.class), status: str(d.status), manufacturer: str(d.manufacturer) })),
  );
  reg.handle('win:hotfixes', null, async () =>
    asArray(await run(HOTFIX_SCRIPT, {})).map((h) => ({ id: str(h.id), description: str(h.description), installedOn: h.installedOn ? str(h.installedOn) : null })),
  );

  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  reg.handle('win:disks', null, async () =>
    asArray(await run(DISK_HEALTH_SCRIPT, {})).map((d) => ({
      name: str(d.name), media: str(d.media), bus: str(d.bus), sizeGB: num(d.sizeGB), health: str(d.health), status: str(d.status),
      tempC: num(d.tempC), wear: num(d.wear), powerOnHours: num(d.powerOnHours), readErrors: num(d.readErrors), writeErrors: num(d.writeErrors),
    })),
  );
  reg.handle('win:restorePoints', null, async () => {
    try {
      return { points: asArray(await run(RESTORE_POINTS_SCRIPT, {})).map((p) => ({ seq: num(p.seq), description: str(p.description), date: p.date ? str(p.date) : null, type: str(p.type) })), error: null as string | null };
    } catch (e) {
      // Windows exige souvent les droits administrateur ou la protection du système activée : on le dit tel quel.
      return { points: [], error: e instanceof Error ? e.message : String(e) };
    }
  });

  const pc = deps.powercfg ?? runPowercfg;
  reg.handle('win:power:list', null, async () => parsePowerPlans(await pc(['/list'])));
  reg.handle('win:power:set', z.object({ guid: z.string().refine(isGuid, 'Identifiant de mode invalide') }), async ({ guid }) => {
    // Seuls les modes réellement présents sur ce PC peuvent être activés.
    const plan = parsePowerPlans(await pc(['/list'])).find((p) => p.guid === guid.toLowerCase());
    if (!plan) throw new Error('Ce mode d’alimentation n’existe pas sur ce PC.');
    if (plan.active) return parsePowerPlans(await pc(['/list']));
    const ok = await confirm({ title: 'Changer le mode d’alimentation', message: `Activer le mode « ${plan.name} » ?`, detail: 'Les performances et la consommation changent immédiatement ; tu peux revenir à l’ancien mode ici à tout moment.' });
    if (!ok) return null;
    await pc(['/setactive', plan.guid]);
    logger.audit('windows', `Mode d’alimentation : ${plan.name}`);
    return parsePowerPlans(await pc(['/list']));
  });

  reg.handle('win:openSettings', z.object({ page: z.enum(['update', 'apps', 'startup', 'security', 'backup', 'recovery']) }), async ({ page }) => {
    if (!deps.openUri) throw new Error('Ouverture des Paramètres indisponible.');
    await deps.openUri(SETTINGS_URIS[page]);
    return true;
  });
}
