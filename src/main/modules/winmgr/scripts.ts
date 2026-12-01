

export const SERVICES_SCRIPT =
  "Get-CimInstance Win32_Service | Select-Object Name,DisplayName,State,StartMode,@{n='Account';e={$_.StartName}},@{n='Path';e={$_.PathName}} | ConvertTo-Json -Compress";

export const SERVICE_ACTION_SCRIPT = `
$n=$env:AURA_SVC;$a=$env:AURA_ACTION;
switch($a){
  'start'   { Start-Service -Name $n }
  'stop'    { Stop-Service -Name $n }
  'restart' { Restart-Service -Name $n }
  'auto'    { Set-Service -Name $n -StartupType Automatic }
  'manual'  { Set-Service -Name $n -StartupType Manual }
  'disabled'{ Set-Service -Name $n -StartupType Disabled }
  default   { throw 'Action inconnue' }
}
$s=Get-CimInstance Win32_Service -Filter ("Name='"+($n -replace "'","''")+"'");
$s | Select-Object Name,DisplayName,State,StartMode | ConvertTo-Json -Compress`;

export const APPS_SCRIPT = `
$k='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*';
Get-ItemProperty -Path $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName } |
 Select-Object @{n='name';e={$_.DisplayName}},@{n='version';e={$_.DisplayVersion}},@{n='publisher';e={$_.Publisher}},@{n='installDate';e={$_.InstallDate}},@{n='sizeKB';e={$_.EstimatedSize}} |
 Sort-Object name -Unique | ConvertTo-Json -Compress`;

export const STARTUP_SCRIPT =
  "Get-CimInstance Win32_StartupCommand | Select-Object Name,Command,Location,User | ConvertTo-Json -Compress";

export const DRIVERS_SCRIPT =
  "Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceName } | Select-Object @{n='device';e={$_.DeviceName}},@{n='manufacturer';e={$_.Manufacturer}},@{n='version';e={$_.DriverVersion}},@{n='date';e={ISO $_.DriverDate}},@{n='class';e={$_.DeviceClass}} | Sort-Object class,device | ConvertTo-Json -Compress";

export const HOTFIX_SCRIPT =
  "Get-HotFix | Select-Object @{n='id';e={$_.HotFixID}},@{n='description';e={$_.Description}},@{n='installedOn';e={ISO $_.InstalledOn}} | Sort-Object installedOn -Descending | ConvertTo-Json -Compress";


export const PROTECTED_SERVICES = new Set(
  [
    
    'WinDefend', 'WdNisSvc', 'WdNisDrv', 'WdFilter', 'Sense', 'SecurityHealthService', 'wscsvc', 'mpssvc', 'BFE',
    
    'RpcSs', 'RpcEptMapper', 'DcomLaunch', 'LSM', 'SamSs', 'EventLog', 'Winmgmt', 'PlugPlay', 'Power', 'ProfSvc', 'gpsvc',
    'CryptSvc', 'TrustedInstaller', 'msiserver', 'Schedule', 'UserManager', 'StateRepository', 'CoreMessagingRegistrar',
    'nsi', 'Dhcp', 'Dnscache', 'LanmanWorkstation', 'AudioSrv', 'AudioEndpointBuilder', 'themes', 'WlanSvc', 'KeyIso',
  ].map((s) => s.toLowerCase()),
);
export const SERVICE_NAME = /^[A-Za-z0-9_.$-]{1,80}$/;


export const DISK_HEALTH_SCRIPT = `
Get-PhysicalDisk | ForEach-Object {
  $r = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue;
  [pscustomobject]@{
    name=$_.FriendlyName; media=[string]$_.MediaType; bus=[string]$_.BusType; sizeGB=[math]::Round($_.Size/1GB);
    health=[string]$_.HealthStatus; status=(($_.OperationalStatus | ForEach-Object { [string]$_ }) -join ', ');
    tempC=$r.Temperature; wear=$r.Wear; powerOnHours=$r.PowerOnHours; readErrors=$r.ReadErrorsTotal; writeErrors=$r.WriteErrorsTotal
  }
} | ConvertTo-Json -Compress`;

export const RESTORE_POINTS_SCRIPT =
  "Get-ComputerRestorePoint | Select-Object @{n='seq';e={$_.SequenceNumber}},@{n='description';e={$_.Description}},@{n='date';e={ISO ([Management.ManagementDateTimeConverter]::ToDateTime($_.CreationTime))}},@{n='type';e={[string]$_.RestorePointType}} | Sort-Object seq -Descending | ConvertTo-Json -Compress";

export const DEVICES_SCRIPT =
  "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -and $_.Class -in 'USB','Keyboard','Mouse','HIDClass','Monitor','AudioEndpoint','MEDIA','Bluetooth','Camera','Image','Printer','PrintQueue','Net','DiskDrive','Display','Ports','WPD','XboxComposite' } | Select-Object @{n='name';e={$_.FriendlyName}},@{n='class';e={[string]$_.Class}},@{n='status';e={[string]$_.Status}},@{n='manufacturer';e={$_.Manufacturer}} | Sort-Object class,name | ConvertTo-Json -Compress";
