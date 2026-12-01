import { useEffect, useRef, useState } from 'react';
import type { ProviderConfig } from '../../shared/types';
import { useChat } from '../chat';
import { AiSetup, usable } from '../components/AiSetup';
import { AssistantChat, EmptyState } from '../components/AssistantChat';
import { TASKS } from '../components/Composer';
import { Hologram } from '../components/HologramView';
import { Icon } from '../components/Icon';
import { ModelPicker } from '../components/ModelPicker';
import { useCall } from '../hooks';
import { useVoice } from '../voice';

const LABEL = { idle: 'En attente', thinking: 'Réflexion…', speaking: 'Réponse en cours', listening: 'À l’écoute' } as const;
const go = (page: string) => window.dispatchEvent(new CustomEvent('aura:navigate', { detail: page }));

function Toggle({ on, set, icon, label, hint }: { on: boolean; set: (v: boolean) => void; icon: string; label: string; hint: string }) {
  return (
    <button type="button" className={`ai-tg ${on ? 'on' : ''}`} role="switch" aria-checked={on} onClick={() => set(!on)} title={hint}>
      <span className="ico"><Icon name={icon} size={14} /></span>
      <span className="tx"><b>{label}</b><small>{hint}</small></span>
      <span className="sw" aria-hidden />
    </button>
  );
}

export function Assistant() {
  const c = useChat();
  const v = useVoice();
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const none = providers.data !== null && providers.data !== undefined && !providers.data.some((p) => usable(p));
  const holo = c.holo === 'idle' && v.mode !== 'off' ? 'listening' : c.holo;
  const [text, setText] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (v.draft) {
      setText(v.draft);
      v.clearDraft();
    }
  }, [v.draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [text]);

  const submit = () => {
    if (!text.trim() || c.busy) return;
    const t = text;
    setText('');
    void c.send(t);
  };
  const provider = c.target ? providers.data?.find((p) => p.id === c.target.split('::')[0]) : undefined;
  const dest = c.target ? `${provider?.label ?? 'fournisseur choisi'}${provider?.local ? ' (local, rien ne quitte le PC)' : ''}` : 'choisi automatiquement selon la tâche';

  return (
    <div className="ai">
      <header className="ai-top">
        <div className="ai-id">
          <div className="ai-mini"><Hologram state={holo} /></div>
          <div>
            <h1>Assistant IA</h1>
            <span className={`ai-state ${holo}`}><i />{LABEL[holo]}</span>
          </div>
        </div>
        <div className="row">
          <button className="btn ghost" onClick={() => go('conversations')}><Icon name="clock" size={14} /> Historique</button>
          <button className="btn ghost" onClick={c.newChat} disabled={c.msgs.length === 0} title="L’échange actuel reste enregistré dans l’historique"><Icon name="plus" size={14} /> Nouvelle conversation</button>
        </div>
      </header>

      <div className="ai-body">
        <section className="ai-main">
          {c.msgs.length === 0
            ? (
              <div className="ai-scroll">
                {none
                  ? <div className="ai-setup card"><h3>Configurer mon IA</h3><AiSetup onDone={providers.reload} /></div>
                  : <EmptyState onPick={(t, sys) => { setText(t); if (sys) c.setWithSys(true); ta.current?.focus(); }} />}
              </div>
            )
            : <AssistantChat />}

          <div className="ai-compose">
            {c.notice && <p className="label" role="status">⏳ {c.notice}</p>}
            {c.error && <p className="err" role="alert" style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>⚠ {c.error}</p>}
            <form className="ai-box" onSubmit={(e) => { e.preventDefault(); submit(); }}>
              <textarea
                ref={ta}
                rows={1}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
                placeholder="Écris ta question…"
                aria-label="Ta question"
              />
              <div className="ai-box-bar">
                <span className="hint">Entrée pour envoyer · Maj+Entrée : nouvelle ligne</span>
                <button type="button" className={`ai-ib ${v.mode !== 'off' ? 'rec' : ''}`} onClick={v.toggleOnce} aria-pressed={v.mode === 'once'} title={v.status?.ready ? 'Parler (un clic pour commencer, un clic pour arrêter)' : 'Micro : reconnaissance vocale à configurer (page Voix)'}>
                  <Icon name="mic" size={16} />
                </button>
                {c.busy
                  ? <button type="button" className="btn danger" onClick={c.stop}>Stop</button>
                  : <button type="submit" className="btn" disabled={!text.trim()}><Icon name="send" size={15} /> Envoyer</button>}
              </div>
            </form>
          </div>
        </section>

        <aside className="ai-rail">
          <section className="card ai-card">
            <h3>Modèle</h3>
            <div className="ai-fields">
              <ModelPicker />
              <label className="lbl" title={c.target ? 'Inutile : un modèle est choisi à la main' : 'Sert à choisir automatiquement le modèle'}>Type de tâche
                <select disabled={!!c.target} value={c.task} onChange={(e) => c.setTask(e.target.value as typeof c.task)} aria-label="Type de tâche">
                  {TASKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
              <label className="chk" title="Si le modèle reste surchargé après plusieurs tentatives, essaie un autre modèle du même fournisseur (journalisé dans Confidentialité)."><input type="checkbox" checked={c.fallback} onChange={(e) => c.setFallback(e.target.checked)} />Repli auto si surchargé</label>
            </div>
          </section>

          <section className="card ai-card">
            <h3>Contexte joint au message</h3>
            <div className="ai-tgs">
              <Toggle on={c.withSys} set={c.setWithSys} icon="cpu" label="Mesures du PC" hint="Résumé CPU / RAM / GPU / disques" />
              <Toggle on={c.useMemory} set={c.setUseMemory} icon="memory" label="Ma mémoire" hint="Éléments actifs de la page Mémoire" />
              <Toggle on={c.actions} set={c.setActions} icon="bolt" label="Actions proposées" hint="L’IA propose, tu cliques sur Exécuter" />
            </div>
            <p className="ai-priv"><Icon name="shield" size={13} /><span>Prochain envoi : ta conversation{c.withSys ? ' + mesures du PC' : ''}{c.useMemory ? ' + ta mémoire' : ''} → <b>{dest}</b>. Tout est consigné dans Confidentialité.</span></p>
          </section>

          <section className="card ai-card">
            <h3>Voix</h3>
            <div className="ai-fields">
              <label className="chk"><input type="checkbox" checked={c.speakAloud} onChange={(e) => c.setSpeakAloud(e.target.checked)} />Lire les réponses à voix haute</label>
              <label className="lbl">Voix
                <select value={c.voiceURI} onChange={(e) => c.setVoiceURI(e.target.value)} disabled={!c.voices.length} aria-label="Voix">
                  {!c.voices.length && <option value="">aucune voix détectée</option>}
                  {c.voices.length > 0 && <option value="">Automatique (français)</option>}
                  {c.voices.map((x) => <option key={x.voiceURI} value={x.voiceURI}>{x.name}</option>)}
                </select>
              </label>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
