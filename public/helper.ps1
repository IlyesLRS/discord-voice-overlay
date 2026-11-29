# Outils Windows pour l'installation de Discord Voice Overlay (lancé caché par server.js)
param(
  [string]$Action,
  [string]$Path = '',
  [string]$Where = '',
  [string]$Target = '',
  [string]$Icon = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

switch ($Action) {
  'browse' {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()
    # fenêtre invisible au premier plan pour que le sélecteur ne s'ouvre pas derrière le navigateur
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    $owner.ShowInTaskbar = $false
    $owner.StartPosition = 'CenterScreen'
    $owner.Size = New-Object System.Drawing.Size(1, 1)
    $owner.Opacity = 0
    $owner.Show()
    $owner.Activate()
    $d = New-Object System.Windows.Forms.FolderBrowserDialog
    $d.Description = "Choisis où ranger Discord Voice Overlay (un dossier « DiscordVoiceOverlay » y sera créé)"
    $d.ShowNewFolderButton = $true
    if ($Path -and (Test-Path -LiteralPath $Path)) { $d.SelectedPath = $Path }
    $result = $d.ShowDialog($owner)
    $owner.Close()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
  }
  'shortcut' {
    if ($Where -eq 'desktop') { $folder = [Environment]::GetFolderPath('Desktop') }
    else { $folder = [Environment]::GetFolderPath('Programs') }
    $lnk = Join-Path $folder 'Discord Voice Overlay.lnk'
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut($lnk)
    $s.TargetPath = $Target
    $s.WorkingDirectory = Split-Path -Parent $Target
    if ($Icon) { $s.IconLocation = "$Icon,0" }
    $s.Description = 'Overlay Twitch/OBS : salon vocal Discord'
    $s.Save()
    [Console]::Out.Write($lnk)
  }
  default { throw "Action inconnue : $Action" }
}
