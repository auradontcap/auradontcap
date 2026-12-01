import { useEffect, useState } from 'react';
import type { SttEngine, VoiceStatus } from '../../shared/types';
import { call } from '../api';
import { Icon } from '../components/Icon';
import { useVoice } from '../voice';

export function Voice() {
  const v = useVoice();
  const s = v.status;
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [wake, setWake] = useState('');
  useEffect(() => setWake(s?.settings.wakeWord ?? ''), [s?.settings.wakeWord]);
  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === 'audioinput'))).catch(() => undefined);
  }, [v.mode]);

  const setup = async (patch: Record<string, unknown>) => {
    try {
      await call<VoiceStatus>('voice:setup', patch);
      setMsg(null);
      await v.refresh();
    } catch (e) {
      setMsg({ ok: false, t: (e as Error).message });
    }
  };
  const pick = async (key: 'whisperPath' | 'modelPath') => {
    const p = await call<string | null>('sec:pickPath', { kind: 'file' });
    if (p) await setup({ [key]: p });
  };
  const test = async () => {
    setBusy(true);
    setMsg({ ok: true, t: 'Parle maintenant (15 s max)…' });
    try {
      const r = await v.test();
      setMsg({ ok: true, t: r.text ? `Reconnu en ${(r.ms / 1000).toFixed(1)} s : « ${r.text} »` : 'Parole détectée mais rien de compréhensible n’a été reconnu.' });
    } catch (e) {
      setMsg({ ok: false, t: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!s) return <div className="page"><h1>Assistant vocal</h1><p className="label">Chargement…</p></div>;
  const eng = s.settings.engine;
  return (
    <div className="page">
      <h1>Assistant vocal</h1>
      <p className="label">
        La reconnaissance est <b>100 % locale</b> : le son du micro n’est jamais envoyé sur Internet. Seul le texte reconnu est envoyé au modèle d’IA que tu as choisi, comme un message tapé. La voix ne déclenche aucune action système : elle écrit seulement un message.
      </p>

      <section className="card">
        <h2>État</h2>
        <p>{s.ready ? <span className="ok">● Prêt ({eng === 'whisper' ? 'Whisper.cpp' : 'Windows'})</span> : <span className="err">● Non configuré — {s.problem}</span>}</p>
        <div className="row">
          <button className="btn" disabled={!s.ready || busy} onClick={() => void test()}><Icon name="mic" size={15} /> Tester la reconnaissance</button>
          <button className={`btn ghost ${v.mode === 'wake' ? 'rec' : ''}`} disabled={!s.ready} onClick={v.toggleWake} aria-pressed={v.mode === 'wake'}>
            {v.mode === 'wake' ? 'Arrêter l’écoute continue' : `Écoute continue (mot d’activation « ${s.settings.wakeWord} »)`}
          </button>
        </div>
        <div className="meter" role="meter" aria-label="Niveau du micro" aria-valuenow={Math.round(v.level * 100)} style={{ height: 8, marginTop: 10, background: 'rgba(255,255,255,.08)', borderRadius: 4 }}>
          <div style={{ width: `${v.level * 100}%`, height: '100%', background: 'var(--red)', borderRadius: 4, transition: 'width .08s' }} />
        </div>
        {msg && <p className={msg.ok ? 'label' : 'err'} role="status" style={{ whiteSpace: 'pre-wrap' }}>{msg.ok ? '' : '⚠ '}{msg.t}</p>}
        {v.error && <p className="err" role="alert">⚠ {v.error}</p>}
        {s.settings.engine === 'whisper' && v.mode === 'wake' && <p className="label">En écoute continue, seules les phrases commençant par le mot d’activation sont envoyées à l’IA ; les autres sont transcrites localement puis jetées.</p>}
      </section>

      <section className="card">
        <h2>Moteur de reconnaissance</h2>
        <div className="row">
          <label className="chk"><input type="radio" name="eng" checked={eng === 'cloud'} onChange={() => void setup({ engine: 'cloud' as SttEngine })} />Groq Whisper (recommandé : rapide, rien à installer, aucune charge sur ton PC)</label>
          <label className="chk"><input type="radio" name="eng" checked={eng === 'whisper'} onChange={() => void setup({ engine: 'whisper' as SttEngine })} />Whisper.cpp (local, utilise ton PC)</label>
          <label className="chk"><input type="radio" name="eng" checked={eng === 'windows'} onChange={() => void setup({ engine: 'windows' as SttEngine })} />Windows (intégré, moins précis)</label>
        </div>
        {eng === 'cloud' ? (
          <>
            <p className={s.cloud.hasKey ? 'ok' : 'err'}>{s.cloud.hasKey ? '✓ Clé Groq trouvée (celle de « Configurer mon IA »).' : '⚠ Pas de clé Groq : configure d’abord Groq dans « Configurer mon IA » (accueil ou page Modèles).'}</p>
            <label className="chk"><input type="checkbox" checked={s.settings.cloudConsent} onChange={(e) => void setup({ cloudConsent: e.target.checked })} />J’autorise l’envoi de l’audio de mes phrases à Groq pour la transcription</label>
            <p className="label">Ce qui part : uniquement l’enregistrement de chaque phrase détectée (jamais en continu), envoyé en HTTPS à api.groq.com puis jeté par AURADONTCAP ; chaque envoi est inscrit dans Confidentialité. En écoute continue, chaque phrase entendue est envoyée pour vérifier le mot d’activation : n’utilise ce mode qu’en connaissance de cause, ou préfère le moteur local.</p>
          </>
        ) : eng === 'whisper' ? (
          <>
            <div className="row" style={{ marginTop: 10 }}>
              <span className="lbl" style={{ minWidth: 150 }}>Programme</span>
              <code>{s.settings.whisperPath ?? 'non choisi'}</code>
              <button className="btn ghost" onClick={() => void pick('whisperPath')}>Choisir whisper-cli.exe…</button>
              {s.whisper.exeOk && <span className="ok">✓</span>}
            </div>
            <div className="row">
              <span className="lbl" style={{ minWidth: 150 }}>Modèle</span>
              <code>{s.settings.modelPath ?? 'non choisi'}</code>
              <button className="btn ghost" onClick={() => void pick('modelPath')}>Choisir un modèle .bin…</button>
              {s.whisper.modelOk && <span className="ok">✓</span>}
            </div>
            {s.whisper.problem && <p className="err">⚠ {s.whisper.problem}</p>}
            <p className="label">
              Installation (une seule fois) : télécharge la version Windows de <b>whisper.cpp</b> (GitHub, ggml-org/whisper.cpp, « Releases ») et un modèle <b>ggml-small.bin</b> (ou <b>base</b> si le PC est modeste) depuis Hugging Face (ggerganov/whisper.cpp). AURADONTCAP ne télécharge rien tout seul : tu choisis les fichiers ci-dessus.
            </p>
          </>
        ) : (
          <>
            <p className="label">Utilise la reconnaissance vocale de Windows (System.Speech) via un script PowerShell fixe.</p>
            {s.windows.available ? <p className="ok">✓ Langues installées : {s.windows.cultures.join(', ') || 'aucune'}</p> : <p className="err">⚠ {s.windows.problem}</p>}
            <p className="label">Si le français manque : Paramètres Windows → Heure et langue → Langue → Français → Options → Reconnaissance vocale.</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Réglages</h2>
        <div className="row">
          <label className="lbl">Langue
            <select value={s.settings.language} onChange={(e) => void setup({ language: e.target.value })}>
              {['fr', 'en', 'es', 'de', 'it', 'pt'].map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
          <label className="lbl">Microphone
            <select value={v.deviceId} onChange={(e) => v.setDeviceId(e.target.value)}>
              <option value="">Par défaut</option>
              {devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Micro ${i + 1}`}</option>)}
            </select>
          </label>
          <label className="lbl">Mot d’activation
            <input value={wake} onChange={(e) => setWake(e.target.value)} onBlur={() => wake.trim().length >= 2 && wake !== s.settings.wakeWord && void setup({ wakeWord: wake.trim() })} maxLength={30} />
          </label>
        </div>
        <label className="chk"><input type="checkbox" checked={s.settings.speakReplies} onChange={(e) => void setup({ speakReplies: e.target.checked })} />Lire à voix haute les réponses quand je parle à l’assistant</label>
        <label className="chk"><input type="checkbox" checked={s.settings.autoSend} onChange={(e) => void setup({ autoSend: e.target.checked })} />Envoyer automatiquement la phrase reconnue (sinon elle est déposée dans la zone de saisie pour relecture)</label>
        <p className="label">Le micro n’est ouvert que pendant l’écoute (clic sur 🎤 ou écoute continue). L’assistant se coupe lui-même pendant qu’il parle.</p>
      </section>
    </div>
  );
}
