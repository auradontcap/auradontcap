import { execFile, spawn, type ChildProcess } from 'node:child_process';








const PS = 'powershell.exe';
const BASE_ARGS = ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text'];
const PRELUDE =
  "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "function ISO($d){ if($d -and $d.Year -gt 1601){ ([datetime]$d).ToUniversalTime().ToString('o') } else { $null } };";

export const isWindows = process.platform === 'win32';

export class UnsupportedPlatformError extends Error {
  constructor() {
    super('Cette fonction nécessite Windows (PowerShell et Microsoft Defender).');
  }
}

export function runPowerShell(script: string, env: Record<string, string> = {}, timeoutMs = 60_000): Promise<string> {
  if (!isWindows) return Promise.reject(new UnsupportedPlatformError());
  return new Promise((resolve, reject) => {
    execFile(
      PS,
      [...BASE_ARGS, '-Command', PRELUDE + script],
      { env: { ...process.env, ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).toString().trim().slice(0, 600)));
        resolve(stdout.toString());
      },
    );
  });
}


export async function runPowerShellJson<T>(script: string, env: Record<string, string> = {}, timeoutMs = 60_000): Promise<T[]> {
  const out = (await runPowerShell(script, env, timeoutMs)).trim();
  if (!out) return [];
  const parsed: unknown = JSON.parse(out);
  return (Array.isArray(parsed) ? parsed : [parsed]) as T[];
}


export function spawnPowerShell(script: string, env: Record<string, string> = {}): ChildProcess {
  if (!isWindows) throw new UnsupportedPlatformError();
  return spawn(PS, [...BASE_ARGS, '-Command', PRELUDE + script], {
    env: { ...process.env, ...env },
    windowsHide: true,
  });
}


export function runMpCmd(args: string[], timeoutMs = 60_000): Promise<string> {
  if (!isWindows) return Promise.reject(new UnsupportedPlatformError());
  const exe = `${process.env['ProgramFiles'] ?? 'C:\\Program Files'}\\Windows Defender\\MpCmdRun.exe`;
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) return reject(new Error((stderr || err.message).toString().trim().slice(0, 600)));
      resolve(stdout.toString());
    });
  });
}
