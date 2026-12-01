import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectSample } from '../src/main/modules/monitoring/collector';
import { LhmClient, isLoopbackUrl, parseLhm, parseValue, type LhmNode } from '../src/main/modules/monitoring/lhm';

const s = (Text: string, Value: string, SensorId: string): LhmNode => ({ Text, Value, SensorId, Min: '-', Max: '-', Children: [] }) as LhmNode;
const cat = (Text: string, Children: LhmNode[]): LhmNode => ({ Text, Children });
const hw = (Text: string, ImageURL: string, Children: LhmNode[]): LhmNode => ({ Text, ImageURL, Children });


const TREE: LhmNode = {
  Text: 'Sensor',
  Children: [
    {
      Text: 'PC-MORPHEE',
      Children: [
        hw('Intel Core i7-9700K', 'images_icon/cpu.png', [
          cat('Temperatures', [s('Core #1', '52,0 °C', '/intelcpu/0/temperature/0'), s('Core #2', '61,0 °C', '/intelcpu/0/temperature/1'), s('CPU Package', '58,0 °C', '/intelcpu/0/temperature/8')]),
          cat('Powers', [s('CPU Package', '47,3 W', '/intelcpu/0/power/0'), s('CPU Cores', '41,0 W', '/intelcpu/0/power/1')]),
        ]),
        hw('NVIDIA GeForce RTX 4060 Ti', 'images_icon/nvidia.png', [
          cat('Temperatures', [s('GPU Core', '49,0 °C', '/gpu-nvidia/0/temperature/0')]),
          cat('Powers', [s('GPU Package', '31,2 W', '/gpu-nvidia/0/power/0')]),
          cat('Fans', [s('GPU Fan 1', '0 RPM', '/gpu-nvidia/0/fan/1')]),
        ]),
        hw('WDC WD10EZEX-22MFCA0', 'images_icon/hdd.png', [cat('Temperatures', [s('Temperature', '33,0 °C', '/hdd/0/temperature/0')])]),
        hw('WD Blue SN580', 'images_icon/hdd.png', [cat('Temperatures', [s('Temperature', '35,0 °C', '/nvme/0/temperature/0'), s('Temperature 2', '41,0 °C', '/nvme/0/temperature/1')])]),
        hw('ASUS ROG STRIX Z390-F GAMING', 'images_icon/mainboard.png', [
          hw('Nuvoton NCT6797D', 'images_icon/chip.png', [
            cat('Temperatures', [s('System', '36,0 °C', '/lpc/nct6797d/0/temperature/2')]),
            cat('Fans', [s('Fan #1', '1 234 RPM', '/lpc/nct6797d/0/fan/0'), s('Fan #2', '870 RPM', '/lpc/nct6797d/0/fan/1')]),
          ]),
        ]),
      ],
    },
  ],
};


describe('parseValue', () => {
  it.each([
    ['45,0 °C', 45],
    ['45.5 °C', 45.5],
    ['1 234 RPM', 1234],
    ['1 234 RPM', 1234],
    ['47,3 W', 47.3],
    ['-3,5 °C', -3.5],
    ['0 RPM', 0],
  ])('%s → %s', (input, expected) => expect(parseValue(input)).toBe(expected));
  it.each([[undefined], [''], ['-'], ['n/a']])('%s → null', (input) => expect(parseValue(input as string | undefined)).toBeNull());
});

describe('parseLhm', () => {
  const r = parseLhm(TREE);
  it('lit la température du CPU (Package de préférence)', () => expect(r.cpuTempC).toBe(58));
  it('lit la consommation du CPU (Package)', () => expect(r.cpuPowerW).toBe(47.3));
  it('lit le GPU', () => {
    expect(r.gpuName).toBe('NVIDIA GeForce RTX 4060 Ti');
    expect(r.gpuTempC).toBe(49);
    expect(r.gpuPowerW).toBe(31.2);
  });
  it('lit la température de chaque disque, une seule fois par disque', () => {
    expect(r.hw.storage).toEqual([
      { name: 'WDC WD10EZEX-22MFCA0', tempC: 33 },
      { name: 'WD Blue SN580', tempC: 35 },
    ]);
  });
  it('lit les ventilateurs, y compris ceux à 0 tr/min', () => {
    expect(r.hw.fans.map((f) => f.rpm)).toEqual(expect.arrayContaining([0, 1234, 870]));
  });
  it('lit les températures de la carte mère', () => expect(r.hw.board).toEqual([{ name: 'System', tempC: 36 }]));
  it('retombe sur le cœur le plus chaud sans « Package »', () => {
    const t: LhmNode = { Text: 'Sensor', Children: [{ Text: 'PC', Children: [hw('CPU', 'images_icon/cpu.png', [cat('Temperatures', [s('Core #1', '40,0 °C', '/amdcpu/0/temperature/0'), s('Core #2', '55,0 °C', '/amdcpu/0/temperature/1')])])] }] };
    expect(parseLhm(t).cpuTempC).toBe(55);
  });
  it('reconnaît le matériel par son icône quand SensorId est absent (anciennes versions)', () => {
    const noId = (Text: string, Value: string): LhmNode => ({ Text, Value, Children: [] });
    const t: LhmNode = { Text: 'Sensor', Children: [{ Text: 'PC', Children: [hw('CPU', 'images_icon/cpu.png', [cat('Temperatures', [noId('CPU Package', '47 °C')])])] }] };
    expect(parseLhm(t).cpuTempC).toBe(47);
  });
  it('renvoie des valeurs nulles sur un arbre vide, sans planter', () => {
    const e = parseLhm({ Text: 'Sensor', Children: [] });
    expect(e.cpuTempC).toBeNull();
    expect(e.hw).toEqual({ storage: [], fans: [], board: [] });
  });
});

