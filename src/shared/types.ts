


export type Reading<T> = { ok: true; value: T } | { ok: false; reason: string };



export type ProviderProtocol = 'openai' | 'anthropic' | 'gemini';

export interface ProviderConfig {
  id: string;
  label: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  enabled: boolean;
  
  local: boolean;
  keys: { id: string; label: string }[]; 
  activeKeyId: string | null;
  defaultModel: string | null;
  params: { temperature: number; maxTokens: number };
  lastError: { at: number; message: string } | null;
}

export interface ModelInfo {
  id: string;
  providerId: string;
  label: string;
}

export type TaskKind = 'conversation' | 'code' | 'reasoning' | 'documents' | 'system';

export interface TaskRouting {
  
  overrides: Partial<Record<TaskKind, string>>;
  autoSelect: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  streamId: string;
  task: TaskKind;
  messages: ChatMessage[];
  
  includeSystemContext: boolean;
  
  useMemory?: boolean;
  fallback?: boolean;
  
  target?: { providerId: string; modelId: string };
}

export interface ChatEvent {
  streamId: string;
  type: 'chunk' | 'done' | 'error' | 'notice';
  text?: string;
  
  meta?: string;
  error?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface DataSentRecord {
  at: number;
  providerId: string;
  providerLabel: string;
  local: boolean;
  model: string;
  categories: string[]; 
  approxChars: number;
}




export interface HwSensors {
  storage: { name: string; tempC: number }[];
  fans: { name: string; rpm: number }[];
  board: { name: string; tempC: number }[];
}

export interface MetricsSample {
  t: number;
  cpu: { load: number; perCore: number[]; speedGHz: number | null; tempC: Reading<number>; powerW: Reading<number>;  tempSource?: string };
  mem: { totalB: number; usedB: number; availableB: number };
  gpu: Reading<{
    name: string;
    load: number | null;
    tempC: number | null;
    vramUsedMB: number | null;
    vramTotalMB: number | null;
    powerW: number | null;
    fanPct: number | null;
    coreMHz: number | null;
  }>;
  disks: { mount: string; fs: string; sizeB: number; usedB: number; usePct: number }[];
  diskIO: Reading<{ readBps: number; writeBps: number }>;
  net: Reading<{ iface: string; rxBps: number; txBps: number }>;
  hw: Reading<HwSensors>;
  
  source?: { native: boolean; notes: string[] };
}

export interface StaticSystemInfo {
  os: string;
  cpu: string;
  cores: number;
  threads: number;
  motherboard: string;
  bios: string;
  ramModules: string;
  gpus: string[];
  disks: { name: string; type: string; sizeB: number; smart: string }[];
}

export interface AlertRule {
  id: string;
  metric: 'cpu.load' | 'cpu.temp' | 'mem.usedPct' | 'gpu.temp' | 'gpu.load' | 'disk.usePct';
  threshold: number;
  enabled: boolean;
}

export interface AlertEvent {
  at: number;
  ruleId: string;
  metric: AlertRule['metric'];
  value: number;
  threshold: number;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cpu: number;
  memMB: number;
  path: string;
}



export interface DefenderStatus {
  antivirusEnabled: boolean | null;
  realTimeProtection: boolean | null;
  behaviorMonitor: boolean | null;
  ioavProtection: boolean | null;
  tamperProtection: boolean | null;
  signatureVersion: string | null;
  signatureUpdatedAt: string | null;
  signatureAgeDays: number | null;
  lastQuickScan: string | null;
  lastFullScan: string | null;
  engineVersion: string | null;
}

export interface ThreatRecord {
  id: string;
  name: string;
  severity: string | null;
  category: string | null;
  resources: string[];
  detectedAt: string | null;
  status: string | null;
  engine: 'Microsoft Defender';
}

export interface QuarantineItem {
  id: string;
  name: string;
  originalPath: string | null;
  detectedAt: string | null;
  engine: 'Microsoft Defender';
}

export interface FirewallProfile {
  name: string;
  enabled: boolean;
  defaultInbound: string;
  defaultOutbound: string;
}

export interface FirewallRule {
  name: string;
  displayName: string;
  enabled: boolean;
  direction: string;
  action: string;
}

export interface OtherAntivirus {
  name: string;
  realTimeOn: boolean | null;
  signaturesUpToDate: boolean | null;
}

export interface SecurityCheck {
  id: string;
  title: string;
  state: 'ok' | 'warning' | 'critical' | 'unknown';
  detail: string;
}

export interface ScanState {
  running: boolean;
  type: 'quick' | 'full' | 'custom' | null;
  target: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  exitOk: boolean | null;
  message: string | null;
}

export interface SecurityEvent {
  at: number;
  source: string;
  level: 'info' | 'warning' | 'critical';
  message: string;
}

export interface ModuleStatus {
  id: string;
  title: string;
  phase: number;
  state: 'ready' | 'partial' | 'planned';
  note: string;
}



export type MemoryKind = 'instruction' | 'preference' | 'info' | 'project';


export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  text: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  meta?: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  count: number;
  preview: string;
}


export interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}
export type TaskStatus = 'todo' | 'doing' | 'done';
export type TaskPriority = 'low' | 'normal' | 'high';
export interface Task {
  id: string;
  title: string;
  detail: string;
  status: TaskStatus;
  priority: TaskPriority;
  
  due: string | null;
  project: string;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
}
export interface AgendaEvent {
  id: string;
  title: string;
  
  start: number;
  end: number | null;
  place: string;
  detail: string;
  
  remindMin: number | null;
  notified: boolean;
}


export type GameSource = 'steam' | 'epic' | 'manual';
export interface Game {
  id: string;
  source: GameSource;
  name: string;
  installDir: string | null;
  
  exe: string | null;
  args: string;
  steamAppId: string | null;
  sizeBytes: number | null;
  favorite: boolean;
  hidden: boolean;
  
  lastPlayed: number | null;
  
  launches: number;
  
  playMs: number;
  
  sessions: number;
}
export interface GameScanReport {
  steamRoots: string[];
  libraries: string[];
  epicDir: string | null;
  found: { steam: number; epic: number };
  notes: string[];
}


export type ProjectStatus = 'active' | 'paused' | 'done';
export interface Project {
  id: string;
  name: string;
  description: string;
  
  path: string | null;
  status: ProjectStatus;
  createdAt: number;
  updatedAt: number;
}
export interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}
export interface DirListing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  truncated: boolean;
}
export interface FileScan {
  files: FileEntry[];
  truncated: boolean;
  visited: number;
  ms: number;
}


export type AutoMetric = AlertRule['metric'];
export type AutoTrigger =
  | { type: 'metric'; metric: AutoMetric; threshold: number; forSec: number }
  | { type: 'daily'; time: string; days: number[] }
  | { type: 'interval'; everyMin: number }
  | { type: 'startup' };
export type AutoAction =
  | { type: 'notify'; title: string; body: string }
  | { type: 'task'; title: string; priority: TaskPriority }
  | { type: 'launch-game'; gameId: string }
  | { type: 'kill-process'; name: string }
  | { type: 'open-url'; url: string }
  | { type: 'script'; text: string }
  | { type: 'agent'; goal: string; maxSteps: number; allowTyping: boolean };
export interface AutoRule {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutoTrigger;
  actions: AutoAction[];
  cooldownSec: number;
  createdAt: number;
  lastRun: number | null;
  runs: number;
}
export interface AutoLogEntry {
  at: number;
  ruleId: string;
  ruleName: string;
  cause: string;
  ok: boolean;
  steps: string[];
}


