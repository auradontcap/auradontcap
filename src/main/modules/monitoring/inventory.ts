/**
 * Inventaire matériel : tout ce que Windows déclare réellement (processeur, carte mère, barrettes, GPU, disques,
 * réseau, écrans, batterie, périphériques). Script constant, lecture seule.
 */
export const INVENTORY_SCRIPT = `
$o=[ordered]@{}
$o.cpu=@(Get-CimInstance Win32_Processor | ForEach-Object { @{ name=$_.Name.Trim(); vendor=$_.Manufacturer; cores=$_.NumberOfCores; threads=$_.NumberOfLogicalProcessors; maxMHz=$_.MaxClockSpeed; socket=$_.SocketDesignation; l2KB=$_.L2CacheSize; l3KB=$_.L3CacheSize } })
$o.board=@(Get-CimInstance Win32_BaseBoard | ForEach-Object { @{ vendor=$_.Manufacturer; model=$_.Product } })
$o.bios=@(Get-CimInstance Win32_BIOS | ForEach-Object { @{ vendor=$_.Manufacturer; version=$_.SMBIOSBIOSVersion; date=(ISO $_.ReleaseDate) } })
$o.ram=@(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { @{ slot=$_.DeviceLocator; bytes=[int64]$_.Capacity; mhz=$_.ConfiguredClockSpeed; vendor=$_.Manufacturer; part=([string]$_.PartNumber).Trim() } })
$vr=@{}
Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | ForEach-Object { $p=Get-ItemProperty $_.PSPath; if($p.DriverDesc -and $p.'HardwareInformation.qwMemorySize'){ $vr[$p.DriverDesc]=[int64]$p.'HardwareInformation.qwMemorySize' } }
$o.gpu=@(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name=$_.Name; driver=$_.DriverVersion; driverDate=(ISO $_.DriverDate); vramBytes=$(if($vr.ContainsKey($_.Name)){$vr[$_.Name]}else{$null}); res=("{0}x{1}" -f $_.CurrentHorizontalResolution,$_.CurrentVerticalResolution); hz=$_.CurrentRefreshRate } })
$o.disks=@(Get-PhysicalDisk | ForEach-Object { @{ name=$_.FriendlyName; media=[string]$_.MediaType; bus=[string]$_.BusType; bytes=[int64]$_.Size; health=[string]$_.HealthStatus; fw=$_.FirmwareVersion } })
$o.net=@(Get-NetAdapter -Physical | ForEach-Object { @{ name=$_.Name; desc=$_.InterfaceDescription; status=[string]$_.Status; bps=[int64]$_.Speed } })
$o.monitors=@(Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID | ForEach-Object { @{ name=(-join ($_.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })); year=$_.YearOfManufacture } })
$o.battery=@(Get-CimInstance Win32_Battery | ForEach-Object { @{ name=$_.Name; pct=$_.EstimatedChargeRemaining; status=$_.BatteryStatus } })
$o.devices=@(Get-PnpDevice -PresentOnly | Where-Object { $_.FriendlyName -and $_.Class } | ForEach-Object { @{ id=$_.InstanceId; name=$_.FriendlyName; cls=[string]$_.Class; status=[string]$_.Status } })
$o | ConvertTo-Json -Compress -Depth 5
`;

/** Classes de périphériques que l'utilisateur peut activer/désactiver ici (jamais le cœur du PC : écran, disque, clavier, processeur…). */
export const TOGGLABLE_CLASSES = new Set(['Bluetooth', 'Camera', 'Image', 'MEDIA', 'Net', 'Printer', 'Biometric', 'Modem', 'WPD']);
/** Classes affichées dans l'inventaire (le reste n'est que du bruit : volumes, pilotes logiciels…). */
const SHOWN_CLASSES = new Set(['USB', 'Keyboard', 'Mouse', 'HIDClass', 'Monitor', 'MEDIA', 'Bluetooth', 'Camera', 'Image', 'Printer', 'PrintQueue', 'Net', 'DiskDrive', 'Display', 'Ports', 'WPD', 'XboxComposite', 'Biometric', 'Modem', 'Battery', 'Processor', 'System', 'SCSIAdapter', 'HDC']);

export interface HwInventory {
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

type Row = Record<string, unknown>;
const arr = (v: unknown): Row[] => (v === null || v === undefined ? [] : ((Array.isArray(v) ? v : [v]) as Row[]));
const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const n = (v: unknown): number | null => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
};

export function normalizeInventory(raw: unknown): HwInventory {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Row;
  return {
    cpu: arr(o['cpu']).map((r) => ({ name: s(r['name']), vendor: s(r['vendor']), cores: n(r['cores']), threads: n(r['threads']), maxMHz: n(r['maxMHz']), socket: s(r['socket']), l2KB: n(r['l2KB']), l3KB: n(r['l3KB']) })),
    board: arr(o['board']).map((r) => ({ vendor: s(r['vendor']), model: s(r['model']) })),
    bios: arr(o['bios']).map((r) => ({ vendor: s(r['vendor']), version: s(r['version']), date: s(r['date']) || null })),
    ram: arr(o['ram']).map((r) => ({ slot: s(r['slot']), bytes: n(r['bytes']), mhz: n(r['mhz']), vendor: s(r['vendor']), part: s(r['part']) })),
    gpu: arr(o['gpu']).map((r) => ({ name: s(r['name']), driver: s(r['driver']), driverDate: s(r['driverDate']) || null, vramBytes: n(r['vramBytes']), res: s(r['res']), hz: n(r['hz']) })),
    disks: arr(o['disks']).map((r) => ({ name: s(r['name']), media: s(r['media']), bus: s(r['bus']), bytes: n(r['bytes']), health: s(r['health']), fw: s(r['fw']) })),
    net: arr(o['net']).map((r) => ({ name: s(r['name']), desc: s(r['desc']), status: s(r['status']), bps: n(r['bps']) })),
    monitors: arr(o['monitors']).map((r) => ({ name: s(r['name']), year: n(r['year']) })),
    battery: arr(o['battery']).map((r) => ({ name: s(r['name']), pct: n(r['pct']), status: n(r['status']) })),
    devices: arr(o['devices'])
      .map((r) => ({ id: s(r['id']), name: s(r['name']), cls: s(r['cls']), status: s(r['status']) }))
      .filter((d) => d.id && SHOWN_CLASSES.has(d.cls))
      .map((d) => ({ ...d, canToggle: TOGGLABLE_CLASSES.has(d.cls) }))
      .sort((a, b) => a.cls.localeCompare(b.cls) || a.name.localeCompare(b.name, 'fr')),
  };
}

/** Un identifiant d'instance PnP ne contient que des caractères sûrs (lettres, chiffres, \ & _ - . { } espace). */
export const PNP_ID = /^[\w\\&.{}\- ]{3,300}$/;

export const DEVICE_LOOKUP_SCRIPT = `Get-PnpDevice -InstanceId $env:AURA_DEV -ErrorAction Stop | Select-Object @{n='id';e={$_.InstanceId}},@{n='name';e={$_.FriendlyName}},@{n='cls';e={[string]$_.Class}},@{n='status';e={[string]$_.Status}} | ConvertTo-Json -Compress`;
export const DEVICE_TOGGLE_SCRIPT = `if($env:AURA_ENABLE -eq '1'){ Enable-PnpDevice -InstanceId $env:AURA_DEV -Confirm:$false -ErrorAction Stop } else { Disable-PnpDevice -InstanceId $env:AURA_DEV -Confirm:$false -ErrorAction Stop }`;
