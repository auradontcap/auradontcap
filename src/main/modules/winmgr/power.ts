import { execFile } from 'node:child_process';

export interface PowerPlan { guid: string; name: string; active: boolean }

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (s: string): boolean => GUID.test(s);


export function parsePowerPlans(out: string): PowerPlan[] {
  const plans: PowerPlan[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\((.+?)\)\s*(\*)?\s*$/i.exec(line.trim());
    if (m) plans.push({ guid: m[1]!.toLowerCase(), name: m[2]!, active: !!m[3] });
  }
  return plans;
}

export type PowercfgRunner = (args: string[]) => Promise<string>;
export const runPowercfg: PowercfgRunner = (args) =>
  new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Cette fonction nécessite Windows.'));
    execFile('powercfg.exe', args, { windowsHide: true, timeout: 15_000 }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).toString().trim().slice(0, 300))) : resolve(stdout.toString()),
    );
  });
