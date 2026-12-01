import { execFile } from 'node:child_process';
import type { UiElement } from '../../../shared/deskScript';





export interface Shot {
  
  b64: string;
  
  width: number;
  height: number;
  
  fullW: number;
  fullH: number;
  
  proc: string;
  title: string;
}

export type DeskAction =
  | { kind: 'click'; x: number; y: number; button: 'left' | 'right'; count: 1 | 2 }
  | { kind: 'keys'; keys: string }
  | { kind: 'scroll'; delta: number };


export interface UiSnap {
  proc: string;
  title: string;
  fullW: number;
  fullH: number;
  elements: UiElement[];
}

export interface Desktop {
  shot(): Promise<Shot>;
  ui(): Promise<UiSnap>;
  act(a: DeskAction): Promise<void>;
}


export const BLOCK_PROC = /^(powershell|powershell_ise|pwsh|cmd|conhost|windowsterminal|wt|openconsole|regedit|mmc|taskmgr|sechealthui|securityhealthsystray|msiexec|control|auradontcap|electron|mstsc|wscript|cscript|wsl|wslhost|bash|python|pythonw|node)$/i;
export const BLOCK_TITLE = /sécurité windows|windows security|pare-feu|firewall|defender|mot de passe|password|identifiants|credential|gestionnaire de périphériques|device manager|éditeur du registre|registry editor|invite de commandes|command prompt|powershell|bitlocker|contrôle de compte|user account control|gestionnaire des tâches|task manager/i;

export function blockedForeground(proc: string, title: string): string | null {
  if (BLOCK_PROC.test(proc)) return `la fenêtre au premier plan (« ${proc} ») est protégée`;
  if (BLOCK_TITLE.test(title)) return `la fenêtre « ${title.slice(0, 60)} » est protégée`;
  return null;
}

