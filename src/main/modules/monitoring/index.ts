import { join } from 'node:path';
import si from 'systeminformation';
import { z } from 'zod';
import type { AlertRule, MetricsSample, ProcessInfo } from '../../../shared/types';
import { JsonStore } from '../../core/store';
import type { Registry } from '../../core/registry';
import { DEFAULT_RULES, evaluateAlerts } from './alerts';
import { needsFor, type Needs, ALL_NEEDS } from './needs';
import { collectSample, collectStatic, summarizeForAi } from './collector';
import { DEFAULT_LHM_URL, LhmClient, isLoopbackUrl } from './lhm';
import { Sampler } from './sampler';
import { NativeSource } from './native';
import { DEVICE_LOOKUP_SCRIPT, DEVICE_TOGGLE_SCRIPT, INVENTORY_SCRIPT, PNP_ID, TOGGLABLE_CLASSES, normalizeInventory } from './inventory';
import { runPowerShell } from '../security/powershell';
import { existsSync } from 'node:fs';
import { applyLhmConfig, isLhmExe, launchLhm } from './lhmLaunch';

export interface MonitoringDeps {
  /** Exécuteur PowerShell (injectable pour les tests). */
  run?: (script: string, env?: Record<string, string>) => Promise<string>;
  openDeviceManager?: () => void;
}

export interface MonitoringApi {
  /** Résumé textuel des mesures actuelles, pour le contexte envoyé à l'IA (à la demande de l'utilisateur). */
  getSystemContext: () => Promise<string>;
  /** Reçoit chaque mesure (utilisé par les automatisations). Renvoie la fonction de désabonnement. */
  addSampleListener: (cb: (s: MetricsSample) => void) => () => void;
  /** Demande / libère l'échantillonnage pour un consommateur interne. */
  subscribe: (id: string) => void;
  unsubscribe: (id: string) => void;
  /** Rythme d'échantillonnage en ms (0 = pause) : ralenti quand la fenêtre est réduite ou qu'un jeu tourne. */
  setPace: (ms: number) => void;
  /** Chemins des exécutables en cours (sonde PowerShell déjà chargée, sans nouveau processus). */
  processPaths: () => Promise<string[]>;
  /** Processus portant exactement ce nom (insensible à la casse), hors processus protégés. */
  findProcesses: (name: string) => Promise<{ pid: number; name: string }[]>;
  killPid: (pid: number) => void;
  /** Au démarrage de l'application : lance LibreHardwareMonitor en arrière-plan si l'utilisateur l'a demandé. */
  startLhmIfWanted: () => Promise<void>;
}

