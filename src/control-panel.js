import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';

/**
 * The TeleCode logo, rendered from `assets/TeleCode-logo.png` at 72 px and
 * embedded as base64. The portable exe has no assets folder next to it, so the
 * panel writes this PNG into `.state/panel/logo.png` before drawing the window.
 */
const LOGO_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAAFhUlEQVR42u3cbUwbdRwH8MFACm2ho6WF8rg+HhuMjlIY0zcGGEzcLC4jDhigPOr0jWaLc8Z0JouYmDQkRONiTDaXmGWRZOJDXJb4ysS9EV/pC014M43xzZK98O3PfMtWYL3/3f+upb1rr8n3Df8e9/t+cr2jQG/PHuOR2UfR3tJQVXfftL3/dKxhMaaLYFbMjNl3B6W4pMU5Mhf3vPPphvfdz6juzJtkf3ZUV8HMmB0d0AWdMiFjc0ZnYoGlW4mdlO1ryougCzqhGzqqsimpcoSCy2vrzhOzVFbdlJdBN3REV0U4pVWOkH/p5gNzUzuZqpvzOuiIrqW8SHhioEBwtiMFeJCKioptwvLaurm5nUz25oIKOqN7kdQ5yRmdjblOzpPJ3lKQQXcYMC/lgQ9vFSzO48BA9EcA14vzcUffGTI59hd0YACLFCDPpasbhY7zOLDYgVNc8lTI+97nZKrxGKnxECxgkgSq6umfdo+fN3AeBRYwSQLZB0Zjjv4xMtV4jdR4CRYwSQLhHS++WO70Kg6203LUdoLJDqCaAf5vhue2Xf+ZQqu/U/sX9zQdzIhZlfYTARqncqdPNvUTFxI73Xe4j8xuQRfBrJgZs/N0hIU4kMsnGTwHO9ILzJPB7Lw9RYAmqNzll0zHV7/p6sgRO5LQQa4nLBQDWbxhXR89248idFEOdGyCymsDzGAdJz29A6EDT9esAXnOr1Dkp4fU+cN9api8qGegs1ReF2QG60qBnEOTdORX2pFcI20CyXdNBRqU2WhQORCOnieBco2UAOLomhUgsSMo10iqgZyDk1ThFpjBuppzUPCjVU0hoQNP11SgIZmNhiZVX8W0hJQA4ugqAjRFFe5WZrCezmVeK0ibQPJdxYHqW5lJF0grSEkgma4MoAPMZAJIC0hbQNJdcwaUayT1QMenqaLhIDNYz+RbDRYSfuredSCOrjkHwpHCOoq0C9R4kJlMAknh+GLXsgMk0zUV6LmXqaKxjRmsZwJICgcvu6ycpDm6igKZG9uYyQRQrnG2A8l1FQF6JfFvIKxgPR0gLeBsAcl3TQUaltloWD2QVnCSQBxdGUCHmFELlA5OpC9Kl5ZWZDMydU4FkHRXcaDmQ8yoAcIvydXiTL1xkf79j7jz8Y1VZUAyXUWAZsjc3MEM1jP1CzOel9XXP95TBITwA8l3zQqQ2MuL95xz4/ZdRTh//vNwl4GenyFzSwczWFdzDsI2ak7IdUKEG+mXP+5zn4cSQBxdRYBmydwSYgbraq9i9meimvmD4yaQfNesAmnt72KqgFwn5siy/zAzWM8XIJ6uBpAqIE8nM9U9w3kDhC5SXcWBTkoDIeE7f+n+vzvQQa4nLESA5sniCUvG/dJbdOCTu7oFwuzoINcTFuJA3rBshPhaYkeV/ohuYDArZsbsPB3TAkIaZ2MUvvN34vWMtxNaDmbErJiZtx8DaIEs3i5FcfSNEbbTcjCj0l7YLhXohQWy+LqM+LoIFiJAi2TxRYz4IgQLUSCrL2JEDMgxNBarjS6S1d9txN9NsIBJEsjWOzjdOHfZwHkUWMBk6+NQZRUh/5UvyRroMRLoIVjAZMdnxnyXr20YOJuBRepHMk+/Fq8debXgcWAAixSg4tKyFmH5G7IGjxR0YAAL0U8+u04txNwTFwoWB91hIHWXF5uw8t26rXOArMHeggo6ozsMpG9NUe0KBeO3H9jCA2QVegsi6IrO6M53/44k0jGyCkfzOuioCGc7krDy/Xr92bepUjial0E3dFSMs3U7rhIbTlrC8rdUd+p1qmx9Oi+CLuiEbuiY9o2ocNmrHT0X971/fSPwwU1qWryS2ImegpkxOzqgC/NSnu5jr8kcwvsUx/Fx3dzkDbNiZsxu3KYvw4//AVGsMV3+4kajAAAAAElFTkSuQmCC';

