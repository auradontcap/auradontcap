import { useEffect, useMemo, useState } from 'react';
import type { ProcessInfo } from '../../shared/types';
import { call } from '../api';
import { ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

type SortKey = 'cpu' | 'memMB' | 'name' | 'pid';

export function Processes() {
  const procs = useCall<ProcessInfo[]>('mon:processes');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<SortKey>('cpu');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(procs.reload, 5000);
    return () => clearInterval(t);
  }, [procs.reload]);

  const rows = useMemo(() => {
    const f = (procs.data ?? []).filter((p) => `${p.name} ${p.path} ${p.pid}`.toLowerCase().includes(q.toLowerCase()));
    return f.sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'pid' ? a.pid - b.pid : b[sort] - a[sort])).slice(0, 300);
  }, [procs.data, q, sort]);

  async function kill(p: ProcessInfo) {
    setErr(null);
    try {
      await call('mon:process:kill', { pid: p.pid, name: p.name });
      procs.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  const th = (k: SortKey, label: string) => <th className="sort" onClick={() => setSort(k)}>{label}{sort === k ? ' ▾' : ''}</th>;
  return (
    <>
      <PageHead title="Processus" sub="Liste actualisée toutes les 5 s. L’arrêt demande toujours une confirmation. L’usage GPU par processus n’est pas encore disponible." />
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Rechercher (nom, chemin, PID)…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 320 }} />
        <span className="label">{rows.length} affiché(s)</span>
      </div>
      <ErrorNote error={err ?? procs.error} />
      <table>
        <thead><tr>{th('name', 'Nom')}{th('pid', 'PID')}{th('cpu', 'CPU %')}{th('memMB', 'RAM (Mo)')}<th>Chemin</th><th /></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.pid}>
              <td>{p.name}</td><td className="mono">{p.pid}</td><td>{p.cpu}</td><td>{p.memMB}</td>
              <td className="trunc mono" title={p.path}>{p.path || '—'}</td>
              <td><button className="btn ghost" onClick={() => void kill(p)}>Arrêter</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
