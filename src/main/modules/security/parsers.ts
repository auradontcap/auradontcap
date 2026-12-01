import type { OtherAntivirus, QuarantineItem, SecurityCheck, SecurityEvent } from '../../../shared/types';







export function decodeProductState(name: string, state: number | null | undefined): OtherAntivirus {
  if (state === null || state === undefined || !Number.isFinite(state)) {
    return { name, realTimeOn: null, signaturesUpToDate: null };
  }
  const mid = (state >> 8) & 0xff;
  const low = state & 0xff;
  return { name, realTimeOn: (mid & 0x10) !== 0, signaturesUpToDate: low === 0 };
}


export function isSafeScanPath(p: string): boolean {
  if (p.length < 3 || p.length > 1024) return false;
  if (/[\u0000-\u001f*?<>|"]/.test(p)) return false;
  if (p.split(/[\\/]/).includes('..')) return false;
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p);
}


export function isSafeToken(s: string): boolean {
  return s.length > 0 && s.length <= 512 && !s.startsWith('-') && !/[\u0000-\u001f]/.test(s);
}






export function parseQuarantineList(text: string): QuarantineItem[] {
  const items: QuarantineItem[] = [];
  let cur: Record<string, string> = {};
  const flush = () => {
    const name = cur['threat name'] ?? cur['threatname'] ?? cur['name'] ?? cur['threat'];
    if (name) {
      const path = cur['path'] ?? cur['resource'] ?? cur['file'] ?? cur['filepath'] ?? null;
      items.push({
        id: cur['id'] ?? cur['threatid'] ?? `${name}|${path ?? ''}`,
        name,
        originalPath: path ? path.replace(/^file:_?/i, '') : null,
        detectedAt: cur['time'] ?? cur['detection time'] ?? cur['date'] ?? null,
        engine: 'Microsoft Defender',
      });
    }
    cur = {};
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z][A-Za-z _]*?)\s*[:=]\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase().trim();
    if ((key === 'threat name' || key === 'threatname') && (cur['threat name'] || cur['threatname'])) flush();
    cur[key] = m[2]!.trim();
  }
  flush();
  return items;
}

const EVENT_MAP: Record<number, { level: SecurityEvent['level']; text: string }> = {
  1116: { level: 'critical', text: 'Menace détectée' },
  1117: { level: 'info', text: 'Action appliquée à une menace' },
  1118: { level: 'warning', text: 'Échec de l’action sur une menace' },
  1119: { level: 'critical', text: 'Échec critique de l’action sur une menace' },
  5001: { level: 'critical', text: 'Protection en temps réel désactivée' },
  5004: { level: 'info', text: 'Configuration de la protection en temps réel modifiée' },
  5007: { level: 'warning', text: 'Configuration de Defender modifiée' },
  5010: { level: 'warning', text: 'Analyse des logiciels malveillants désactivée' },
  5012: { level: 'warning', text: 'Analyse des virus désactivée' },
};