/**
 * The executable's own window. After the first-run setup, TeleCode never shows
 * a console again: a small WinForms dashboard opens next to the bridge and
 * talks to this module through JSON files inside .state/panel.
 *
 *   Node  -> .state/panel/status.json   (bridge state, refreshed every 2 s)
 *   Panel -> .state/panel/request.json  (one action per click)
 *   Node  -> .state/panel/reply.json    (result message for the panel)
 *
 * The files keep the two processes decoupled: the panel can be closed (to the
 * tray), restarted, or started before the bridge is ready.
 */
const POWERSHELL_PANEL = String.raw`param(
  [Parameter(Mandatory=$true)][string]$StatusFile,
  [Parameter(Mandatory=$true)][string]$RequestFile,
  [Parameter(Mandatory=$true)][string]$ReplyFile,
  [Parameter(Mandatory=$true)][string]$ShowFile,
  [string]$IconSource = '',
  [string]$LogoPath = '',
  [string]$Version = '',
  [string]$ExePath = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TeleCodePanelWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}
"@
[System.Windows.Forms.Application]::EnableVisualStyles()

$script:bg = [System.Drawing.Color]::FromArgb(13, 17, 23)
$script:panel = [System.Drawing.Color]::FromArgb(22, 29, 39)
$script:input = [System.Drawing.Color]::FromArgb(9, 13, 19)
$script:text = [System.Drawing.Color]::FromArgb(230, 237, 243)
$script:muted = [System.Drawing.Color]::FromArgb(139, 155, 176)
$script:border = [System.Drawing.Color]::FromArgb(42, 57, 76)
$script:accent = [System.Drawing.Color]::FromArgb(47, 129, 247)
$script:accentHover = [System.Drawing.Color]::FromArgb(66, 148, 255)
$script:brand = [System.Drawing.Color]::FromArgb(0, 255, 187)
$script:brandHover = [System.Drawing.Color]::FromArgb(120, 255, 216)
$script:green = [System.Drawing.Color]::FromArgb(63, 185, 80)
$script:red = [System.Drawing.Color]::FromArgb(255, 107, 107)
$script:amber = [System.Drawing.Color]::FromArgb(230, 180, 80)
$script:logoBorder = [System.Drawing.Color]::FromArgb(56, 189, 248)

$script:pendingId = ''
$script:pendingAction = ''
$script:lastStatusAt = $null
$script:lastFocus = 0
$script:reallyClose = $false
$script:orphaned = $false

# Apply the dark title bar before the window is first shown. Doing it only in
# Add_Shown leaves the light frame visible until Windows repaints the window.
function Set-DarkTitle([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return }
  $dark = 1
  $result = [TeleCodePanelWindow]::DwmSetWindowAttribute($handle, 20, [ref]$dark, 4)
  if ($result -ne 0) {
    try { [void][TeleCodePanelWindow]::DwmSetWindowAttribute($handle, 19, [ref]$dark, 4) } catch { }
  }
  [void][TeleCodePanelWindow]::SetWindowPos($handle, [IntPtr]::Zero, 0, 0, 0, 0, 0x0037)
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'TeleCode'
$form.ClientSize = New-Object System.Drawing.Size(600, 696)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$form.BackColor = $script:bg
$form.ForeColor = $script:text

if ($IconSource -and (Test-Path -LiteralPath $IconSource)) {
  try { $form.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($IconSource) } catch { }
}

function New-Label([System.Windows.Forms.Control]$parent, [string]$text, [int]$x, [int]$y, [int]$w, [int]$h) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $text
  $label.Location = New-Object System.Drawing.Point($x, $y)
  $label.Size = New-Object System.Drawing.Size($w, $h)
  $label.ForeColor = $script:text
  $label.BackColor = [System.Drawing.Color]::Transparent
  $parent.Controls.Add($label)
  return $label
}

function New-Card([int]$x, [int]$y, [int]$w, [int]$h) {
  $card = New-Object System.Windows.Forms.Panel
  $card.Location = New-Object System.Drawing.Point($x, $y)
  $card.Size = New-Object System.Drawing.Size($w, $h)
  $card.BackColor = $script:panel
  $card.Add_Paint({
    param($sender, $e)
    $pen = New-Object System.Drawing.Pen($script:border, 1)
    $rect = New-Object System.Drawing.Rectangle(0, 0, ($sender.Width - 1), ($sender.Height - 1))
    $e.Graphics.DrawRectangle($pen, $rect)
    $pen.Dispose()
  })
  $form.Controls.Add($card)
  return $card
}

function New-Button([System.Windows.Forms.Control]$parent, [string]$text, [int]$x, [int]$y, [int]$w, [int]$h, [bool]$danger = $false) {
  $button = New-Object System.Windows.Forms.Button
  $button.Text = $text
  $button.Location = New-Object System.Drawing.Point($x, $y)
  $button.Size = New-Object System.Drawing.Size($w, $h)
  $button.FlatStyle = 'Flat'
  $button.UseVisualStyleBackColor = $false
  $button.FlatAppearance.BorderSize = 1
  if ($danger) {
    $button.BackColor = [System.Drawing.Color]::FromArgb(43, 20, 26)
    $button.ForeColor = [System.Drawing.Color]::FromArgb(255, 122, 122)
    $button.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(122, 48, 59)
    $button.FlatAppearance.MouseOverBackColor = [System.Drawing.Color]::FromArgb(58, 26, 33)
    $button.FlatAppearance.MouseDownBackColor = [System.Drawing.Color]::FromArgb(74, 32, 41)
  } else {
    $button.BackColor = $script:panel
    $button.ForeColor = $script:text
    $button.FlatAppearance.BorderColor = $script:border
    $button.FlatAppearance.MouseOverBackColor = [System.Drawing.Color]::FromArgb(30, 41, 56)
    $button.FlatAppearance.MouseDownBackColor = [System.Drawing.Color]::FromArgb(38, 52, 72)
  }
  $button.Cursor = [System.Windows.Forms.Cursors]::Hand
  $parent.Controls.Add($button)
  return $button
}

# Header -----------------------------------------------------------------
# The original TeleCode artwork sits at the top of the window. It is shipped
# as a small PNG next to this script so the header never depends on the exe's
# Win32 icon resources. The logo is clipped to a rounded square and framed by
# a 2 px accent border drawn in code, because the PNG itself has an opaque
# dark background and square corners.
if ($LogoPath -and (Test-Path -LiteralPath $LogoPath)) {
  try {
    $logo = New-Object System.Windows.Forms.PictureBox
    $logo.Image = [System.Drawing.Image]::FromFile($LogoPath)
    $logo.Location = New-Object System.Drawing.Point(24, 16)
    $logo.Size = New-Object System.Drawing.Size(40, 40)
    $logo.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::StretchImage
    $logo.BackColor = $script:bg
    $logo.TabStop = $false
    $logo.Add_Paint({
      param($sender, $e)
      $e.Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $rect = New-Object System.Drawing.Rectangle(1, 1, ($sender.Width - 2), ($sender.Height - 2))
      $d = 18
      $path = New-Object System.Drawing.Drawing2D.GraphicsPath
      $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
      $path.AddArc(($rect.Right - $d), $rect.Y, $d, $d, 270, 90)
      $path.AddArc(($rect.Right - $d), ($rect.Bottom - $d), $d, $d, 0, 90)
      $path.AddArc($rect.X, ($rect.Bottom - $d), $d, $d, 90, 90)
      $path.CloseFigure()
      $e.Graphics.SetClip($path)
      $target = New-Object System.Drawing.Rectangle(1, 1, ($sender.Width - 2), ($sender.Height - 2))
      $e.Graphics.DrawImage($sender.Image, $target)
      $e.Graphics.ResetClip()
      $pen = New-Object System.Drawing.Pen($script:logoBorder, 2)
      $e.Graphics.DrawPath($pen, $path)
      $pen.Dispose()
      $path.Dispose()
    })
    $form.Controls.Add($logo)
    $titleX = 76
  } catch {
    $titleX = 24
  }
} else {
  $titleX = 24
}

$title = New-Label $form 'TeleCode' $titleX 15 300 40
$title.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 20)
$title.TextAlign = 'MiddleLeft'

$versionLabel = New-Label $form ('v' + $Version) 480 26 96 18
$versionLabel.TextAlign = 'MiddleRight'
$versionLabel.ForeColor = $script:muted

# The status shares the header row with the logo and the app name. All three
# are centred on the same optical line (y = 36): the 40 px logo starts at
# y = 16, the title's cap height is centred by its 40 px label at y = 14, and
# the dot is painted in code so its centre is exact instead of depending on
# glyph metrics. Keeping the title fixed-size (never AutoSize) preserves the
# shared centre line at any DPI.
$script:dotColor = $script:amber
$dot = New-Object System.Windows.Forms.Panel
$dot.Location = New-Object System.Drawing.Point(0, 14)
$dot.Size = New-Object System.Drawing.Size(12, 40)
$dot.BackColor = $script:bg
$dot.TabStop = $false
$dot.Add_Paint({
  param($sender, $e)
  $e.Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $brush = New-Object System.Drawing.SolidBrush($script:dotColor)
  $e.Graphics.FillEllipse($brush, 2, 17.5, 8, 8)
  $brush.Dispose()
})
$form.Controls.Add($dot)

$stateText = New-Label $form 'Starting' 0 17 160 40
$stateText.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 10)
$stateText.TextAlign = 'MiddleLeft'

$titleWidth = [System.Windows.Forms.TextRenderer]::MeasureText('TeleCode', $title.Font, (New-Object System.Drawing.Size(1000, 40)), [System.Windows.Forms.TextFormatFlags]::NoPadding).Width
$title.Width = $titleWidth + 8
$dot.Left = $title.Left + $titleWidth + 16
$stateText.Left = $dot.Right + 4

$activity = New-Label $form '' 24 68 552 20
# Progress lines carry emoji from the bridge ("🔧 npm test …", "🧠 Thinking…").
# Segoe UI has no glyphs for most of them and WinForms does not do the GDI font
# fallback, so they rendered as tofu boxes; Segoe UI Emoji draws them as clean
# monochrome symbols while keeping the rest of the line readable.
$activity.Font = New-Object System.Drawing.Font('Segoe UI Emoji', 9)
$activity.TextAlign = 'MiddleLeft'
$activity.ForeColor = $script:muted

# Status card -------------------------------------------------------------
$card = New-Card 24 96 552 156

function New-InfoLabel([string]$text, [int]$x, [int]$y, [int]$w, [int]$h, [System.Drawing.Font]$font = $null) {
  $label = New-Label $card $text $x $y $w $h
  $label.AutoEllipsis = $true
  if ($font) { $label.Font = $font }
  return $label
}

New-InfoLabel 'WORKSPACE' 16 12 300 16
$workspaceValue = New-InfoLabel '-' 16 30 516 22

New-InfoLabel 'MODEL' 16 62 300 16
$modelValue = New-InfoLabel '-' 16 80 330 22

New-InfoLabel 'QUEUE' 380 62 156 16
$queueValue = New-InfoLabel '-' 380 80 156 22

New-InfoLabel 'BOT' 16 110 300 16
$botValue = New-InfoLabel '-' 16 128 300 22

New-InfoLabel 'UPTIME' 380 110 156 16
$uptimeValue = New-InfoLabel '-' 380 128 156 22

foreach ($caption in @('WORKSPACE','MODEL','QUEUE','BOT','UPTIME')) {
  $found = $card.Controls | Where-Object { $_.Text -eq $caption }
  if ($found) { $found.ForeColor = $script:muted; $found.Font = New-Object System.Drawing.Font('Segoe UI', 7.5) }
}

# Quick actions -----------------------------------------------------------
$quickTitle = New-Label $form 'Quick actions' 24 268 300 18
$quickTitle.ForeColor = $script:muted
$quickTitle.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 9)

$openPanel = New-Button $form 'Open web panel' 24 290 268 38
$openWorkspace = New-Button $form 'Open workspace' 308 290 268 38
$openData = New-Button $form 'Open data folder' 24 336 268 38
$openLog = New-Button $form 'View log' 308 336 268 38

# Maintenance -------------------------------------------------------------
$maintTitle = New-Label $form 'Maintenance' 24 392 300 18
$maintTitle.ForeColor = $script:muted
$maintTitle.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 9)

$clearChat = New-Button $form 'Clear chat history' 24 414 268 38
$clearUploads = New-Button $form 'Clear uploads' 308 414 268 38
$newSession = New-Button $form 'Start a new session' 24 460 268 38
$changeToken = New-Button $form 'Change bot token' 308 460 268 38
$restart = New-Button $form 'Restart TeleCode' 24 506 268 38
$resetAll = New-Button $form 'Reset all data' 308 506 268 38 $true

# Footer ------------------------------------------------------------------
$toast = New-Label $form '' 24 560 552 20
$toast.ForeColor = $script:muted

$stop = New-Button $form 'Stop TeleCode' 24 588 150 34 $true

$creditPanel = New-Object System.Windows.Forms.FlowLayoutPanel
$creditPanel.Location = New-Object System.Drawing.Point(188, 594)
$creditPanel.AutoSize = $true
$creditPanel.AutoSizeMode = [System.Windows.Forms.AutoSizeMode]::GrowAndShrink
$creditPanel.WrapContents = $false
$creditPanel.BackColor = [System.Drawing.Color]::Transparent
$creditPanel.Margin = New-Object System.Windows.Forms.Padding(0)
$form.Controls.Add($creditPanel)

$creditPrefix = New-Object System.Windows.Forms.Label
$creditPrefix.Text = 'TeleCode made with'
$creditPrefix.AutoSize = $true
$creditPrefix.ForeColor = $script:muted
$creditPrefix.Margin = New-Object System.Windows.Forms.Padding(0, 4, 4, 0)
$creditPanel.Controls.Add($creditPrefix)

$creditHeart = New-Object System.Windows.Forms.Label
$creditHeart.Text = [char]::ConvertFromUtf32(0x1F49A)
$creditHeart.AutoSize = $true
$creditHeart.ForeColor = $script:green
try { $creditHeart.Font = New-Object System.Drawing.Font('Segoe UI Emoji', 9) } catch { }
$creditHeart.Margin = New-Object System.Windows.Forms.Padding(0, 4, 4, 0)
$creditPanel.Controls.Add($creditHeart)

$creditBy = New-Object System.Windows.Forms.Label
$creditBy.Text = 'by'
$creditBy.AutoSize = $true
$creditBy.ForeColor = $script:muted
$creditBy.Margin = New-Object System.Windows.Forms.Padding(0, 4, 4, 0)
$creditPanel.Controls.Add($creditBy)

$credit = New-Object System.Windows.Forms.LinkLabel
$credit.Text = 'gilgeekify programming'
$credit.AutoSize = $true
$credit.LinkArea = New-Object System.Windows.Forms.LinkArea(0, 22)
$credit.LinkColor = $script:brand
$credit.ActiveLinkColor = $script:brandHover
$credit.VisitedLinkColor = $script:brand
$credit.ForeColor = $script:muted
$credit.Margin = New-Object System.Windows.Forms.Padding(0, 4, 0, 0)
$creditPanel.Controls.Add($credit)
$credit.Add_LinkClicked({ Start-Process 'https://www.youtube.com/@gilgeekify' })

$footerHint = New-Label $form 'Closing this window keeps TeleCode running in the tray.' 24 638 552 18
$footerHint.ForeColor = $script:muted
$footerHint.TextAlign = 'MiddleCenter'

function Set-Toast([string]$text, [bool]$bad = $false) {
  $toast.Text = $text
  $toast.ForeColor = if ($bad) { $script:red } else { $script:muted }
}

function Show-Panel {
  [void][TeleCodePanelWindow]::ShowWindow($form.Handle, 5)
  [void][TeleCodePanelWindow]::SetForegroundWindow($form.Handle)
  $form.Activate()
}

function Send-PanelRequest([string]$action) {
  if ($script:orphaned) {
    if ($action -eq 'quit') {
      $script:reallyClose = $true
      $form.Close()
      return
    }
    if ($action -eq 'restart' -or $action -eq 'changeToken' -or $action -eq 'resetAll') {
      if ($ExePath -and (Test-Path -LiteralPath $ExePath)) {
        $launchArgs = @()
        if ($action -eq 'changeToken') { $launchArgs = @('-setup') }
        elseif ($action -eq 'resetAll') { $launchArgs = @('-reset') }
        Start-Process -FilePath $ExePath -ArgumentList $launchArgs -WorkingDirectory (Split-Path -LiteralPath $ExePath)
        $script:reallyClose = $true
        $form.Close()
        return
      }
    }
    Set-Toast 'TeleCode is not running. Use Restart TeleCode.' $true
    return
  }
  $script:pendingId = [guid]::NewGuid().ToString('N')
  $script:pendingAction = $action
  $payload = [ordered]@{
    id = $script:pendingId
    action = $action
    at = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json -Compress
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($RequestFile, $payload, $utf8)
  if ($action -eq 'quit') {
    Set-Toast 'Stopping TeleCode...'
  } elseif ($action -eq 'restart' -or $action -eq 'changeToken' -or $action -eq 'resetAll') {
    Set-Toast 'Restarting TeleCode...'
  } else {
    Set-Toast 'Working...'
  }
}

function Confirm-Action([string]$heading, [string]$message, [string]$confirmText) {
  $dlg = New-Object System.Windows.Forms.Form
  $dlg.Text = 'TeleCode'
  $dlg.ClientSize = New-Object System.Drawing.Size(500, 232)
  $dlg.StartPosition = 'CenterParent'
  $dlg.FormBorderStyle = 'FixedDialog'
  $dlg.MaximizeBox = $false
  $dlg.MinimizeBox = $false
  $dlg.TopMost = $true
  $dlg.Font = New-Object System.Drawing.Font('Segoe UI', 9)
  $dlg.BackColor = $script:bg
  $dlg.ForeColor = $script:text
  $dlg.ShowInTaskbar = $false

  $h = New-Label $dlg $heading 22 18 456 26
  $h.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 12)

  $m = New-Label $dlg $message 22 52 456 92
  $m.ForeColor = $script:muted
  $m.AutoSize = $true
  $m.MaximumSize = New-Object System.Drawing.Size(456, 0)

  # Size the buttons to their labels; a fixed width used to wrap and clip
  # longer actions such as "Reset everything".
  $ok = New-Button $dlg $confirmText 0 0 120 32 $true
  $ok.Width = [Math]::Max(120, [System.Windows.Forms.TextRenderer]::MeasureText($confirmText, $ok.Font).Width + 36)
  $cancel = New-Button $dlg 'Cancel' 0 0 90 32
  $cancel.Width = [Math]::Max(90, [System.Windows.Forms.TextRenderer]::MeasureText('Cancel', $cancel.Font).Width + 36)
  $buttonsY = [Math]::Max(166, $m.Bottom + 22)
  $cancel.Left = $dlg.ClientSize.Width - 22 - $cancel.Width
  $ok.Left = $cancel.Left - 10 - $ok.Width
  $ok.Top = $buttonsY
  $cancel.Top = $buttonsY
  $dlg.ClientSize = New-Object System.Drawing.Size($dlg.ClientSize.Width, ($buttonsY + 32 + 20))
  $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $dlg.CancelButton = $cancel

  $script:confirmResult = $false
  $script:confirmDialog = $dlg
  $ok.Add_Click({
    $script:confirmResult = $true
    $script:confirmDialog.Close()
  })

  $dlg.Add_Shown({
    [void][TeleCodePanelWindow]::ShowWindow($script:confirmDialog.Handle, 5)
    [void][TeleCodePanelWindow]::SetForegroundWindow($script:confirmDialog.Handle)
    Set-DarkTitle $script:confirmDialog.Handle
  })

  $null = $dlg.Handle
  Set-DarkTitle $dlg.Handle
  [void]$dlg.ShowDialog($form)
  $result = $script:confirmResult
  $dlg.Dispose()
  return $result
}

function Update-Status($s) {
  $online = [bool]$s.online
  $label = [string]$s.label
  if ($online) {
    $script:dotColor = $script:green
    if (-not $label) { $label = 'Online' }
  } elseif ($label -eq 'Starting' -or $label -eq 'Starting...') {
    $script:dotColor = $script:amber
  } else {
    $script:dotColor = $script:red
  }
  $dot.Invalidate()
  if (-not $label) { $label = if ($online) { 'Online' } else { 'Offline' } }
  $stateText.Text = $label
  $activity.Text = [string]$s.activity
  $workspaceValue.Text = [string]$s.workspace
  $modelValue.Text = [string]$s.model
  $queueValue.Text = [string]$s.queue
  $botValue.Text = [string]$s.bot
  $uptimeValue.Text = [string]$s.uptime
  if ($s.pending -and [int]$s.pending -gt 0) {
    $queueValue.Text = [string]$s.pending + ' queued'
  }
}

# Buttons -----------------------------------------------------------------
$openPanel.Add_Click({ Send-PanelRequest 'openPanel' })
$openWorkspace.Add_Click({ Send-PanelRequest 'openWorkspace' })
$openData.Add_Click({ Send-PanelRequest 'openData' })
$openLog.Add_Click({ Send-PanelRequest 'openLog' })

$clearChat.Add_Click({
  if (Confirm-Action 'Clear chat history?' 'This removes every message from the web panel and the local transcript. Uploaded files stay on disk.' 'Clear history') {
    Send-PanelRequest 'clearChat'
  }
})
$clearUploads.Add_Click({
  if (Confirm-Action 'Clear uploads?' 'This deletes the files Telegram sent to TeleCode. The chat history stays.' 'Delete files') {
    Send-PanelRequest 'clearUploads'
  }
})
$newSession.Add_Click({ Send-PanelRequest 'newSession' })
$changeToken.Add_Click({
  if (Confirm-Action 'Change the bot token?' 'TeleCode stops, opens the setup dialog with your current values, and starts again when you save.' 'Open setup') {
    Send-PanelRequest 'changeToken'
  }
})
$restart.Add_Click({
  if (Confirm-Action 'Restart TeleCode?' 'The bridge stops and starts again. Queued messages are kept.' 'Restart') {
    Send-PanelRequest 'restart'
  }
})
$resetAll.Add_Click({
  if (Confirm-Action 'Reset all TeleCode data?' 'This deletes the bot token, settings, session, queue, chat history and uploads. The TeleCode folder is removed when it is empty, and setup runs again from scratch.' 'Reset everything') {
    Send-PanelRequest 'resetAll'
  }
})
$stop.Add_Click({
  if (Confirm-Action 'Stop TeleCode?' 'The Telegram bridge goes offline until you start TeleCode again.' 'Stop') {
    Send-PanelRequest 'quit'
  }
})

# Tray --------------------------------------------------------------------
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Text = 'TeleCode'
$notify.Visible = $true
if ($form.Icon) { $notify.Icon = $form.Icon }

$trayMenu = New-Object System.Windows.Forms.ContextMenuStrip
$trayOpen = $trayMenu.Items.Add('Open TeleCode')
$trayData = $trayMenu.Items.Add('Open data folder')
$trayStop = $trayMenu.Items.Add('Stop TeleCode')
$notify.ContextMenuStrip = $trayMenu

$trayOpen.Add_Click({ Show-Panel })
$trayData.Add_Click({ Send-PanelRequest 'openData' })
$trayStop.Add_Click({ Send-PanelRequest 'quit' })
$notify.Add_DoubleClick({ Show-Panel })
$notify.Add_MouseClick({
  param($sender, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Show-Panel }
})

$form.Add_Shown({
  Show-Panel
  Set-DarkTitle $form.Handle
  # The launcher hides PowerShell's console window; make sure this form is up.
  [void][TeleCodePanelWindow]::ShowWindow($form.Handle, 5)
})

$form.Add_FormClosing({
  param($sender, $e)
  if (-not $script:reallyClose) {
    $e.Cancel = $true
    $form.Hide()
    try {
      $notify.ShowBalloonTip(2500, 'TeleCode is still running', 'Double-click the tray icon to reopen this window.', [System.Windows.Forms.ToolTipIcon]::Info)
    } catch { }
  }
})

# Status polling ----------------------------------------------------------
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1100
$timer.Add_Tick({
  try {
    if (Test-Path -LiteralPath $StatusFile) {
      $raw = [IO.File]::ReadAllText($StatusFile, [Text.Encoding]::UTF8)
      if ($raw.Trim()) {
        $s = $raw | ConvertFrom-Json
        $script:lastStatusAt = Get-Date
        $script:orphaned = $false
        Update-Status $s
      }
    }
  } catch { }

  if ($script:lastStatusAt -ne $null) {
    $idle = (New-TimeSpan -Start $script:lastStatusAt -End (Get-Date)).TotalSeconds
    if ($idle -gt 9 -and -not $script:orphaned) {
      $script:orphaned = $true
      $script:dotColor = $script:red
      $dot.Invalidate()
      $stateText.Text = 'Stopped'
      $activity.Text = 'The bridge is not responding'
      $uptimeValue.Text = '-'
      $queueValue.Text = '-'
      Set-Toast 'TeleCode stopped unexpectedly. Use Restart TeleCode.'
    }
  }

  if (Test-Path -LiteralPath $ShowFile) {
    try { Remove-Item -LiteralPath $ShowFile -Force -ErrorAction SilentlyContinue } catch { }
    $script:lastFocus = [DateTime]::UtcNow.Ticks
    Show-Panel
  }

  if (Test-Path -LiteralPath $ReplyFile) {
    try {
      $raw = [IO.File]::ReadAllText($ReplyFile, [Text.Encoding]::UTF8)
      Remove-Item -LiteralPath $ReplyFile -Force -ErrorAction SilentlyContinue
      if ($raw.Trim()) {
        $reply = $raw | ConvertFrom-Json
        if ([string]$reply.id -eq $script:pendingId) {
          $script:pendingId = ''
          $script:pendingAction = ''
          $message = [string]$reply.message
          if (-not $message) {
            $message = if ($reply.ok) { 'Done.' } else { 'That action failed.' }
          }
          Set-Toast $message (-not [bool]$reply.ok)
        }
      }
    } catch { }
  }
})
$timer.Start()

# Create the handle while the form is still hidden and paint the title bar dark
# before the first frame, so the window never flashes a white caption.
$null = $form.Handle
Set-DarkTitle $form.Handle
try {
  [System.Windows.Forms.Application]::Run($form)
} catch {
  exit 1
}
$notify.Visible = $false
$notify.Dispose()
exit 0
`;

