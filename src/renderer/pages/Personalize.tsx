import { useState } from 'react';
import { PageHead } from '../components/ui';
import { call } from '../api';
import { useCall } from '../hooks';
import { ACCENTS, DEFAULT_THEME, applyTheme, loadTheme, saveTheme, type ThemePrefs } from '../theme';

const SCALES = [0.85, 0.9, 1, 1.1, 1.2, 1.3];

export function Personalize() {
  const [t, setT] = useState<ThemePrefs>(loadTheme);
  const set = (p: Partial<ThemePrefs>) => {
    const n = { ...t, ...p };
    setT(n);
    saveTheme(n);
    applyTheme(n);
  };
  return (
    <>
      <PageHead title="Personnalisation" sub="Réglages d’affichage enregistrés sur ce PC uniquement. La couleur d’accent s’applique à toute l’interface, hologramme compris." />
      <section className="card">
        <h3>Ton prénom (affiché sur le tableau de bord, jamais envoyé)</h3>
        <input defaultValue={(() => { try { return localStorage.getItem('userName') ?? ''; } catch { return ''; } })()} maxLength={40} placeholder="Prénom" aria-label="Prénom"
          onChange={(e) => { try { localStorage.setItem('userName', e.target.value.slice(0, 40)); } catch {  } }} />
        <Autostart />
        <h3>Hologramme (consommation de processeur)</h3>
        <select defaultValue={(() => { try { return localStorage.getItem('holoQuality') ?? 'eco'; } catch { return 'eco'; } })()} aria-label="Qualité de l’hologramme"
          onChange={(e) => { try { localStorage.setItem('holoQuality', e.target.value); } catch {  } }}>
          <option value="eco">Économe (recommandé) : ~20 images/s</option>
          <option value="full">Complet : plus fluide, plus gourmand</option>
          <option value="off">Image fixe : aucune animation, quasi 0 % de processeur</option>
        </select>
        <GpuStatus />
        <p className="label" style={{ margin: '4px 0 0' }}>Dans tous les cas, l’animation s’arrête dès que la fenêtre n’a plus le focus (pendant un jeu, par exemple).</p>
        <h3>Couleur d’accent</h3>
        <div className="row" role="radiogroup" aria-label="Couleur d’accent">
          {ACCENTS.map((a) => (
            <button key={a.hex} role="radio" aria-checked={t.accent === a.hex} title={a.name} aria-label={a.name} onClick={() => set({ accent: a.hex })}
              style={{ width: 34, height: 34, borderRadius: 99, background: a.hex, border: t.accent === a.hex ? '3px solid #fff' : '2px solid rgba(255,255,255,.25)', cursor: 'pointer' }} />
          ))}
          <label className="lbl">Autre
            <input type="color" value={t.accent} onChange={(e) => set({ accent: e.target.value })} aria-label="Couleur personnalisée" />
          </label>
        </div>
        <h3>Taille de l’interface : {Math.round(t.scale * 100)} %</h3>
        <div className="row" role="radiogroup" aria-label="Taille de l’interface">
          {SCALES.map((v) => (
            <button key={v} role="radio" aria-checked={t.scale === v} className={`btn ${t.scale === v ? '' : 'ghost'}`} onClick={() => set({ scale: v })}>{Math.round(v * 100)} %</button>
          ))}
        </div>
        <label className="chk" style={{ marginTop: 10 }}><input type="checkbox" checked={t.reduceMotion} onChange={(e) => set({ reduceMotion: e.target.checked })} />Réduire les animations de l’interface</label>
        <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" onClick={() => set(DEFAULT_THEME)}>Rétablir les réglages d’origine</button></div>
      </section>
    </>
  );
}

function GpuStatus() {
  const g = useCall<{ webgl: string; rasterization: string; compositing: string; name: string; accelerated: boolean }>('app:gpu');
  if (!g.data) return null;
  return (
    <p className="label" style={{ margin: '6px 0 0' }}>
      Accélération graphique : <b style={{ color: g.data.accelerated ? 'var(--ok)' : 'var(--warn)' }}>{g.data.accelerated ? 'active (carte graphique)' : 'non active : le rendu passe par le processeur'}</b>
      {g.data.name ? ` · ${g.data.name}` : ''} · WebGL : {g.data.webgl} · composition : {g.data.compositing}
    </p>
  );
}

function Autostart() {
  const a = useCall<{ supported: boolean; enabled: boolean; path: string; reason?: string }>('app:autostart:get');
  const [err, setErr] = useState('');
  const d = a.data;
  const toggle = async (enabled: boolean) => {
    setErr('');
    try { await call('app:autostart:set', { enabled }); a.reload(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <>
      <h3>Démarrage avec Windows</h3>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={!!d?.enabled} disabled={!d?.supported} onChange={(e) => void toggle(e.target.checked)} />
        Lancer AURADONTCAP à l’ouverture de ma session (réduit dans la barre des tâches)
      </label>
      <p className="label" style={{ margin: '4px 0 0' }}>{d && !d.supported ? d.reason : d?.enabled ? `Lancé depuis : ${d.path}. Si tu déplaces le fichier, réactive l’option.` : 'Désactivé. Les routines ne tournent que quand l’application est ouverte.'}</p>
      {err && <p className="label" style={{ color: 'var(--bad, #ff6b6b)' }}>{err}</p>}
    </>
  );
}
