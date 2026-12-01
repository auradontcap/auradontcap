import { z } from 'zod';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Notification, safeStorage, screen, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { Logger } from './core/logger';
import { HIDDEN_ARG, readAutostart, writeAutostart } from './autostart';
import { Registry } from './core/registry';
import { JsonStore } from './core/store';
import { Vault } from './core/vault';
import { registerAiModule } from './modules/ai';
import { registerAutomationModule } from './modules/automation';
import { registerAssistantModule } from './modules/assistant';
import { registerAgentModule, type AgentApi } from './modules/agent';
import si from 'systeminformation';
import { registerClippingModule } from './modules/clipping';
import { registerLauncherModule } from './modules/launcher';
import { registerMemoryModule } from './modules/memory';
import { registerMonitoringModule } from './modules/monitoring';
import { registerKnowledgeModule } from './modules/knowledge';
import { registerOrganisationModule } from './modules/organisation';
import { registerProjectsModule } from './modules/projects';
import { registerVoiceModule } from './modules/voice';
import { registerWinMgrModule } from './modules/winmgr';
import { registerMaintenanceModule } from './modules/maintenance';
import { registerSecurityModule } from './modules/security';
import { MODULES } from './modules/status';

let win: BrowserWindow | null = null;



app.setName('AURADONTCAP');


app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-zero-copy');
if (process.platform === 'win32') app.setAppUserModelId('app.auradontcap');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();



app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

