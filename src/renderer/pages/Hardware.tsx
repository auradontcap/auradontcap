import { useState } from 'react';
import type { HwInventoryView, PowerPlan } from '../../shared/types';
import { call } from '../api';
import { useCall, useSamples } from '../hooks';
import { Badge, Card, ErrorNote, PageHead, Sensor, gb } from '../components/ui';
import { LiveChart } from '../components/LiveChart';

const kv = (k: string, v: React.ReactNode) => <tr><td className="label">{k}</td><td>{v}</td></tr>;
const mhz = (v: number | null) => (v ? `${(v / 1000).toFixed(2)} GHz` : '—');
const CLASS_FR: Record<string, string> = {
  USB: 'USB', Keyboard: 'Claviers', Mouse: 'Souris', HIDClass: 'Périphériques d’entrée', Monitor: 'Écrans', MEDIA: 'Audio', Bluetooth: 'Bluetooth', Camera: 'Caméras', Image: 'Images / scanners',
  Printer: 'Imprimantes', PrintQueue: 'Files d’impression', Net: 'Réseau', DiskDrive: 'Disques', Display: 'Cartes graphiques', Ports: 'Ports', WPD: 'Appareils portables', XboxComposite: 'Manettes',
  Biometric: 'Biométrie', Modem: 'Modems', Battery: 'Batteries', Processor: 'Processeur', System: 'Système', SCSIAdapter: 'Contrôleurs de stockage', HDC: 'Contrôleurs de disque',
};

