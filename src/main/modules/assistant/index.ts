import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { Registry } from '../../core/registry';
import { assessScript, checkUrl, MAX_SCRIPT } from '../../../shared/scriptGuard';

export interface ExecResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  ms: number;
}

export interface AssistantDeps {
  openExternal: (url: string) => Promise<void>;
  
  exec?: (script: string) => Promise<ExecResult>;
}

const MAX_OUT = 20_000;
const TIMEOUT = 60_000;


export function execPowerShell(script: string): Promise<ExecResult> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('L’exécution de commandes nécessite Windows (PowerShell).'));
    const full = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='Continue';" + script;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')], { cwd: homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    const add = (d: Buffer) => {
      if (out.length < MAX_OUT) out += d.toString('utf8');
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TIMEOUT);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output: out.slice(0, MAX_OUT) + (out.length > MAX_OUT ? '\n… (sortie tronquée)' : ''), timedOut, ms: Date.now() - t0 });
    });
  });
}







export function registerAssistantModule(reg: Registry, deps: AssistantDeps): void {
  const { logger, confirm } = reg.services;
  const run = deps.exec ?? execPowerShell;

  reg.handle('assist:exec:run', z.object({ script: z.string().min(1).max(MAX_SCRIPT), reason: z.string().max(300).default('') }), async ({ script, reason }) => {
    const a = assessScript(script);
    if (a.blocked) {
      logger.audit('assistant', `Commande refusée (${a.blocked}) : ${script.slice(0, 200)}`);
      throw new Error(`Commande refusée : ${a.blocked}`);
    }
    const label = a.risk === 'read' ? 'Lecture seule (ne modifie rien)' : a.risk === 'modify' ? 'MODIFIE ton PC' : 'SENSIBLE : ' + a.notes.join(' ; ');
    const ok = await confirm({
      title: 'Exécuter une commande PowerShell proposée par l’IA',
      message: reason ? `Pourquoi : ${reason}` : 'L’assistant veut exécuter cette commande sur ton PC.',
      detail: `${label}\n\n${script.length > 1500 ? `${script.slice(0, 1500)}\n… (${script.length} caractères)` : script}\n\nExécutée avec tes droits habituels (sans élévation), 60 s maximum.`,
      danger: a.risk !== 'read',
    });
    if (!ok) {
      logger.audit('assistant', `Commande refusée par l’utilisateur : ${script.slice(0, 200)}`);
      return { refused: true as const };
    }
    const r = await run(script);
    logger.audit('assistant', `Commande exécutée (${a.risk}, code ${r.exitCode ?? '?'}${r.timedOut ? ', délai dépassé' : ''}) : ${script.slice(0, 300)}`);
    return { refused: false as const, ...r };
  });

  reg.handle('assist:open:url', z.object({ url: z.string().max(2000), reason: z.string().max(300).default('') }), async ({ url, reason }) => {
    const c = checkUrl(url);
    if (!c.ok) throw new Error(c.reason);
    const ok = await confirm({
      title: c.kind === 'discord' ? 'Ouvrir un salon Discord' : 'Ouvrir un lien',
      message: reason || 'L’assistant veut ouvrir ce lien.',
      detail: c.url,
      danger: false,
    });
    if (!ok) return false;
    await deps.openExternal(c.url);
    logger.audit('assistant', `Lien ouvert : ${c.url}`);
    return true;
  });
}
