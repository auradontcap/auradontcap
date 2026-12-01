




export type Risk = 'read' | 'modify' | 'high';
export interface ScriptAssessment {
  
  blocked: string | null;
  risk: Risk;
  notes: string[];
}

export const MAX_SCRIPT = 8000;

const BLOCK: [RegExp, string][] = [
  [/Set-MpPreference|Add-MpPreference|Remove-MpPreference|DisableRealtimeMonitoring|DisableBehaviorMonitoring|DisableIOAVProtection/i, 'Modifier Microsoft Defender est interdit (AURADONTCAP ne l’affaiblit jamais).'],
  [/\b(Stop-Service|Set-Service|sc(\.exe)?\s+(stop|config|delete))\b[^\n;|]*\b(WinDefend|Sense|WdNisSvc|mpssvc|SecurityHealthService)\b/i, 'Arrêter ou modifier Defender / le pare-feu est interdit.'],
  [/Set-NetFirewallProfile|Disable-NetFirewallRule|Remove-NetFirewallRule|netsh\s+(adv)?firewall/i, 'Modifier le pare-feu n’est possible que depuis la page Pare-feu, sur ta demande explicite.'],
  [/Format-Volume|Clear-Disk|Remove-Partition|Initialize-Disk|\bdiskpart\b|\bformat(\.com)?\s+[a-z]:|cipher(\.exe)?\s+\/w|vssadmin\s+delete|wbadmin\s+delete|\bbcdedit\b/i, 'Formater, partitionner ou détruire des sauvegardes/le démarrage est interdit.'],
  [/\b(Invoke-Expression|iex)\b/i, 'Exécuter du texte comme du code (Invoke-Expression) est interdit.'],
  [/-(EncodedCommand|enc|ec)\b/i, 'Les commandes encodées (masquées) sont interdites.'],
  [/Set-ExecutionPolicy|New-LocalUser|Set-LocalUser|Disable-LocalUser|Add-LocalGroupMember|\bnet\s+(user|localgroup)\b/i, 'Modifier les comptes ou la politique d’exécution est interdit.'],
  [/Remove-Item(?=[^\n;|]*(?:-Recurse|\s-r\b))[^\n;|]*(?:\s["']?[a-z]:\\?["']?(?:\s|$)|\\Windows\b|\\Program Files|\$env:(?:SystemRoot|windir|SystemDrive|USERPROFILE|HOMEPATH)["']?(?:\s|$)|\s~["']?(?:\s|$)|\\Users\\?["']?(?:\s|$))/i, 'Supprimer récursivement un disque, un dossier système ou ton profil est interdit.'],
  [/\brm\s+-[a-z]*r[a-z]*f?\s+\/|\brd\s+\/s\s+\/q\s+[a-z]:\\?(\s|$)|\bdel\s+\/[sfq]+\s+[a-z]:\\\*/i, 'Suppression massive interdite.'],
];

const MUTATE = /\b(Set|New|Remove|Start|Stop|Restart|Add|Clear|Copy|Move|Rename|Invoke|Enable|Disable|Install|Uninstall|Register|Unregister|Export|Import|Update|Send|Out-File|Save|Reset|Grant|Revoke)-[A-Za-z]|\b(sc|reg|net|taskkill|shutdown|del|erase|rmdir|mkdir|md|rd|copy|move|ren|schtasks|winget|msiexec|start)(\.exe)?\s|>>?\s*\S/i;
const HIGH: [RegExp, string][] = [
  [/Stop-Computer|Restart-Computer|\bshutdown(\.exe)?\b/i, 'Éteint ou redémarre le PC'],
  [/Remove-Item|\bdel\s|\berase\s|\brmdir\b|\brd\s/i, 'Supprime des fichiers ou dossiers'],
  [/Stop-Process|\btaskkill\b/i, 'Arrête des programmes (données non enregistrées perdues)'],
  [/Uninstall|winget\s+uninstall|msiexec[^\n]*\/x/i, 'Désinstalle un logiciel'],
  [/HKLM:|HKEY_LOCAL_MACHINE|\breg(\.exe)?\s+(add|delete)/i, 'Modifie le registre système'],
  [/\\CurrentVersion\\Run|Register-ScheduledTask|schtasks[^\n]*\/create/i, 'Crée un démarrage automatique ou une tâche planifiée'],
  [/Invoke-WebRequest|Invoke-RestMethod|\b(iwr|irm|curl|wget)\b|Start-BitsTransfer|DownloadFile|DownloadString|WebClient/i, 'Télécharge depuis Internet'],
];

export function assessScript(script: string): ScriptAssessment {
  const s = script ?? '';
  if (!s.trim()) return { blocked: 'Commande vide.', risk: 'read', notes: [] };
  if (s.length > MAX_SCRIPT) return { blocked: `Commande trop longue (max ${MAX_SCRIPT} caractères).`, risk: 'high', notes: [] };
  for (const [re, why] of BLOCK) if (re.test(s)) return { blocked: why, risk: 'high', notes: [] };
  const notes = HIGH.filter(([re]) => re.test(s)).map(([, n]) => n);
  const risk: Risk = notes.length ? 'high' : MUTATE.test(s) ? 'modify' : 'read';
  return { blocked: null, risk, notes };
}

const DISCORD = /^discord:\/\/-\/channels\/(\d{15,25}|@me)\/\d{15,25}$/;
const DISCORD_WEB = /^https:\/\/(?:ptb\.|canary\.)?discord\.com\/channels\/(\d{15,25}|@me)\/\d{15,25}$/;

/** Liens que l'IA ou une automatisation peut ouvrir : pages web http(s) et salons Discord uniquement. */
export function checkUrl(u: string): { ok: true; url: string; kind: 'web' | 'discord' } | { ok: false; reason: string } {
  const url = (u ?? '').trim();
  if (url.length > 2000) return { ok: false, reason: 'Lien trop long.' };
  if (DISCORD.test(url) || DISCORD_WEB.test(url)) return { ok: true, url, kind: 'discord' };
  try {
    const p = new URL(url);
    if ((p.protocol === 'https:' || p.protocol === 'http:') && p.hostname.includes('.') && !p.username && !p.password) return { ok: true, url: p.toString(), kind: 'web' };
  } catch {
    /* tombe dans le refus */
  }
  return { ok: false, reason: 'Seuls les liens http(s) et les salons Discord (discord://-/channels/ID_SERVEUR/ID_SALON) sont autorisés.' };
}