let controller = null;
let handlers = {};
let latestStatus = {};
let lastOptions = null;
let stopped = false;

function panelDir(stateDir) {
  return path.join(stateDir, 'panel');
}

async function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value), 'utf8');
  try {
    await fs.rename(temporary, file);
  } catch {
    await fs.rm(file, { force: true }).catch(() => {});
    await fs.rename(temporary, file);
  }
}

/** Replace or extend the action table used by the panel buttons. */
export function setPanelHandlers(next) {
  handlers = { ...handlers, ...next };
}

/** True when the native panel is open (or opening). */
export function isPanelRunning() {
  return Boolean(controller);
}

/**
 * Reopen the dashboard after an unexpected PowerShell exit (killed process,
 * crashed window). The bridge calls this on a timer, so the app is never left
 * headless while it keeps polling Telegram.
 */
export async function ensureControlPanel() {
  if (stopped || controller || !lastOptions) return;
  await startControlPanel(lastOptions).catch(() => {});
}

/** Push a new state snapshot to the panel. Safe to call before it starts. */
export function updatePanelStatus(patch) {
  latestStatus = { ...latestStatus, ...patch, updatedAt: new Date().toISOString() };
  if (!controller) return;
  const { statusFile } = controller;
  void writeJson(statusFile, latestStatus).catch(() => {});
}