const NATIVE = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
[void][W]::SetProcessDPIAware()
function Fg {
  $hw=[W]::GetForegroundWindow(); $sb=New-Object System.Text.StringBuilder 512
  [void][W]::GetWindowText($hw,$sb,512); $fp=[uint32]0; [void][W]::GetWindowThreadProcessId($hw,[ref]$fp)
  $pn=(Get-Process -Id $fp -ErrorAction SilentlyContinue).ProcessName
  return @{ proc=[string]$pn; title=$sb.ToString() }
}
`;

export const SHOT_SCRIPT = `${NATIVE}
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp=New-Object System.Drawing.Bitmap -ArgumentList $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $g.Dispose()
$mw=[int]$env:AURA_MAXW; $w=$b.Width; $h=$b.Height
if($w -gt $mw){ $h=[int]($h*$mw/$w); $w=$mw }
$sm=New-Object System.Drawing.Bitmap -ArgumentList $bmp,$w,$h
$ms=New-Object System.IO.MemoryStream
$enc=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep=New-Object System.Drawing.Imaging.EncoderParameters -ArgumentList 1
$ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList ([System.Drawing.Imaging.Encoder]::Quality),70L
$sm.Save($ms,$enc,$ep)
$f=Fg
[Console]::Out.Write((@{ b64=[Convert]::ToBase64String($ms.ToArray()); w=$w; h=$h; fw=$b.Width; fh=$b.Height; proc=$f.proc; title=$f.title } | ConvertTo-Json -Compress))
`;

export const UI_SCRIPT = `${NATIVE}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$AE=[System.Windows.Automation.AutomationElement]
$hw=[W]::GetForegroundWindow()
$f=Fg
$out=New-Object System.Collections.ArrayList
if($hw -ne [IntPtr]::Zero){
  $root=$AE::FromHandle($hw)
  $cond=New-Object System.Windows.Automation.PropertyCondition($AE::IsOffscreenProperty,$false)
  $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)
  $keep='Button|MenuItem|TabItem|ListItem|CheckBox|RadioButton|Edit|Hyperlink|ComboBox|SplitButton|TreeItem|Text|Document'
  $i=0
  foreach($e in $all){
    if($out.Count -ge 160 -or $i -ge 1500){ break }; $i++
    try{
      $c=$e.Current; $n=[string]$c.Name; $t=([string]$c.ControlType.ProgrammaticName) -replace '^ControlType\.',''
      if([string]::IsNullOrWhiteSpace($n) -or $t -notmatch $keep){ continue }
      $r=$c.BoundingRectangle; if($r.IsEmpty -or $r.Width -lt 2 -or $r.Height -lt 2){ continue }
      if($n.Length -gt 80){ $n=$n.Substring(0,80) }
      [void]$out.Add(@{ name=$n; type=$t; x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height; en=[bool]$c.IsEnabled })
    }catch{}
  }
}
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
[Console]::Out.Write((@{ proc=$f.proc; title=$f.title; fw=$b.Width; fh=$b.Height; els=@($out) } | ConvertTo-Json -Compress -Depth 4))
`;

export const ACT_SCRIPT = `${NATIVE}
$f=Fg
if($f.proc -match $env:AURA_BLOCKPROC -or $f.title -match $env:AURA_BLOCKTITLE){ [Console]::Error.Write('BLOQUE : fenêtre protégée au premier plan'); exit 3 }
switch($env:AURA_KIND){
  'click' {
    [void][W]::SetCursorPos([int]$env:AURA_X,[int]$env:AURA_Y); Start-Sleep -Milliseconds 80
    $down=if($env:AURA_BTN -eq 'right'){0x8}else{0x2}; $up=if($env:AURA_BTN -eq 'right'){0x10}else{0x4}
    for($i=0;$i -lt [int]$env:AURA_COUNT;$i++){ [W]::mouse_event($down,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [W]::mouse_event($up,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 90 }
  }
  'keys' { [System.Windows.Forms.SendKeys]::SendWait($env:AURA_KEYS) }
  'scroll' { [W]::mouse_event(0x800,0,0,[uint32]([int]$env:AURA_DELTA*120),[UIntPtr]::Zero) }
}
`;

const ps = (script: string, env: Record<string, string>, timeoutMs = 30_000): Promise<string> =>
  new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Le contrôle du PC nécessite Windows.'));
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env: { ...process.env, ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) => {
      if (err) return reject(new Error((errOut || err.message).toString().trim().slice(0, 300)));
      resolve(out.toString());
    });
  });

export function realDesktop(): Desktop {
  return {
    async shot() {
      const j = JSON.parse(await ps(SHOT_SCRIPT, { AURA_MAXW: '1280' })) as { b64: string; w: number; h: number; fw: number; fh: number; proc: string; title: string };
      return { b64: j.b64, width: j.w, height: j.h, fullW: j.fw, fullH: j.fh, proc: j.proc, title: j.title };
    },
    async ui() {
      const j = JSON.parse(await ps(UI_SCRIPT, {}, 45_000)) as { proc: string; title: string; fw: number; fh: number; els: { name: string; type: string; x: number; y: number; w: number; h: number; en: boolean }[] | null };
      const els = (Array.isArray(j.els) ? j.els : j.els ? [j.els] : []).filter((e) => e.en !== false).map((e, i) => ({ id: i + 1, name: e.name, type: e.type, x: e.x, y: e.y, w: e.w, h: e.h }));
      return { proc: j.proc, title: j.title, fullW: j.fw, fullH: j.fh, elements: els };
    },
    async act(a) {
      const env: Record<string, string> = { AURA_BLOCKPROC: BLOCK_PROC.source, AURA_BLOCKTITLE: BLOCK_TITLE.source };
      if (a.kind === 'click') Object.assign(env, { AURA_KIND: 'click', AURA_X: String(a.x), AURA_Y: String(a.y), AURA_BTN: a.button, AURA_COUNT: String(a.count) });
      else if (a.kind === 'keys') Object.assign(env, { AURA_KIND: 'keys', AURA_KEYS: a.keys });
      else Object.assign(env, { AURA_KIND: 'scroll', AURA_DELTA: String(a.delta) });
      await ps(ACT_SCRIPT, env);
    },
  };
}

// ───────────── Aides pures ─────────────

/** Échappe un texte pour SendKeys (caractères spéciaux entre accolades, retour à la ligne = Entrée). */
export function escapeSendKeys(text: string): string {
  return [...text.replace(/\r\n?/g, '\n')]
    .map((c) => {
      if ('+^%~(){}[]'.includes(c)) return `{${c}}`;
      if (c === '\n') return '{ENTER}';
      if (c === '\t') return '{TAB}';
      return c.charCodeAt(0) < 32 ? '' : c;
    })
    .join('');
}

const NAMED: Record<string, string> = {
  enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', backspace: '{BACKSPACE}', delete: '{DELETE}', del: '{DELETE}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}', space: ' ',
};
const MODS: Record<string, string> = { ctrl: '^', control: '^', shift: '+', alt: '%' };

/** « ctrl+shift+m » → « ^+m ». Refuse les combinaisons qui ferment des fenêtres ou touchent à la sécurité. */
export function toSendKeys(combo: string): { keys: string } | { error: string } {
  const parts = combo.toLowerCase().split('+').map((x) => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return { error: 'Combinaison invalide.' };
  const key = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1);
  if (mods.some((m) => !(m in MODS))) return { error: 'Seuls ctrl, shift et alt sont possibles comme modificateurs (pas la touche Windows).' };
  if (mods.includes('alt') && key === 'f4') return { error: 'Alt+F4 est refusé (fermeture de fenêtre).' };
  if (mods.includes('ctrl') && mods.includes('alt') && (key === 'delete' || key === 'del')) return { error: 'Ctrl+Alt+Suppr est refusé.' };
  let main = NAMED[key];
  if (!main && /^f([1-9]|1[0-2])$/.test(key)) main = `{${key.toUpperCase()}}`;
  if (!main && /^[a-z0-9]$/.test(key)) main = key;
  if (!main) return { error: `Touche inconnue : « ${key} ».` };
  return { keys: mods.map((m) => MODS[m]).join('') + main };
}

/** Point de l'image envoyée au modèle → pixel réel de l'écran (borné). */
export function mapPoint(x: number, y: number, s: Pick<Shot, 'width' | 'height' | 'fullW' | 'fullH'>): { x: number; y: number } {
  const cl = (v: number, max: number) => Math.min(Math.max(Math.round(v), 0), max - 1);
  return { x: cl((x * s.fullW) / s.width, s.fullW), y: cl((y * s.fullH) / s.height, s.fullH) };
}