function createRegistry(): Registry {
  const dataDir = join(app.getPath('userData'), 'data');
  const logger = new Logger(join(app.getPath('userData'), 'logs'));

  const reg = new Registry({
    logger,
    paths: { data: dataDir },
    emit: (channel, payload) => {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    },
    confirm: async ({ title, message, detail, danger }) => {
      const opts = {
        type: (danger ? 'warning' : 'question') as 'warning' | 'question',
        title,
        message,
        detail,
        buttons: ['Annuler', 'Confirmer'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      return r.response === 1;
    },
  });

  const vault = new Vault(join(dataDir, 'vault.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
  });

  const monitoring = registerMonitoringModule(reg, { openDeviceManager: () => { execFile('mmc.exe', ['devmgmt.msc'], () => undefined); } });
  monitor = monitoring;
  lhmStart = monitoring.startLhmIfWanted;
  registerProjectsModule(reg, {
    home: app.getPath('home'),
    places: () =>
      (['home', 'desktop', 'documents', 'downloads', 'pictures', 'videos', 'music'] as const).map((k) => ({
        name: { home: 'Dossier personnel', desktop: 'Bureau', documents: 'Documents', downloads: 'Téléchargements', pictures: 'Images', videos: 'Vidéos', music: 'Musique' }[k],
        path: app.getPath(k),
      })),
    openPath: (p) => shell.openPath(p),
    reveal: (p) => shell.showItemInFolder(p),
    trash: (p) => shell.trashItem(p),
  });
  registerKnowledgeModule(reg, { home: app.getPath('home'), trash: (p) => shell.trashItem(p) });
  const launcher = registerLauncherModule(reg, { openExternal: (url) => shell.openExternal(url) });
  
  
  const playtime = launcher.startPlaytime(async () => (await si.processes()).list.map((p) => p.path || ''), 60_000, Date.now, (ids) => {
    
    const g = ids.length > 0;
    if (g !== gaming) {
      gaming = g;
      repace?.();
    }
  });
  app.on('will-quit', () => playtime.stop());
  const memory = registerMemoryModule(reg);
  const org = registerOrganisationModule(reg, {
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    },
  });
  const notify = (title: string, body: string) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  };
  registerMaintenanceModule(reg);
  registerWinMgrModule(reg, { openUri: (u) => shell.openExternal(u) });
  registerVoiceModule(reg, { tempDir: join(app.getPath('userData'), 'tmp'), cloud: { keyFor: () => ai.keyForHost('api.groq.com'), noteSent: (c, n) => ai.noteSent('api.groq.com', c, n) } });
  registerClippingModule(reg, {
    defaultOutputDir: join(app.getPath('videos'), 'AURADONTCAP'),
    tempDir: join(app.getPath('userData'), 'tmp'),
    notify,
    shortcut: { register: (acc, cb) => globalShortcut.register(acc, cb), unregister: (acc) => globalShortcut.unregister(acc) },
  });
  let agentRef: AgentApi | null = null;
  registerAutomationModule(reg, {
    notify,
    addTask: (title, priority) => void org.addTask(title, priority, 'Créée par une automatisation'),
    launchGame: launcher.launch,
    addSampleListener: monitoring.addSampleListener,
    subscribe: monitoring.subscribe,
    unsubscribe: monitoring.unsubscribe,
    findProcesses: monitoring.findProcesses,
    killPid: monitoring.killPid,
    openUrl: (u) => shell.openExternal(u),
    runScript: (t) => (agentRef ? agentRef.runScript(t, { unattended: true }) : Promise.resolve({ ok: false, summary: 'Agent indisponible.' })),
    runAgent: (o) => (agentRef ? agentRef.run({ ...o, unattended: true }) : Promise.resolve({ ok: false, summary: 'Agent indisponible.' })),
  });
  registerAssistantModule(reg, { openExternal: (u) => shell.openExternal(u) });
  const ai = registerAiModule(reg, { vault, openExternal: (u) => shell.openExternal(u), getSystemContext: monitoring.getSystemContext, getMemoryContext: memory.getMemoryContext });
  let overlay: BrowserWindow | null = null;
  agentRef = registerAgentModule(reg, {
    ai,
    openExternal: (u) => shell.openExternal(u),
    notify,
    shortcut: { register: (acc, cb) => globalShortcut.register(acc, cb), unregister: (acc) => globalShortcut.unregister(acc) },
    onActive: (active, info) => {
      if (active) {
        
        win?.minimize();
        const wa = screen.getPrimaryDisplay().workArea;
        overlay = new BrowserWindow({ width: 520, height: 44, x: wa.x + Math.round((wa.width - 520) / 2), y: wa.y + 8, frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, hasShadow: false, show: false, webPreferences: { sandbox: true, contextIsolation: true } });
        overlay.setAlwaysOnTop(true, 'screen-saver');
        overlay.setIgnoreMouseEvents(true);
        overlay.setContentProtection(true);
        const goal = (info?.goal ?? '').slice(0, 70).replace(/[<>&"]/g, ' ');
        void overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0;font:600 13px Segoe UI,sans-serif;color:#fff"><div style="margin:2px;padding:11px 16px;border-radius:12px;background:#c0262d;box-shadow:0 4px 18px #0008">AURADONTCAP contrôle ton PC — ${goal} · Ctrl+Alt+Q pour arrêter</div></body>`)}`).then(() => overlay?.showInactive());
      } else {
        overlay?.destroy();
        overlay = null;
        win?.restore();
      }
    },
  });
  registerSecurityModule(reg, {
    vault,
    pickPath: async (kind) => {
      const opts = { properties: [kind === 'folder' ? 'openDirectory' : 'openFile'] as ('openDirectory' | 'openFile')[] };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
  });

  const asEnv = () => ({ platform: process.platform, packaged: app.isPackaged, env: process.env, execPath: process.execPath });
  reg.handle('app:autostart:get', null, () => readAutostart(app, asEnv()));
  reg.handle('app:autostart:set', z.object({ enabled: z.boolean() }), ({ enabled }) => {
    const r = writeAutostart(app, enabled, asEnv());
    reg.services.logger.audit('app', `Lancement au démarrage de Windows : ${r.enabled ? 'activé' : 'désactivé'}`);
    return r;
  });
  reg.handle('app:modules', null, () => MODULES);
  reg.handle('app:gpu', null, async () => {
    const f = app.getGPUFeatureStatus() as unknown as Record<string, string>;
    let name = '';
    try {
      const info = (await app.getGPUInfo('basic')) as { gpuDevice?: { active?: boolean; deviceString?: string; vendorId?: number }[] };
      const dev = info.gpuDevice?.find((d) => d.active) ?? info.gpuDevice?.[0];
      name = dev?.deviceString ?? '';
    } catch {
      /* info indisponible */
    }
    const on = (v?: string) => !!v && /^(enabled|enabled_on|enabled_force)/.test(v);
    return { webgl: f.webgl ?? '?', rasterization: f.rasterization ?? '?', compositing: f.gpu_compositing ?? '?', name, accelerated: on(f.webgl) && on(f.gpu_compositing) };
  });
  reg.handle('app:logs', null, () => logger.recent(300));

  logger.info('app', `AURADONTCAP démarré — ${reg.channels().length} canaux enregistrés`);
  return reg;
}

let monitor: { setPace: (ms: number) => void } | null = null;
let gaming = false;
let repace: (() => void) | null = null;
let lhmStart: (() => Promise<void>) | null = null;
const PACE = { focused: 1000, blurred: 6000, hidden: 0 };

function createWindow(reg: Registry): void {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#07080c',
    title: 'AURADONTCAP',
    icon: join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07080c', symbolColor: '#aab3c8', height: 40 },
    webPreferences: {
      preload: join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  // Aucune navigation hors de l'application, aucune fenêtre secondaire.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const index = join(__dirname, '..', '..', 'dist-renderer', 'index.html');
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    reg.services.logger.error('window', `Échec du chargement de l'interface (${code} ${desc}) : ${index}`);
    dialog.showErrorBox('AURADONTCAP', `Impossible de charger l'interface.\n\n${desc}\n\nLancez « npm run build » puis relancez.`);
  });
  let reloads = 0;
  win.webContents.on('render-process-gone', (_e, d) => {
    reg.services.logger.error('window', `Processus d'affichage arrêté : ${d.reason}`);
    
    if (d.reason !== 'clean-exit' && d.reason !== 'killed' && reloads++ < 3 && win && !win.isDestroyed()) setTimeout(() => win && !win.isDestroyed() && void win.loadFile(index), 500);
  });
  
  const startHidden = process.argv.includes(HIDDEN_ARG);
  win.once('ready-to-show', () => {
    if (!win) return;
    if (startHidden) { win.showInactive(); win.minimize(); } else win.show();
  });
  void win.loadFile(index);
  
  const w = win;
  const pace = () => monitor?.setPace(w.isMinimized() || !w.isVisible() || (gaming && !w.isFocused()) ? PACE.hidden : w.isFocused() ? PACE.focused : PACE.blurred);
  repace = pace;
  for (const ev of ['focus', 'blur', 'minimize', 'restore', 'show', 'hide'] as const) w.on(ev as 'focus', pace);
  win.on('closed', () => {
    win = null;
  });
}

app.whenReady().then(() => {
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ],
      },
    });
  });
  
  
  const audioOnly = (perm: string, details: { mediaTypes?: string[]; securityOrigin?: string }): boolean =>
    perm === 'media' && (details.mediaTypes ?? []).length > 0 && (details.mediaTypes ?? []).every((m) => m === 'audio');
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb, details) => cb(audioOnly(perm, details as { mediaTypes?: string[] })));
  session.defaultSession.setPermissionCheckHandler((_wc, perm, _origin, details) => perm === 'media' && (details as { mediaType?: string }).mediaType === 'audio');

  const reg = createRegistry();
  ipcMain.handle('aura:invoke', (_e, channel: unknown, payload: unknown) => reg.invoke(String(channel), payload));
  createWindow(reg);
  
  setTimeout(() => void lhmStart?.(), 4000);

  
  process.on('uncaughtException', (e) => reg.services.logger.error('process', `Exception non gérée : ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => reg.services.logger.error('process', `Promesse rejetée non gérée : ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
  app.on('before-quit', () => {
    JsonStore.flushAll();
    globalShortcut.unregisterAll();
    reg.dispose();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(reg);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
