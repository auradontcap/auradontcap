import { describe, expect, it, vi } from 'vitest';
import { launchPath, readAutostart, writeAutostart, HIDDEN_ARG } from '../src/main/autostart';

const mk = () => {
  let on = false;
  return { getLoginItemSettings: vi.fn(() => ({ openAtLogin: on })), setLoginItemSettings: vi.fn((o: { openAtLogin: boolean }) => { on = o.openAtLogin; }) };
};
const base = { platform: 'win32', packaged: true, env: {} as NodeJS.ProcessEnv, execPath: 'C:\\tmp\\app.exe' };

describe('autostart', () => {
  it('portable : enregistre le fichier d’origine', () => {
    expect(launchPath({ PORTABLE_EXECUTABLE_FILE: 'D:\\AURADONTCAP.exe' }, 'C:\\tmp\\x.exe')).toBe('D:\\AURADONTCAP.exe');
  });
  it('active et désactive avec --hidden', () => {
    const api = mk();
    expect(writeAutostart(api, true, base).enabled).toBe(true);
    expect(api.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, path: 'C:\\tmp\\app.exe', args: [HIDDEN_ARG] });
    expect(writeAutostart(api, false, base).enabled).toBe(false);
  });
  it('refuse hors Windows ou hors version installée sans rien écrire', () => {
    const api = mk();
    expect(writeAutostart(api, true, { ...base, platform: 'linux' }).supported).toBe(false);
    expect(readAutostart(api, { ...base, packaged: false }).supported).toBe(false);
    expect(api.setLoginItemSettings).not.toHaveBeenCalled();
  });
});
