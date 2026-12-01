


export const WINDOWS_STT_SCRIPT = `
Add-Type -AssemblyName System.Speech
$culture = $env:AURA_LANG
$info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -like "$culture*" } | Select-Object -First 1
if (-not $info) { throw "Aucun module de reconnaissance vocale Windows pour la langue '$culture'." }
$e = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
try {
  $e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $e.SetInputToWaveFile($env:AURA_WAV)
  $parts = @()
  while ($true) { $r = $e.Recognize(); if ($null -eq $r) { break }; $parts += $r.Text }
  ($parts -join ' ')
} finally { $e.Dispose() }
`;

export const WINDOWS_CULTURES_SCRIPT = `
Add-Type -AssemblyName System.Speech
[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object { $_.Culture.Name }
`;

export function whisperArgs(model: string, wav: string, language: string, threads: number): string[] {
  
  return ['-m', model, '-f', wav, '-l', language, '-nt', '-np', '-t', String(Math.max(1, Math.min(16, threads)))];
}


export function cleanWhisperOutput(out: string): string {
  return out
    .split(/\r?\n/)
    .map((l) => l.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .trim();
}


const HALLUCINATIONS = [
  /^sous-?titr/i, /^merci d'avoir regardé/i, /^merci à tous/i, /^thanks for watching/i, /^amara\.org/i, /^à bientôt/i, /^abonnez-vous/i,
  /^\.+$/, /^…+$/,
];
export const isHallucination = (t: string): boolean => {
  const s = t.trim().replace(/[’‘]/g, "'");
  return s.length < 2 || HALLUCINATIONS.some((r) => r.test(s));
};

export const LANG = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
export const WAV_MAX_BYTES = 8 * 1024 * 1024; 
export const looksLikeWav = (b: Buffer): boolean => b.length > 44 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