export function registerMonitoringModule(reg: Registry, deps: MonitoringDeps = {}): MonitoringApi {
  const { logger, emit, paths, confirm } = reg.services;
  const run = deps.run ?? ((sc: string, env: Record<string, string> = {}) => runPowerShell(sc, env, 90_000));
  const rules = new JsonStore<{ rules: AlertRule[]; lhmUrl: string; lhmExe: string; lhmAuto: boolean }>(join(paths.data, 'monitoring.json'), { rules: DEFAULT_RULES, lhmUrl: DEFAULT_LHM_URL, lhmExe: '', lhmAuto: false });
  const lhm = new LhmClient(() => (isLoopbackUrl(rules.get().lhmUrl) ? rules.get().lhmUrl : DEFAULT_LHM_URL));
  const lastFired = new Map<string, number>();

  const listeners = new Set<(s: MetricsSample) => void>();
  const native = new NativeSource();
  let needs: Needs = ALL_NEEDS;
  const sampler = new Sampler(() => collectSample(() => lhm.read(), native, () => needs), (s) => {
    emit('mon:sample', s);
    for (const l of listeners) {
      try {
        l(s);
      } catch (e) {
        logger.error('monitoring', `Écouteur de mesures en erreur : ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (const a of evaluateAlerts(s, rules.get().rules, lastFired)) {
      logger.warn('monitoring', `Alerte ${a.metric} : ${a.value} ≥ ${a.threshold}`);
      emit('mon:alert', a);
    }
  }, 1000, 900, (active) => (active ? native.start() : native.stop()));
  /** Recalcule les sondes utiles d'après les pages abonnées et les alertes actives ; coupe celles qui ne servent plus. */
  const recompute = (): void => {
    needs = needsFor(sampler.ids(), rules.get().rules);
    native.setNeeds(needs);
  };
  const subscribe = (id: string): void => {
    sampler.subscribe(id);
    recompute();
  };
  const unsubscribe = (id: string): void => {
    sampler.unsubscribe(id);
    recompute();
  };
  reg.onDispose(() => {
    sampler.stop();
    native.dispose();
  });

  let staticCache: Awaited<ReturnType<typeof collectStatic>> | null = null;

  reg.handle('mon:static', null, async () => (staticCache ??= await collectStatic()));
  reg.handle('mon:subscribe', z.object({ id: z.string().max(80) }), ({ id }) => {
    subscribe(id);
    return true;
  });
  reg.handle('mon:unsubscribe', z.object({ id: z.string().max(80) }), ({ id }) => {
    unsubscribe(id);
    return true;
  });
  reg.handle('mon:history', null, () => sampler.getHistory());
  reg.handle('mon:native:status', null, () => native.status());

  reg.handle('hw:inventory', null, async () => normalizeInventory(JSON.parse((await run(INVENTORY_SCRIPT)).trim() || '{}')));
  reg.handle('hw:device:set', z.object({ id: z.string().regex(PNP_ID), enable: z.boolean() }), async ({ id, enable }) => {
    const raw = (await run(DEVICE_LOOKUP_SCRIPT, { AURA_DEV: id })).trim();
    const dev = raw ? (JSON.parse(raw) as { name?: string; cls?: string }) : null;
    if (!dev?.cls) throw new Error('Périphérique introuvable.');
    if (!TOGGLABLE_CLASSES.has(dev.cls)) throw new Error(`« ${dev.name} » (${dev.cls}) fait partie du cœur du PC : AURADONTCAP ne l’active ni ne le désactive.`);
    const ok = await confirm({
      title: enable ? 'Activer un périphérique' : 'Désactiver un périphérique',
      message: `${enable ? 'Activer' : 'Désactiver'} « ${dev.name} » ?`,
      detail: 'Nécessite les droits administrateur. Tu peux revenir en arrière ici à tout moment.',
      danger: !enable,
    });
    if (!ok) return false;
    try {
      await run(DEVICE_TOGGLE_SCRIPT, { AURA_DEV: id, AURA_ENABLE: enable ? '1' : '0' });
    } catch (e) {
      throw new Error(/access|refus|denied|accès|administrat/i.test(String(e)) ? 'Droits administrateur requis : relance AURADONTCAP en tant qu’administrateur pour modifier ce périphérique.' : `Échec : ${e instanceof Error ? e.message : String(e)}`);
    }
    logger.audit('materiel', `Périphérique ${enable ? 'activé' : 'désactivé'} : ${dev.name} (${dev.cls})`);
    return true;
  });
  reg.handle('hw:devmgr', null, () => {
    if (!deps.openDeviceManager) throw new Error('Ouverture indisponible.');
    deps.openDeviceManager();
    return true;
  });

  reg.handle('mon:lhm:get', null, () => rules.get().lhmUrl);
  reg.handle('mon:lhm:set', z.object({ url: z.string().max(200) }), ({ url }) => {
    if (!isLoopbackUrl(url)) throw new Error('Adresse refusée : seules les adresses locales (http://127.0.0.1:8085/data.json) sont acceptées.');
    rules.update((d) => {
      d.lhmUrl = url;
    });
    lhm.reset();
    logger.audit('monitoring', `Adresse LibreHardwareMonitor : ${url}`);
    return url;
  });

  const lhmRunning = async (): Promise<boolean> => {
    if ((await lhm.read()).ok) return true;
    for (const n of ['LibreHardwareMonitor.exe', 'LibreHardwareMonitor']) if ((await findProcesses(n)).length > 0) return true;
    return false;
  };
  const launchState = async () => {
    const { lhmExe, lhmAuto } = rules.get();
    return { exe: lhmExe, auto: lhmAuto, exists: !!lhmExe && existsSync(lhmExe), running: await lhmRunning() };
  };
  reg.handle('mon:lhm:launch:get', null, launchState);
  reg.handle('mon:lhm:launch:set', z.object({ exe: z.string().max(500).optional(), auto: z.boolean().optional() }), async ({ exe, auto }) => {
    if (exe !== undefined) {
      if (exe !== '' && (!isLhmExe(exe) || !existsSync(exe))) throw new Error('Choisis le fichier LibreHardwareMonitor.exe.');
      rules.update((d) => void (d.lhmExe = exe));
      logger.audit('monitoring', exe ? `LibreHardwareMonitor : programme choisi (${exe})` : 'LibreHardwareMonitor : programme oublié');
    }
    if (auto !== undefined) {
      const { lhmExe } = rules.get();
      if (auto) {
        if (!lhmExe) throw new Error('Choisis d’abord LibreHardwareMonitor.exe.');
        const ok = await confirm({
          title: 'Lancer LibreHardwareMonitor avec AURADONTCAP',
          message: 'À chaque démarrage d’AURADONTCAP, LibreHardwareMonitor sera lancé en arrière-plan.',
          detail: 'Windows te demandera la confirmation administrateur (UAC), nécessaire pour lire les capteurs. Pour fonctionner discrètement, AURADONTCAP règle LibreHardwareMonitor.config (dans son dossier) : démarrage réduit, réduit dans la zone de notification, serveur web local activé. Tu peux le désactiver ici à tout moment.',
        });
        if (!ok) return launchState();
        applyLhmConfig(lhmExe);
      }
      rules.update((d) => void (d.lhmAuto = auto));
      logger.audit('monitoring', `Lancement automatique de LibreHardwareMonitor : ${auto ? 'activé' : 'désactivé'}`);
    }
    return launchState();
  });
  reg.handle('mon:lhm:launch:now', null, async () => {
    const { lhmExe } = rules.get();
    if (!lhmExe || !existsSync(lhmExe)) throw new Error('LibreHardwareMonitor.exe introuvable : choisis-le d’abord.');
    if (!(await lhmRunning())) await launchLhm(lhmExe);
    return launchState();
  });

  reg.handle('mon:alerts:get', null, () => rules.get().rules);
  reg.handle(
    'mon:alerts:set',
    z.array(
      z.object({
        id: z.string(),
        metric: z.enum(['cpu.load', 'cpu.temp', 'mem.usedPct', 'gpu.temp', 'gpu.load', 'disk.usePct']),
        threshold: z.number().min(1).max(200),
        enabled: z.boolean(),
      }),
    ),
    (next) => {
      rules.update((d) => {
        d.rules = next;
      });
      recompute();
      return next;
    },
  );

  reg.handle('mon:processes', null, async (): Promise<ProcessInfo[]> => {
    const p = await si.processes();
    return p.list.map((x) => ({
      pid: x.pid,
      name: x.name,
      cpu: Math.round(x.cpu * 10) / 10,
      memMB: Math.round(x.memRss / 1024),
      path: x.path || '',
    }));
  });

  reg.handle('mon:process:kill', z.object({ pid: z.number().int().positive(), name: z.string().max(260) }), async ({ pid, name }) => {
    if (pid <= 4 || pid === process.pid) throw new Error('Ce processus ne peut pas être arrêté depuis AURADONTCAP.');
    const current = (await si.processes()).list.find((p) => p.pid === pid);
    if (!current || current.name !== name) throw new Error('Le processus a changé ou n’existe plus : actualisez la liste.');
    const ok = await confirm({
      title: 'Arrêter un processus',
      message: `Arrêter « ${name} » (PID ${pid}) ?`,
      detail: 'Les données non enregistrées de ce programme peuvent être perdues.',
      danger: true,
    });
    if (!ok) return false;
    process.kill(pid);
    logger.audit('monitoring', `Processus arrêté : ${name} (PID ${pid})`);
    return true;
  });

  const findProcesses = async (name: string) =>
    (await si.processes()).list.filter((p) => p.name.toLowerCase() === name.toLowerCase()).map((p) => ({ pid: p.pid, name: p.name }));

  return {
    startLhmIfWanted: async () => {
      const { lhmAuto, lhmExe } = rules.get();
      if (!lhmAuto || !lhmExe || !existsSync(lhmExe)) return;
      try {
        if (await lhmRunning()) return;
        await launchLhm(lhmExe);
        logger.info('monitoring', 'LibreHardwareMonitor lancé en arrière-plan');
      } catch (e) {
        logger.warn('monitoring', `LibreHardwareMonitor non lancé (UAC refusé ou programme introuvable) : ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    getSystemContext: async () => {
      const l = sampler.last();
      return summarizeForAi(l && Date.now() - l.t < 10_000 && l.disks.length && l.gpu.ok ? l : await collectSample(() => lhm.read(), native, () => ALL_NEEDS));
    },
    addSampleListener: (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    setPace: (ms) => { native.setPace(ms); sampler.setPace(ms); },
    subscribe,
    unsubscribe,
    processPaths: () => native.processPaths(),
    findProcesses: async (name) => {
      const n = name.toLowerCase();
      return (await si.processes()).list.filter((p) => p.pid > 4 && p.pid !== process.pid && p.name.toLowerCase() === n).map((p) => ({ pid: p.pid, name: p.name }));
    },
    killPid: (pid) => {
      if (pid <= 4 || pid === process.pid) throw new Error('Ce processus ne peut pas être arrêté depuis AURADONTCAP.');
      process.kill(pid);
    },
  };
}
