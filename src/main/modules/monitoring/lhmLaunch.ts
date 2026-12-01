import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { runPowerShell } from '../security/powershell';









export const LHM_SETTINGS: Record<string, string> = {
  startMinMenuItem: 'true',
  minTrayMenuItem: 'true',
  runWebServerMenuItem: 'true',
};


export function patchLhmConfig(xml: string | null, wanted: Record<string, string> = LHM_SETTINGS): string {
  let out = xml && /<appSettings[\s>]/.test(xml) ? xml : '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <appSettings>\n  </appSettings>\n</configuration>\n';
  for (const [k, v] of Object.entries(wanted)) {
    const re = new RegExp(`(<add\\s+key="${k}"\\s+value=")[^"]*(")`, 'i');
    if (re.test(out)) out = out.replace(re, `$1${v}$2`);
    else out = out.replace(/<\/appSettings>/, `  <add key="${k}" value="${v}" />\n  </appSettings>`);
  }
  return out;
}

export const isLhmExe = (p: string): boolean => /^libre ?hardware ?monitor.*\.exe$/i.test(basename(p.replace(/\\/g, '/')));

export function applyLhmConfig(exe: string): void {
  const cfg = join(dirname(exe), 'LibreHardwareMonitor.config');
  const current = existsSync(cfg) ? readFileSync(cfg, 'utf8') : null;
  writeFileSync(cfg, patchLhmConfig(current), 'utf8');
}

/** Lance l'exécutable choisi, réduit, avec la demande d'élévation Windows (UAC). Le chemin passe par une variable d'environnement. */
export function launchLhm(exe: string, run: typeof runPowerShell = runPowerShell): Promise<string> {
  return run("Start-Process -FilePath $env:AURA_LHM_EXE -Verb RunAs -WindowStyle Minimized -WorkingDirectory (Split-Path $env:AURA_LHM_EXE)", { AURA_LHM_EXE: exe }, 120_000);
}
