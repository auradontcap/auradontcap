import type { ModelInfo, ProviderConfig } from '../../shared/types';
import { call } from '../api';
import { useChat } from '../chat';
import { useCall } from '../hooks';


export function ModelPicker() {
  const c = useChat();
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const sig = providers.data?.map((p) => `${p.id}${p.enabled}${p.activeKeyId}`).join() ?? '';
  const models = useCall<ModelInfo[]>('ai:models:list', { refresh: false }, [sig]);

  const active = (providers.data ?? []).filter((p) => p.enabled);
  const list = models.data ?? [];
  const known = list.some((m) => `${m.providerId}::${m.id}` === c.target);

  return (
    <label className="lbl">Modèle
      <span className="mp-row">
      <select value={c.target} onChange={(e) => c.setTarget(e.target.value)} aria-label="Modèle IA" style={{ maxWidth: 260 }}>
        <option value="">Automatique (selon la tâche)</option>
        {c.target && !known && <option value={c.target}>{c.target.split('::')[1]} (non listé)</option>}
        {active.map((p) => {
          const ms = list.filter((m) => m.providerId === p.id);
          if (!ms.length) return null;
          return (
            <optgroup key={p.id} label={p.label}>
              {ms.map((m) => <option key={m.id} value={`${p.id}::${m.id}`}>{m.id}</option>)}
            </optgroup>
          );
        })}
      </select>
      <button type="button" className="btn ghost" title="Actualiser la liste des modèles auprès des fournisseurs" aria-label="Actualiser les modèles"
        onClick={() => void call('ai:models:list', { refresh: true }).then(() => models.reload()).catch(() => undefined)}>↻</button>
      </span>
    </label>
  );
}
