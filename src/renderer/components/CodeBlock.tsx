import { useMemo, useState } from 'react';
import { call } from '../api';
import { LANG_LABEL, familyOf, isPowerShell, tokenize } from '../codeview';
import { assessScript } from '../../shared/scriptGuard';


export function Code({ code, lang }: { code: string; lang: string }) {
  const toks = useMemo(() => tokenize(code, lang), [code, lang]);
  return (
    <pre className="tm-pre"><code>{toks.map((t, i) => (t.k === 'txt' ? t.s : <span key={i} className={`tk-${t.k}`}>{t.s}</span>))}</code></pre>
  );
}

export function Terminal({ title, children, actions, tone }: { title: string; children: React.ReactNode; actions?: React.ReactNode; tone?: 'ok' | 'bad' }) {
  return (
    <div className={`tm ${tone ?? ''}`}>
      <div className="tm-bar">
        <span className="dots"><i /><i /><i /></span>
        <span className="tm-title">{title}</span>
        <span className="tm-actions">{actions}</span>
      </div>
      {children}
    </div>
  );
}

export function CopyButton({ text, label = 'Copier' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="tm-btn" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => undefined);
    }}>{done ? 'Copié ✓' : label}</button>
  );
}

/** Bloc de code d'une réponse : barre type terminal, langage, copie ; les blocs PowerShell peuvent être exécutés (confirmation Windows + garde-fou). */
export function CodeBlock({ code, lang, closed }: { code: string; lang: string; closed: boolean }) {
  const fam = familyOf(lang);
  const ps = isPowerShell(lang);
  const assess = ps ? assessScript(code) : null;
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await call<{ refused: boolean; output?: string; exitCode?: number | null; timedOut?: boolean }>('assist:exec:run', { script: code, reason: 'Bloc de code de la réponse de l’IA' });
      setOut(r.refused ? { ok: false, text: 'Refusée dans la confirmation : rien n’a été exécuté.' } : { ok: r.exitCode === 0, text: `${r.output?.trim() || '(aucune sortie)'}\n\n— code de sortie ${r.exitCode ?? '?'}${r.timedOut ? ' · délai de 60 s dépassé' : ''}` });
    } catch (e) {
      setOut({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tmwrap">
      <Terminal
        title={(fam ? LANG_LABEL[fam] : lang) || 'Code'}
        actions={<>
          {ps && closed && <button type="button" className="tm-btn run" disabled={busy || !!assess?.blocked} title={assess?.blocked ?? 'Exécuter dans PowerShell (confirmation Windows avant exécution)'} onClick={() => void run()}>{busy ? '…' : '▶ Exécuter'}</button>}
          <CopyButton text={code} />
        </>}
      >
        <Code code={code} lang={lang} />
        {!closed && <span className="tm-live">écriture en cours…</span>}
      </Terminal>
      {out && <Terminal title="Résultat" tone={out.ok ? 'ok' : 'bad'}><pre className="tm-pre tm-out">{out.text}</pre></Terminal>}
    </div>
  );
}
