import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import type {
  DefenderStatus,
  FirewallProfile,
  FirewallRule,
  OtherAntivirus,
  QuarantineItem,
  ScanState,
  SecurityEvent,
  ThreatRecord,
} from '../../../shared/types';
import type { Registry } from '../../core/registry';
import type { Vault } from '../../core/vault';
import { buildDiagnostic, decodeProductState, isSafeScanPath, isSafeToken, mapDefenderEvent, parseQuarantineList } from './parsers';
import { runMpCmd, runPowerShell, runPowerShellJson, spawnPowerShell } from './powershell';

const SEVERITY: Record<number, string> = { 1: 'Faible', 2: 'Moyenne', 4: 'Élevée', 5: 'Sévère' };

const SCRIPTS = {
  status:
    "Get-MpComputerStatus | ForEach-Object { [pscustomobject]@{ av=$_.AntivirusEnabled; rtp=$_.RealTimeProtectionEnabled; bm=$_.BehaviorMonitorEnabled; ioav=$_.IOavProtectionEnabled; tamper=$_.IsTamperProtected; sigVer=$_.AntivirusSignatureVersion; sigAt=(ISO $_.AntivirusSignatureLastUpdated); sigAge=$_.AntivirusSignatureAge; quick=(ISO $_.QuickScanEndTime); full=(ISO $_.FullScanEndTime); engine=$_.AMEngineVersion } } | ConvertTo-Json -Compress",
  threats:
    "$names=@{}; Get-MpThreat | ForEach-Object { $names[[string]$_.ThreatID]=$_ }; " +
    "@(Get-MpThreatDetection | Sort-Object InitialDetectionTime -Descending | Select-Object -First 100 | ForEach-Object { $t=$names[[string]$_.ThreatID]; [pscustomobject]@{ id=[string]$_.DetectionID; name=$(if($t){$t.ThreatName}else{'ID '+$_.ThreatID}); sev=$(if($t){[int]$t.SeverityID}else{$null}); cat=$(if($t){[int]$t.CategoryID}else{$null}); res=@($_.Resources); at=(ISO $_.InitialDetectionTime); ok=$_.ActionSuccess } }) | ConvertTo-Json -Compress -Depth 4",
  update: 'Update-MpSignature',
  fwProfiles:
    "@(Get-NetFirewallProfile | ForEach-Object { [pscustomobject]@{ name=[string]$_.Name; enabled=([string]$_.Enabled -eq 'True'); inbound=[string]$_.DefaultInboundAction; outbound=[string]$_.DefaultOutboundAction } }) | ConvertTo-Json -Compress",
  fwRules:
    "$q=[WildcardPattern]::Escape($env:AURA_Q); @(Get-NetFirewallRule | Where-Object { $_.DisplayName -like ('*'+$q+'*') } | Select-Object -First 200 | ForEach-Object { [pscustomobject]@{ name=[string]$_.Name; display=[string]$_.DisplayName; enabled=([string]$_.Enabled -eq 'True'); dir=[string]$_.Direction; action=[string]$_.Action } }) | ConvertTo-Json -Compress",
  fwToggle: "Set-NetFirewallRule -Name $env:AURA_RULE -Enabled $env:AURA_STATE",
  others:
    "@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { [pscustomobject]@{ name=$_.displayName; state=[int64]$_.productState } }) | ConvertTo-Json -Compress",
  prefs: "Get-MpPreference | ForEach-Object { [pscustomobject]@{ cfa=[int]$_.EnableControlledFolderAccess; pua=[int]$_.PUAProtection } } | ConvertTo-Json -Compress",
  startupCount: "@(Get-CimInstance Win32_StartupCommand).Count",
  events:
    "@(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Windows Defender/Operational'; Id=1116,1117,1118,1119,5001,5004,5007,5010,5012} -MaxEvents 60 | ForEach-Object { [pscustomobject]@{ id=[int]$_.Id; at=(ISO $_.TimeCreated); msg=$_.Message } }) | ConvertTo-Json -Compress",
} as const;

