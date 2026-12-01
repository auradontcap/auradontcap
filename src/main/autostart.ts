
export const HIDDEN_ARG = '--hidden';

export interface AutostartInfo {
  supported: boolean;
  enabled: boolean;
  
  path: string;
  reason?: string;
}

export interface LoginApi {
  getLoginItemSettings: (o?: { path?: string; args?: string[] }) => { openAtLogin: boolean };
  setLoginItemSettings: (o: { openAtLogin: boolean; path?: string; args?: string[] }) => void;
}


export function launchPath(env: NodeJS.ProcessEnv, execPath: string): string {
  return env.PORTABLE_EXECUTABLE_FILE || execPath;
}

export function readAutostart(api: LoginApi, o: { platform: string; packaged: boolean; env: NodeJS.ProcessEnv; execPath: string }): AutostartInfo {
  const path = launchPath(o.env, o.execPath);
  if (o.platform !== 'win32') return { supported: false, enabled: false, path, reason: 'Disponible uniquement sous Windows.' };
  if (!o.packaged) return { supported: false, enabled: false, path, reason: 'Disponible uniquement dans l’application installée (pas en mode développement).' };
  return { supported: true, enabled: api.getLoginItemSettings({ path, args: [HIDDEN_ARG] }).openAtLogin, path };
}

export function writeAutostart(api: LoginApi, enabled: boolean, o: { platform: string; packaged: boolean; env: NodeJS.ProcessEnv; execPath: string }): AutostartInfo {
  const cur = readAutostart(api, o);
  if (!cur.supported) return cur;
  api.setLoginItemSettings({ openAtLogin: enabled, path: cur.path, args: [HIDDEN_ARG] });
  return readAutostart(api, o);
}