describe('isLoopbackUrl', () => {
  it.each([
    ['http://127.0.0.1:8085/data.json', true],
    ['http://localhost:8085/data.json', true],
    ['http://192.168.1.10:8085/data.json', false],
    ['https://127.0.0.1/data.json', false],
    ['http://evil.example.com/data.json', false],
    ['file:///etc/passwd', false],
    ['n’importe quoi', false],
  ])('%s → %s', (u, ok) => expect(isLoopbackUrl(u)).toBe(ok));
});

describe('LhmClient (serveur simulé)', () => {
  let server: Server;
  let url: string;
  let hits = 0;
  let mode: 'ok' | 'error' | 'garbage' = 'ok';
  beforeAll(async () => {
    server = createServer((_req, res) => {
      hits++;
      if (mode === 'error') return void res.writeHead(500).end();
      res.end(mode === 'garbage' ? '<html>pas du json' : JSON.stringify(TREE));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/data.json`;
  });
  afterAll(() => void server.close());

  it('lit et analyse les capteurs', async () => {
    mode = 'ok';
    const r = await new LhmClient(() => url).read();
    expect(r.ok && r.value.cpuTempC).toBe(58);
  });
  it('explique comment l’activer quand il est injoignable, sans jamais inventer de valeur', async () => {
    const r = await new LhmClient(() => 'http://127.0.0.1:1/data.json').read();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Remote Web Server/);
  });
  it('gère une erreur HTTP et une réponse non JSON', async () => {
    mode = 'error';
    expect((await new LhmClient(() => url).read()).ok).toBe(false);
    mode = 'garbage';
    expect((await new LhmClient(() => url).read()).ok).toBe(false);
  });
  it('ne réessaie pas à chaque mesure après un échec (disjoncteur), puis réessaie', async () => {
    mode = 'error';
    hits = 0;
    const c = new LhmClient(() => url, 80);
    await c.read();
    await c.read();
    await c.read();
    expect(hits).toBe(1);
    mode = 'ok';
    await new Promise((r) => setTimeout(r, 100));
    expect((await c.read()).ok).toBe(true);
  });
  it('alimente la mesure système : températures CPU/disques réelles quand disponibles', async () => {
    mode = 'ok';
    const smp = await collectSample(() => new LhmClient(() => url).read());
    expect(smp.cpu.tempC).toEqual({ ok: true, value: 58 });
    expect(smp.cpu.powerW).toEqual({ ok: true, value: 47.3 });
    expect(smp.hw.ok && smp.hw.value.storage.length).toBe(2);
    // le GPU vient de LibreHardwareMonitor quand Windows ne le détecte pas (cas de ce bac à sable)
    if (smp.gpu.ok) expect(smp.gpu.value.tempC).toBe(49);
  }, 30000);
  it('sans LibreHardwareMonitor, la mesure reste honnête (indisponible + raison)', async () => {
    const smp = await collectSample(() => new LhmClient(() => 'http://127.0.0.1:1/data.json').read());
    expect(smp.hw.ok).toBe(false);
    if (!smp.cpu.tempC.ok) expect(smp.cpu.tempC.reason).toMatch(/LibreHardwareMonitor/);
  }, 30000);
});

import { LHM_SETTINGS, isLhmExe, launchLhm, patchLhmConfig } from '../src/main/modules/monitoring/lhmLaunch';

describe('lancement de LibreHardwareMonitor', () => {
  it('crée la configuration quand elle n’existe pas', () => {
    const x = patchLhmConfig(null);
    for (const [k, v] of Object.entries(LHM_SETTINGS)) expect(x).toContain(`<add key="${k}" value="${v}" />`);
  });
  it('met à jour les réglages existants et conserve les autres', () => {
    const src = '<configuration><appSettings>\n  <add key="startMinMenuItem" value="false" />\n  <add key="theme" value="dark" />\n</appSettings></configuration>';
    const x = patchLhmConfig(src);
    expect(x).toContain('<add key="startMinMenuItem" value="true" />');
    expect(x).toContain('<add key="theme" value="dark" />');
    expect(x).toContain('key="runWebServerMenuItem" value="true"');
    expect(x.match(/startMinMenuItem/g)).toHaveLength(1);
    expect(patchLhmConfig(x)).toBe(x); // idempotent
  });
  it('n’accepte que LibreHardwareMonitor.exe', () => {
    expect(isLhmExe('C:\\Outils\\LibreHardwareMonitor\\LibreHardwareMonitor.exe')).toBe(true);
    expect(isLhmExe('C:\\Windows\\System32\\cmd.exe')).toBe(false);
  });
  it('demande l’élévation (UAC) et passe le chemin par variable d’environnement, jamais dans le script', async () => {
    let script = '';
    let env: Record<string, string> = {};
    await launchLhm('C:\\x y\\LibreHardwareMonitor.exe', async (s, e) => ((script = s), (env = e ?? {}), ''));
    expect(script).toContain('-Verb RunAs');
    expect(script).toContain('Minimized');
    expect(script).not.toContain('x y');
    expect(env.AURA_LHM_EXE).toBe('C:\\x y\\LibreHardwareMonitor.exe');
  });
});
