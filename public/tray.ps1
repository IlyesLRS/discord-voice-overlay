# Icône de la zone de notification pour Discord Voice Overlay.
# Lancée (cachée) par server.js ; parle au serveur local via son API HTTP.
param(
  [int]$Port = 3000,
  [int]$ParentPid = 0,
  [switch]$Welcome
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# 127.0.0.1 et pas « localhost » : sous Windows, localhost essaie d'abord IPv6 (~2 s de délai)
$base = "http://127.0.0.1:$Port"
$setupUrl = "http://localhost:$Port/setup"
$script:overlayUrl = "http://localhost:$Port/overlay.html"
$script:fails = 0

function New-OverlayIcon([string]$statusColor) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $blurple = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#5865F2'))
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $g.FillEllipse($blurple, 0, 0, 31, 31)
  # casque
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 3
  $g.DrawArc($pen, 8, 7, 16, 16, 180, 180)
  $g.FillRectangle($white, 6, 14, 5, 9)
  $g.FillRectangle($white, 21, 14, 5, 9)
  # pastille d'état
  $dot = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($statusColor))
  $g.FillEllipse($white, 19, 19, 13, 13)
  $g.FillEllipse($dot, 21, 21, 9, 9)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$icons = @{
  ok   = New-OverlayIcon '#23A55A'
  wait = New-OverlayIcon '#F0B232'
  err  = New-OverlayIcon '#F23F43'
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.wait
$tray.Text = 'Discord Voice Overlay'

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemStatus = $menu.Items.Add('Démarrage…')
$itemStatus.Enabled = $false
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$itemOpen = $menu.Items.Add('Ouvrir la configuration')
$itemOpen.Font = New-Object System.Drawing.Font($itemOpen.Font, [System.Drawing.FontStyle]::Bold)
$itemCopy = $menu.Items.Add("Copier l'URL pour OBS")
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$itemAuto = $menu.Items.Add('Lancer au démarrage de Windows')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$itemQuit = $menu.Items.Add("Quitter l'overlay")
$tray.ContextMenuStrip = $menu

function Send-Post([string]$path, [string]$body = '{}') {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 3 | Out-Null
}

function Close-Tray {
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}

function Update-Status {
  try {
    $s = Invoke-RestMethod -Uri "$base/api/status" -TimeoutSec 2
    $script:fails = 0
    if ($s.overlayUrl) { $script:overlayUrl = $s.overlayUrl }
    $itemAuto.Checked = [bool]$s.autostart
    switch ($s.status) {
      'connected' {
        if ($s.voice.channel) {
          $n = @($s.voice.users).Count
          $txt = "En vocal : $($s.voice.channel.name) ($n)"
        } else { $txt = 'Connecté, pas en vocal' }
        $tray.Icon = $icons.ok
      }
      'error'       { $txt = 'Erreur : ouvre la configuration'; $tray.Icon = $icons.err }
      'setup'       { $txt = 'Configuration requise'; $tray.Icon = $icons.err }
      'authorizing' { $txt = 'Accepte la fenêtre dans Discord'; $tray.Icon = $icons.wait }
      default       { $txt = 'En attente de Discord…'; $tray.Icon = $icons.wait }
    }
    $itemStatus.Text = $txt
    $tip = "Discord Voice Overlay`n$txt"
    if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
    $tray.Text = $tip
  } catch {
    $script:fails++
    if ($script:fails -ge 5) { Close-Tray }
  }
}

$openSetup = { Start-Process $setupUrl }
$itemOpen.add_Click($openSetup)
$tray.add_MouseDoubleClick($openSetup)
$itemCopy.add_Click({
  [System.Windows.Forms.Clipboard]::SetText($script:overlayUrl)
  $tray.ShowBalloonTip(2500, 'Discord Voice Overlay', "URL copiée. Colle-la dans une source « Navigateur » d'OBS.", [System.Windows.Forms.ToolTipIcon]::Info)
})
$itemAuto.add_Click({
  $wanted = -not $itemAuto.Checked
  Send-Post '/api/autostart' (@{ enabled = $wanted } | ConvertTo-Json -Compress)
  Update-Status
})
$itemQuit.add_Click({
  Send-Post '/api/quit'
  Close-Tray
})

# Vérifie l'état régulièrement et se ferme si le serveur s'arrête
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { Close-Tray; return }
  Update-Status
})
$timer.Start()

$tray.Visible = $true
Update-Status
if ($Welcome) {
  $tray.ShowBalloonTip(5000, 'Discord Voice Overlay', "L'overlay tourne en arrière-plan. Clic droit sur cette icône pour le configurer ou le quitter.", [System.Windows.Forms.ToolTipIcon]::Info)
}

[System.Windows.Forms.Application]::Run()