export type ClipEncoder = 'copy' | 'libx264' | 'h264_nvenc' | 'hevc_nvenc';
export type EncoderState = 'ok' | 'absent' | 'broken';
export interface ClipJob {
  id: string;
  kind: 'cut' | 'record' | 'replay-save';
  input: string | null;
  output: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  startedAt: number;
  endedAt: number | null;
  pct: number | null;
  error: string | null;
}
export interface ClipStatus {
  ffmpeg: null | {
    path: string;
    version: string;
    probe: boolean;
    encoders: { libx264: EncoderState; h264_nvenc: EncoderState; hevc_nvenc: EncoderState };
    
    gpuCapture: EncoderState;
  };
  outputDir: string;
  jobs: ClipJob[];
  recording: null | { jobId: string; startedAt: number; output: string; gpu: boolean };
  replay: null | { startedAt: number; bufferSec: number; clipSec: number; hotkey: string; hotkeyOk: boolean; gpu: boolean };
  platform: string;
}
export interface ProbeInfo {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  sizeBytes: number | null;
}
export interface ClipEvent {
  jobId: string;
  type: 'progress' | 'done' | 'error';
  pct?: number;
  message?: string;
}


export type SttEngine = 'cloud' | 'whisper' | 'windows';
export interface VoiceSettings {
  engine: SttEngine;
  whisperPath: string | null;
  modelPath: string | null;
  
  language: string;
  wakeWord: string;
  
  autoSend: boolean;
  
  cloudConsent: boolean;
  
  speakReplies: boolean;
}
export interface VoiceStatus {
  settings: VoiceSettings;
  whisper: { exeOk: boolean; modelOk: boolean; ready: boolean; problem: string | null };
  windows: { available: boolean; cultures: string[]; problem: string | null };
  cloud: { hasKey: boolean; consent: boolean; problem: string | null };
  
  ready: boolean;
  problem: string | null;
}
export interface Transcription {
  text: string;
  engine: SttEngine;
  ms: number;
}


export interface WinService { name: string; displayName: string; state: string; startMode: string; account: string; path: string; protected: boolean }
export interface WinApp { name: string; version: string; publisher: string; installDate: string; sizeMB: number | null }
export interface WinStartup { name: string; command: string; location: string; user: string }
export interface WinDriver { device: string; manufacturer: string; version: string; date: string | null; class: string }
export interface WinHotfix { id: string; description: string; installedOn: string | null }
export type ServiceAction = 'start' | 'stop' | 'restart' | 'auto' | 'manual' | 'disabled';


export interface CleanScan { id: string; label: string; note: string; root: string; files: number; bytes: number; error?: string }
export interface CleanResult { deleted: number; freedBytes: number; failed: number }
export interface DiskHealth { name: string; media: string; bus: string; sizeGB: number | null; health: string; status: string; tempC: number | null; wear: number | null; powerOnHours: number | null; readErrors: number | null; writeErrors: number | null }
export interface RestorePoint { seq: number | null; description: string; date: string | null; type: string }
export interface PowerPlan { guid: string; name: string; active: boolean }
export interface WinDevice { name: string; class: string; status: string; manufacturer: string }


export interface HwInventoryView {
  cpu: { name: string; vendor: string; cores: number | null; threads: number | null; maxMHz: number | null; socket: string; l2KB: number | null; l3KB: number | null }[];
  board: { vendor: string; model: string }[];
  bios: { vendor: string; version: string; date: string | null }[];
  ram: { slot: string; bytes: number | null; mhz: number | null; vendor: string; part: string }[];
  gpu: { name: string; driver: string; driverDate: string | null; vramBytes: number | null; res: string; hz: number | null }[];
  disks: { name: string; media: string; bus: string; bytes: number | null; health: string; fw: string }[];
  net: { name: string; desc: string; status: string; bps: number | null }[];
  monitors: { name: string; year: number | null }[];
  battery: { name: string; pct: number | null; status: number | null }[];
  devices: { id: string; name: string; cls: string; status: string; canToggle: boolean }[];
}