export function mapDefenderEvent(id: number, timeIso: string | null, message: string | null): SecurityEvent | null {
  const m = EVENT_MAP[id];
  if (!m) return null;
  const detail = (message ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return { at: timeIso ? Date.parse(timeIso) || 0 : 0, source: `Defender #${id}`, level: m.level, message: detail ? `${m.text} — ${detail}` : m.text };
}

export interface DiagnosticInput {
  defender: {
    antivirusEnabled: boolean | null;
    realTimeProtection: boolean | null;
    tamperProtection: boolean | null;
    signatureAgeDays: number | null;
  } | null;
  defenderError?: string;
  firewallProfiles: { name: string; enabled: boolean }[] | null;
  firewallError?: string;
  controlledFolderAccess: number | null; // 0 désactivé, 1 activé, 2 audit
  others: OtherAntivirus[];
  startupCount: number | null;
}

/**
 * Diagnostic factuel : chaque vérification reflète une valeur lue, avec un état ok/avertissement/critique/inconnu.
 * Il n'y a volontairement AUCUN score global inventé.
 */
export function buildDiagnostic(i: DiagnosticInput): SecurityCheck[] {
  const checks: SecurityCheck[] = [];
  const d = i.defender;

  if (!d) {
    checks.push({ id: 'defender', title: 'Microsoft Defender', state: 'unknown', detail: i.defenderError ?? 'État illisible.' });
  } else {
    const otherAvActive = i.others.some((o) => !/defender/i.test(o.name) && o.realTimeOn);
    checks.push({
      id: 'defender-av',
      title: 'Antivirus Defender',
      state: d.antivirusEnabled === true ? 'ok' : d.antivirusEnabled === false ? (otherAvActive ? 'warning' : 'critical') : 'unknown',
      detail:
        d.antivirusEnabled === false && otherAvActive
          ? 'Defender est inactif, mais un autre antivirus actif est détecté (comportement normal).'
          : d.antivirusEnabled === null
            ? 'Valeur non disponible.'
            : d.antivirusEnabled
              ? 'Activé.'
              : 'Désactivé et aucun autre antivirus actif détecté.',
    });
    checks.push({
      id: 'realtime',
      title: 'Protection en temps réel',
      state: d.realTimeProtection === true ? 'ok' : d.realTimeProtection === false ? (otherAvActive ? 'warning' : 'critical') : 'unknown',
      detail: d.realTimeProtection === null ? 'Valeur non disponible.' : d.realTimeProtection ? 'Active.' : 'Inactive.',
    });
    checks.push({
      id: 'tamper',
      title: 'Protection contre les falsifications',
      state: d.tamperProtection === true ? 'ok' : d.tamperProtection === false ? 'warning' : 'unknown',
      detail: d.tamperProtection === null ? 'Valeur non disponible.' : d.tamperProtection ? 'Active.' : 'Inactive.',
    });
    const age = d.signatureAgeDays;
    checks.push({
      id: 'signatures',
      title: 'Signatures antivirus',
      state: age === null ? 'unknown' : age <= 3 ? 'ok' : age <= 7 ? 'warning' : 'critical',
      detail: age === null ? 'Âge non disponible.' : `Mises à jour il y a ${age} jour(s).`,
    });
  }

  if (!i.firewallProfiles) {
    checks.push({ id: 'firewall', title: 'Pare-feu Windows', state: 'unknown', detail: i.firewallError ?? 'État illisible.' });
  } else {
    const off = i.firewallProfiles.filter((p) => !p.enabled).map((p) => p.name);
    checks.push({
      id: 'firewall',
      title: 'Pare-feu Windows',
      state: off.length === 0 ? 'ok' : 'warning',
      detail: off.length === 0 ? 'Tous les profils sont activés.' : `Profil(s) désactivé(s) : ${off.join(', ')}.`,
    });
  }

  const cfa = i.controlledFolderAccess;
  checks.push({
    id: 'ransomware',
    title: 'Accès contrôlé aux dossiers (anti-ransomware)',
    state: cfa === null ? 'unknown' : cfa === 1 ? 'ok' : 'warning',
    detail: cfa === null ? 'Valeur non disponible.' : cfa === 1 ? 'Activé.' : cfa === 2 ? 'Mode audit uniquement (ne bloque pas).' : 'Désactivé. Option de Sécurité Windows à activer pour protéger vos dossiers.',
  });

  checks.push({
    id: 'startup',
    title: 'Programmes au démarrage',
    state: i.startupCount === null ? 'unknown' : 'ok',
    detail: i.startupCount === null ? 'Non lisible.' : `${i.startupCount} entrée(s) de démarrage (à examiner dans Système › Applications).`,
  });

  checks.push({
    id: 'backups',
    title: 'Sauvegardes',
    state: 'unknown',
    detail: 'Vérification non encore implémentée : la configuration des sauvegardes arrive avec la page Sauvegardes.',
  });

  return checks;
}