export function registerSecurityModule(
  reg: Registry,
  deps: { vault: Vault; pickPath: (kind: 'file' | 'folder') => Promise<string | null> },
): void {
  const { logger, emit, confirm } = reg.services;

  let scan: ScanState = { running: false, type: null, target: null, startedAt: null, finishedAt: null, exitOk: null, message: null };
  let scanProc: ChildProcess | null = null;
  const events: SecurityEvent[] = [];
  const pushEvent = (e: SecurityEvent) => {
    events.push(e);
    if (events.length > 300) events.shift();
  };
  reg.onDispose(() => scanProc?.kill());

  async function defender(): Promise<DefenderStatus> {
    const [r] = await runPowerShellJson<{
      av: boolean | null; rtp: boolean | null; bm: boolean | null; ioav: boolean | null; tamper: boolean | null;
      sigVer: string | null; sigAt: string | null; sigAge: number | null; quick: string | null; full: string | null; engine: string | null;
    }>(SCRIPTS.status);
    if (!r) throw new Error('Microsoft Defender n’a renvoyé aucun état.');
    return {
      antivirusEnabled: r.av, realTimeProtection: r.rtp, behaviorMonitor: r.bm, ioavProtection: r.ioav, tamperProtection: r.tamper,
      signatureVersion: r.sigVer, signatureUpdatedAt: r.sigAt, signatureAgeDays: r.sigAge,
      lastQuickScan: r.quick, lastFullScan: r.full, engineVersion: r.engine,
    };
  }

  async function firewallProfiles(): Promise<FirewallProfile[]> {
    const rows = await runPowerShellJson<{ name: string; enabled: boolean; inbound: string; outbound: string }>(SCRIPTS.fwProfiles);
    return rows.map((r) => ({ name: r.name, enabled: r.enabled, defaultInbound: r.inbound, defaultOutbound: r.outbound }));
  }

  async function others(): Promise<OtherAntivirus[]> {
    const rows = await runPowerShellJson<{ name: string; state: number }>(SCRIPTS.others);
    return rows.map((r) => decodeProductState(r.name, r.state));
  }

  async function cfaMode(): Promise<number> {
    const [r] = await runPowerShellJson<{ cfa: number }>(SCRIPTS.prefs);
    if (!r) throw new Error('Préférences Defender illisibles.');
    return r.cfa;
  }

  reg.handle('sec:defender:status', null, defender);
  reg.handle('sec:firewall:status', null, firewallProfiles);
  reg.handle('sec:others', null, others);
  reg.handle('sec:ransomware', null, async () => ({ controlledFolderAccess: await cfaMode() }));

  reg.handle('sec:threats', null, async (): Promise<ThreatRecord[]> => {
    const rows = await runPowerShellJson<{ id: string; name: string; sev: number | null; cat: number | null; res: string[]; at: string | null; ok: boolean | null }>(SCRIPTS.threats);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      severity: r.sev !== null ? (SEVERITY[r.sev] ?? `Niveau ${r.sev}`) : null,
      category: r.cat !== null ? `Catégorie Defender n°${r.cat}` : null,
      resources: (r.res ?? []).map((x) => String(x).replace(/^file:_?/i, '')),
      detectedAt: r.at,
      status: r.ok === true ? 'Action appliquée' : r.ok === false ? 'Action non appliquée' : null,
      engine: 'Microsoft Defender',
    }));
  });

  reg.handle('sec:quarantine:list', null, async (): Promise<{ items: QuarantineItem[]; raw: string }> => {
    const raw = await runMpCmd(['-Restore', '-ListAll']);
    return { items: parseQuarantineList(raw), raw: raw.slice(0, 4000) };
  });

  reg.handle('sec:quarantine:restore', z.object({ name: z.string().max(512), path: z.string().max(1024).nullable() }), async ({ name, path }) => {
    if (!isSafeToken(name)) throw new Error('Nom d’élément invalide.');
    const ok = await confirm({
      title: 'Restaurer depuis la quarantaine',
      message: `Restaurer « ${name} » ?`,
      detail: `${path ? 'Emplacement d’origine : ' + path + '\n\n' : ''}Cet élément a été jugé dangereux par Microsoft Defender. Ne le restaurez que si vous êtes certain qu’il s’agit d’un faux positif.`,
      danger: true,
    });
    if (!ok) return false;
    const out = await runMpCmd(['-Restore', '-Name', name]);
    logger.audit('security', `Restauration de quarantaine demandée : ${name}`);
    return out.slice(0, 1000);
  });

  reg.handle('sec:signatures:update', null, async () => {
    await runPowerShell(SCRIPTS.update, {}, 5 * 60_000);
    logger.audit('security', 'Mise à jour des signatures Defender demandée');
    return true;
  });

  // ───────────── Analyses ─────────────
  reg.handle('sec:scan:state', null, () => scan);

  reg.handle('sec:scan:start', z.object({ type: z.enum(['quick', 'full', 'custom']), path: z.string().max(1024).optional() }), async ({ type, path }) => {
    if (scan.running) throw new Error('Une analyse est déjà en cours.');
    const env: Record<string, string> = {};
    let script: string;
    if (type === 'custom') {
      if (!path || !isSafeScanPath(path)) throw new Error('Chemin invalide : indiquez un chemin absolu Windows sans caractères génériques.');
      try {
        statSync(path);
      } catch {
        throw new Error('Ce chemin n’existe pas.');
      }
      env['AURA_PATH'] = path;
      script = 'Start-MpScan -ScanType CustomScan -ScanPath $env:AURA_PATH';
    } else {
      script = type === 'quick' ? 'Start-MpScan -ScanType QuickScan' : 'Start-MpScan -ScanType FullScan';
    }

    scan = { running: true, type, target: path ?? null, startedAt: Date.now(), finishedAt: null, exitOk: null, message: null };
    logger.audit('security', `Analyse ${type} lancée${path ? ' sur ' + path : ''}`);
    emit('sec:scan:event', scan);

    let stderr = '';
    const proc = spawnPowerShell(script, env);
    scanProc = proc;
    proc.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('error', (e) => {
      scan = { ...scan, running: false, finishedAt: Date.now(), exitOk: false, message: e.message };
      emit('sec:scan:event', scan);
    });
    proc.on('close', (code) => {
      scanProc = null;
      scan = { ...scan, running: false, finishedAt: Date.now(), exitOk: code === 0, message: code === 0 ? 'Analyse terminée.' : (stderr.trim().slice(0, 400) || `Code de sortie ${code}`) };
      pushEvent({ at: Date.now(), source: 'AURADONTCAP', level: code === 0 ? 'info' : 'warning', message: `Analyse ${type} : ${scan.message}` });
      logger.audit('security', `Analyse ${type} terminée (code ${code})`);
      emit('sec:scan:event', scan);
    });
    return scan;
  });

  // ───────────── Pare-feu ─────────────
  reg.handle('sec:firewall:rules', z.object({ query: z.string().max(100) }), async ({ query }): Promise<FirewallRule[]> => {
    const rows = await runPowerShellJson<{ name: string; display: string; enabled: boolean; dir: string; action: string }>(SCRIPTS.fwRules, { AURA_Q: query });
    return rows.map((r) => ({ name: r.name, displayName: r.display, enabled: r.enabled, direction: r.dir, action: r.action }));
  });

  reg.handle('sec:firewall:toggleRule', z.object({ name: z.string().max(512), displayName: z.string().max(512), enable: z.boolean() }), async ({ name, displayName, enable }) => {
    if (!isSafeToken(name)) throw new Error('Nom de règle invalide.');
    const ok = await confirm({
      title: enable ? 'Activer une règle de pare-feu' : 'Désactiver une règle de pare-feu',
      message: `${enable ? 'Activer' : 'Désactiver'} la règle « ${displayName} » ?`,
      detail: 'Cette opération nécessite les droits administrateur et modifie la protection réseau de Windows.',
      danger: !enable,
    });
    if (!ok) return false;
    await runPowerShell(SCRIPTS.fwToggle, { AURA_RULE: name, AURA_STATE: enable ? 'True' : 'False' });
    logger.audit('security', `Règle de pare-feu ${enable ? 'activée' : 'désactivée'} : ${displayName}`);
    return true;
  });

  // ───────────── Diagnostic & événements ─────────────
  reg.handle('sec:diagnostic', null, async () => {
    const settle = async <T>(p: Promise<T>): Promise<{ v: T | null; e?: string }> => {
      try {
        return { v: await p };
      } catch (e) {
        return { v: null, e: e instanceof Error ? e.message : String(e) };
      }
    };
    const [d, f, o, c, s] = await Promise.all([
      settle(defender()),
      settle(firewallProfiles()),
      settle(others()),
      settle(cfaMode()),
      settle(runPowerShell(SCRIPTS.startupCount).then((t) => Number.parseInt(t.trim(), 10))),
    ]);
    return buildDiagnostic({
      defender: d.v,
      defenderError: d.e,
      firewallProfiles: f.v,
      firewallError: f.e,
      controlledFolderAccess: c.v,
      others: o.v ?? [],
      startupCount: s.v !== null && Number.isFinite(s.v) ? s.v : null,
    });
  });

  reg.handle('sec:events', null, async (): Promise<SecurityEvent[]> => {
    let fromDefender: SecurityEvent[] = [];
    try {
      const rows = await runPowerShellJson<{ id: number; at: string | null; msg: string | null }>(SCRIPTS.events);
      fromDefender = rows.map((r) => mapDefenderEvent(r.id, r.at, r.msg)).filter((e): e is SecurityEvent => e !== null);
    } catch (e) {
      pushEvent({ at: Date.now(), source: 'AURADONTCAP', level: 'warning', message: `Journal Defender illisible : ${e instanceof Error ? e.message : String(e)}` });
    }
    return [...fromDefender, ...events].sort((a, b) => b.at - a.at).slice(0, 200);
  });

  // ───────────── Réputation VirusTotal (empreinte uniquement) ─────────────
  reg.handle('sec:vt:setKey', z.object({ secret: z.string().min(8).max(200) }), ({ secret }) => {
    deps.vault.set('virustotal', secret.trim());
    logger.audit('security', 'Clé VirusTotal enregistrée');
    return true;
  });

  reg.handle('sec:pickPath', z.object({ kind: z.enum(['file', 'folder']) }), ({ kind }) => deps.pickPath(kind));

  reg.handle('sec:vt:lookup', z.object({ path: z.string().max(1024) }), async ({ path }) => {
    const key = deps.vault.get('virustotal');
    if (!key) throw new Error('Aucune clé VirusTotal enregistrée.');
    if (!isSafeScanPath(path)) throw new Error('Chemin invalide.');
    const hash = await new Promise<string>((resolve, reject) => {
      const h = createHash('sha256');
      createReadStream(path).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
    const ok = await confirm({
      title: 'Vérification VirusTotal',
      message: 'Envoyer l’empreinte SHA-256 de ce fichier à VirusTotal ?',
      detail: `Seule l’empreinte est transmise, jamais le contenu du fichier.\n\n${path}\nSHA-256 : ${hash}`,
    });
    if (!ok) return { cancelled: true as const, sha256: hash };
    logger.audit('security', `Recherche VirusTotal pour l’empreinte ${hash.slice(0, 12)}…`);
    const res = await fetch(`https://www.virustotal.com/api/v3/files/${hash}`, { headers: { 'x-apikey': key }, signal: AbortSignal.timeout(20000) });
    if (res.status === 404) return { cancelled: false as const, sha256: hash, known: false as const };
    if (!res.ok) throw new Error(`VirusTotal : HTTP ${res.status}`);
    const j = (await res.json()) as { data?: { attributes?: { last_analysis_stats?: Record<string, number>; meaningful_name?: string } } };
    return { cancelled: false as const, sha256: hash, known: true as const, stats: j.data?.attributes?.last_analysis_stats ?? {}, name: j.data?.attributes?.meaningful_name ?? null };
  });
}