export function Hardware() {
  const { samples, last } = useSamples('hardware');
  const inv = useCall<HwInventoryView>('hw:inventory');
  const plans = useCall<PowerPlan[]>('win:power:list');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
      inv.reload();
      plans.reload();
    }
  };
  const d = inv.data;
  const groups = new Map<string, HwInventoryView['devices']>();
  for (const x of d?.devices ?? []) groups.set(x.cls, [...(groups.get(x.cls) ?? []), x]);

  return (
    <>
      <PageHead title="Matériel" sub="Tous les composants déclarés par Windows, avec leurs mesures en direct. Rien n’est supposé : ce qui n’est pas exposé est indiqué comme tel." />
      <ErrorNote error={inv.error ?? err} />
      {inv.loading && <span className="label">Lecture des composants…</span>}
      <div className="grid g2">
        {d?.cpu.map((c, i) => (
          <Card key={i} title="Processeur" right={<span className="label">{last ? `${last.cpu.load}%` : ''}</span>}>
            <table><tbody>
              {kv('Modèle', c.name)}{kv('Cœurs / threads', `${c.cores ?? '?'} / ${c.threads ?? '?'}`)}{kv('Fréquence max', mhz(c.maxMHz))}
              {kv('Fréquence actuelle', last?.cpu.speedGHz != null ? `${last.cpu.speedGHz.toFixed(2)} GHz` : 'indisponible')}
              {kv('Température', last ? <><Sensor r={last.cpu.tempC} fmt={(v) => `${v} °C`} />{last.cpu.tempSource && <span className="label"> — {last.cpu.tempSource}</span>}</> : '—')}
              {kv('Socket', c.socket || '—')}{kv('Cache L2 / L3', `${c.l2KB ? Math.round(c.l2KB / 1024 * 10) / 10 : '?'} Mo / ${c.l3KB ? Math.round(c.l3KB / 1024) : '?'} Mo`)}
            </tbody></table>
            <LiveChart samples={samples} unit="%" max={100} height={64} series={[{ label: 'Charge', get: (s) => s.cpu.load }]} />
          </Card>
        ))}
        {d && (
          <Card title="Carte mère, BIOS et mémoire">
            <table><tbody>
              {d.board.map((b, i) => kv(i ? '' : 'Carte mère', `${b.vendor} ${b.model}`))}
              {d.bios.map((b, i) => kv(i ? '' : 'BIOS', `${b.vendor} ${b.version}${b.date ? ` (${new Date(b.date).toLocaleDateString('fr-FR')})` : ''}`))}
              {d.ram.map((r) => kv(r.slot || 'Barrette', `${r.bytes ? gb(r.bytes) : '?'} Go · ${r.mhz ? `${r.mhz} MHz` : '?'} · ${r.vendor} ${r.part}`))}
              {last && kv('Utilisée', `${gb(last.mem.usedB)} / ${gb(last.mem.totalB)} Go`)}
            </tbody></table>
            <LiveChart samples={samples} unit="%" max={100} height={64} series={[{ label: 'RAM', get: (s) => (s.mem.usedB / s.mem.totalB) * 100 }]} />
          </Card>
        )}
        {d?.gpu.map((g, i) => (
          <Card key={i} title="Carte graphique">
            <table><tbody>
              {kv('Modèle', g.name)}{kv('Pilote', `${g.driver}${g.driverDate ? ` (${new Date(g.driverDate).toLocaleDateString('fr-FR')})` : ''}`)}
              {kv('VRAM', g.vramBytes ? `${gb(g.vramBytes)} Go` : 'non exposée')}{kv('Affichage', g.res !== 'x' && g.res !== '0x0' ? `${g.res} @ ${g.hz ?? '?'} Hz` : '—')}
              {i === 0 && last?.gpu.ok && <>{kv('Charge', last.gpu.value.load !== null ? `${last.gpu.value.load}%` : 'indisponible')}{kv('Température', last.gpu.value.tempC !== null ? `${last.gpu.value.tempC} °C` : 'indisponible')}</>}
            </tbody></table>
            {i === 0 && <LiveChart samples={samples} unit="%" max={100} height={64} series={[{ label: 'Charge', get: (s) => (s.gpu.ok ? s.gpu.value.load : null) }]} />}
          </Card>
        ))}
        {d && (
          <Card title="Disques">
            <table><tbody>
              {d.disks.map((x, i) => {
                const t = last?.hw.ok ? last.hw.value.storage.find((s) => x.name.includes(s.name) || s.name.includes(x.name)) : undefined;
                return kv(x.name, <>{x.media} · {x.bus} · {x.bytes ? gb(x.bytes) : '?'} Go · <Badge kind={x.health === 'Healthy' ? 'ok' : 'partial'}>{x.health || 'inconnu'}</Badge>{t && ` · ${t.tempC} °C`}</>);
              })}
            </tbody></table>
          </Card>
        )}
        {d && (d.net.length > 0 || d.monitors.length > 0 || d.battery.length > 0) && (
          <Card title="Réseau, écrans, batterie">
            <table><tbody>
              {d.net.map((n) => kv(n.name, `${n.desc} · ${n.status}${n.bps ? ` · ${Math.round(n.bps / 1e6)} Mb/s` : ''}`))}
              {d.monitors.map((m, i) => kv(i ? '' : 'Écrans', `${m.name || 'Écran'}${m.year ? ` (${m.year})` : ''}`))}
              {d.battery.map((b) => kv('Batterie', `${b.name} · ${b.pct ?? '?'}%`))}
            </tbody></table>
          </Card>
        )}
        <Card title="Mode d’alimentation (performances)">
          <div className="stack">
            {plans.data?.map((p) => (
              <label key={p.guid} className="chk">
                <input type="radio" name="plan" checked={p.active} disabled={busy !== ''} onChange={() => act('plan', () => call('win:power:set', { guid: p.guid }))} /> {p.name}
              </label>
            ))}
            {plans.error && <span className="label">{plans.error}</span>}
            <p className="label" style={{ margin: 0 }}>Le changement est confirmé avant d’être appliqué. Les ventilateurs et les tensions ne sont pas pilotables sans pilote constructeur : AURADONTCAP ne prétend pas le faire.</p>
            <button className="btn ghost" onClick={() => void call('hw:devmgr').catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))}>Ouvrir le Gestionnaire de périphériques</button>
          </div>
        </Card>
      </div>
      {groups.size > 0 && (
        <Card title="Tous les périphériques détectés">
          <div className="stack">
            {[...groups].map(([cls, list]) => (
              <details key={cls}>
                <summary>{CLASS_FR[cls] ?? cls} <span className="label">({list.length})</span></summary>
                <table><tbody>
                  {list.map((x) => (
                    <tr key={x.id}>
                      <td>{x.name}</td>
                      <td><Badge kind={x.status === 'OK' ? 'ok' : 'partial'}>{x.status || '—'}</Badge></td>
                      <td style={{ textAlign: 'right' }}>
                        {x.canToggle && (
                          <button className="btn ghost" disabled={busy !== ''} onClick={() => act(x.id, () => call('hw:device:set', { id: x.id, enable: x.status !== 'OK' }))}>
                            {x.status === 'OK' ? 'Désactiver' : 'Activer'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody></table>
              </details>
            ))}
          </div>
          <p className="label">Activer / désactiver n’est proposé que pour les classes sans risque (Bluetooth, caméras, audio, réseau, imprimantes…), après confirmation, et exige les droits administrateur.</p>
        </Card>
      )}
    </>
  );
}