/** Bring the running window to the front (used by a second launch). */
export async function focusControlPanel(stateDir) {
  const dir = panelDir(stateDir);
  if (!fss.existsSync(path.join(dir, 'status.json'))) return false;
  try {
    await fs.writeFile(path.join(dir, 'show'), String(Date.now()), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function handleRequest(request) {
  const handler = handlers[request.action];
  if (!handler) {
    return { ok: false, message: `Unknown action: ${request.action}` };
  }
  try {
    const result = await handler(request.args ?? {});
    return {
      ok: result?.ok !== false,
      message: String(result?.message ?? ''),
    };
  } catch (error) {
    return { ok: false, message: error?.message || 'The action failed.' };
  }
}

/**
 * Start the dashboard. Returns null outside Windows or when it is already
 * running. The caller does not need to await the window: the bridge keeps
 * running in this process while PowerShell only draws the UI.
 */
export async function startControlPanel({ appRoot, stateDir, version, iconSource }) {
  if (process.platform !== 'win32' || controller) return controller;

  lastOptions = { appRoot, stateDir, version, iconSource };
  stopped = false;
  const dir = panelDir(stateDir);
  const statusFile = path.join(dir, 'status.json');
  const requestFile = path.join(dir, 'request.json');
  const replyFile = path.join(dir, 'reply.json');
  const showFile = path.join(dir, 'show');
  const scriptFile = path.join(dir, 'panel.ps1');
  const logoFile = path.join(dir, 'logo.png');

  await fs.mkdir(dir, { recursive: true });
  await Promise.all([
    fs.rm(requestFile, { force: true }).catch(() => {}),
    fs.rm(replyFile, { force: true }).catch(() => {}),
    fs.rm(showFile, { force: true }).catch(() => {}),
    fs.writeFile(logoFile, Buffer.from(LOGO_PNG_BASE64, 'base64')).catch(() => {}),
  ]);
  await fs.writeFile(scriptFile, POWERSHELL_PANEL, 'utf8');
  latestStatus = {
    ...latestStatus,
    ...(latestStatus.label
      ? {}
      : { online: false, label: 'Starting', activity: 'Starting the bridge...' }),
    workspace: latestStatus.workspace || appRoot,
    model: latestStatus.model || '-',
    queue: latestStatus.queue || '-',
    uptime: latestStatus.uptime || '-',
    bot: latestStatus.bot || '-',
    version,
    updatedAt: new Date().toISOString(),
  };
  await writeJson(statusFile, latestStatus).catch(() => {});

  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptFile,
      '-StatusFile',
      statusFile,
      '-RequestFile',
      requestFile,
      '-ReplyFile',
      replyFile,
      '-ShowFile',
      showFile,
      '-IconSource',
      iconSource || '',
      '-LogoPath',
      logoFile,
      '-Version',
      version || '',
      '-ExePath',
      isSea() ? process.execPath : '',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );

  const pollTimer = setInterval(async () => {
    let raw;
    try {
      raw = await fs.readFile(requestFile, 'utf8');
    } catch {
      return;
    }
    await fs.rm(requestFile, { force: true }).catch(() => {});
    let request;
    try {
      request = JSON.parse(raw);
    } catch {
      return;
    }
    if (!request?.id || !request?.action) return;
    const result = await handleRequest(request);
    await writeJson(replyFile, { id: request.id, ...result }).catch(() => {});
  }, 350);

  const current = {
    child,
    dir,
    statusFile,
    requestFile,
    replyFile,
    showFile,
    pollTimer,
  };
  controller = current;

  child.on('exit', () => {
    if (!controller || controller.child !== child) return;
    clearInterval(pollTimer);
    controller = null;
  });
  child.on('error', () => {
    if (!controller || controller.child !== child) return;
    clearInterval(pollTimer);
    controller = null;
  });

  return current;
}

/** Stop the PowerShell window (the bridge is shutting down). */
export async function closeControlPanel() {
  stopped = true;
  if (!controller) return;
  const current = controller;
  controller = null;
  clearInterval(current.pollTimer);
  try {
    current.child.kill();
  } catch {
    // Already gone.
  }
}

function sourceEntryPoint() {
  return fileURLToPath(new URL('./standalone.js', import.meta.url));
}

/**
 * Start a fresh TeleCode process after this one exits. The child waits for the
 * current pid (TELECODE_WAIT_PID) so it never meets the old lock or .env.
 */
export function relaunchTeleCode({ appRoot, setup = false, reset = false }) {
  const args = [];
  if (!isSea()) args.push(sourceEntryPoint());
  if (reset) args.push('--reset');
  if (setup && !reset) args.push('--setup');
  const child = spawn(process.execPath, args, {
    // Keep the old process out of the data folder: a reset can then delete it.
    cwd: path.dirname(appRoot),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      TELEGRAM_APP_ROOT: appRoot,
      TELECODE_WAIT_PID: String(process.pid),
    },
  });
  child.unref();
  return child.pid ?? null;
}

/** True when a data reset can be applied (used by the launcher). */
export function panelPaths(stateDir) {
  const dir = panelDir(stateDir);
  return {
    dir,
    statusFile: path.join(dir, 'status.json'),
    requestFile: path.join(dir, 'request.json'),
    replyFile: path.join(dir, 'reply.json'),
    showFile: path.join(dir, 'show'),
  };
}

// Keep a synchronous existence check for the launcher without importing fs twice.
export function panelFilesExist(stateDir) {
  return fss.existsSync(panelDir(stateDir));
}
