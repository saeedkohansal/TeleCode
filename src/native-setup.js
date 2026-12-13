import { spawnSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { StateStore } from './state.js';
import { formatEnvValue } from './config.js';

/**
 * The first-run wizard for the portable executable. It is a real WinForms
 * dialog (no browser) so the .exe never depends on a web page being reachable.
 *
 * The bot token is passed through temporary JSON files, never through the
 * command line, and the temporary folder is removed on every exit path.
 */
const POWERSHELL_UI = String.raw`param(
  [Parameter(Mandatory=$true)][string]$OutFile,
  [string]$InitialFile = '',
  [string]$IconSource = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TeleCodeWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}
"@
# WinForms paints a checkbox glyph after the Paint event, so recoloring one is
# unreliable. This control draws the box, the check mark and the label itself,
# which keeps the white box, the gap before the text and the accent check.
Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
public class TeleCodeCheckBox : CheckBox {
  public Color BoxFill = Color.White;
  public Color BoxBorder = Color.FromArgb(42, 57, 76);
  public Color CheckFill = Color.FromArgb(47, 129, 247);
  public Color CheckMark = Color.White;
  public int Gap = 6;
  public TeleCodeCheckBox() {
    SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.SupportsTransparentBackColor, true);
  }
  protected override void OnPaint(PaintEventArgs e) {
    Graphics g = e.Graphics;
    Color back = Parent != null ? Parent.BackColor : BackColor;
    g.SmoothingMode = SmoothingMode.None;
    using (SolidBrush bg = new SolidBrush(back)) g.FillRectangle(bg, ClientRectangle);
    int size = 15;
    int top = (Height - size) / 2;
    Rectangle box = new Rectangle(0, top, size, size);
    using (SolidBrush fill = new SolidBrush(Checked ? CheckFill : BoxFill)) g.FillRectangle(fill, box);
    if (!Checked) {
      using (Pen border = new Pen(BoxBorder)) g.DrawRectangle(border, box.X, box.Y, box.Width - 1, box.Height - 1);
    }
    if (Checked) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      using (Pen mark = new Pen(CheckMark, 2f)) {
        mark.StartCap = LineCap.Round;
        mark.EndCap = LineCap.Round;
        mark.LineJoin = LineJoin.Round;
        g.DrawLines(mark, new PointF[] {
          new PointF(box.Left + 3.2f, box.Top + 7.6f),
          new PointF(box.Left + 6.2f, box.Top + 10.8f),
          new PointF(box.Left + 11.6f, box.Top + 4.6f)
        });
      }
    }
    Rectangle textRect = new Rectangle(box.Right + Gap, 0, Math.Max(0, Width - box.Right - Gap), Height);
    TextRenderer.DrawText(g, Text, Font, textRect, Enabled ? ForeColor : SystemColors.GrayText, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
    if (Focused) ControlPaint.DrawFocusRectangle(g, Rectangle.Inflate(textRect, -1, -1), ForeColor, back);
  }
}
"@ -ReferencedAssemblies @(
  [System.Windows.Forms.Form].Assembly.Location,
  [System.Drawing.Bitmap].Assembly.Location
)
[System.Windows.Forms.Application]::EnableVisualStyles()
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$init = $null
if ($InitialFile -and (Test-Path -LiteralPath $InitialFile)) {
  try {
    $raw = [IO.File]::ReadAllText($InitialFile, [Text.Encoding]::UTF8)
    $init = $raw | ConvertFrom-Json
  } catch { $init = $null }
}

$script:detectedUpdateId = 0
$script:botUsername = ''
$script:detecting = $false
$script:saving = $false

$form = New-Object System.Windows.Forms.Form
$form.Text = 'TeleCode setup'
$form.ClientSize = New-Object System.Drawing.Size(620, 486)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)

# Dark palette shared by the setup dialog and the error dialog.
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

$form.BackColor = $script:bg
$form.ForeColor = $script:text

function Set-DarkTitle([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return }
  $dark = 1
  $result = [TeleCodeWindow]::DwmSetWindowAttribute($handle, 20, [ref]$dark, 4)
  if ($result -ne 0) {
    try { [void][TeleCodeWindow]::DwmSetWindowAttribute($handle, 19, [ref]$dark, 4) } catch { }
  }
  [void][TeleCodeWindow]::SetWindowPos($handle, [IntPtr]::Zero, 0, 0, 0, 0, 0x0037)
}

function Set-DarkControl($control) {
  $control.BackColor = $script:input
  $control.ForeColor = $script:text
}

function Set-DarkButton($button, [bool]$primary = $false) {
  $button.FlatStyle = 'Flat'
  $button.UseVisualStyleBackColor = $false
  $button.FlatAppearance.BorderSize = 1
  if ($primary) {
    $button.BackColor = $script:accent
    $button.ForeColor = [System.Drawing.Color]::White
    $button.FlatAppearance.BorderColor = $script:accent
    $button.FlatAppearance.MouseOverBackColor = $script:accentHover
  } else {
    $button.BackColor = $script:panel
    $button.ForeColor = $script:text
    $button.FlatAppearance.BorderColor = $script:border
    $button.FlatAppearance.MouseOverBackColor = [System.Drawing.Color]::FromArgb(30, 41, 56)
  }
  $button.FlatAppearance.MouseDownBackColor = [System.Drawing.Color]::FromArgb(38, 52, 72)
  $button.Cursor = [System.Windows.Forms.Cursors]::Hand
}

# WinForms draws a near-black check mark on a dark background with the Flat
# style, and the Flat glyph also leaves a light 1px edge before the label.
# The standard themed checkbox paints a white box with a visible check, a
# native gap before the text and no stray border, so let Windows draw it.
function Add-DarkCheckBox($checkbox) {
  $checkbox.FlatStyle = 'Flat'
  $checkbox.BackColor = [System.Drawing.Color]::Transparent
  $checkbox.ForeColor = $script:text
  $checkbox.BoxFill = [System.Drawing.Color]::White
  $checkbox.BoxBorder = $script:border
  $checkbox.CheckFill = $script:accent
  $checkbox.CheckMark = [System.Drawing.Color]::White
  $checkbox.Gap = 6
  return $checkbox
}

if ($IconSource -and (Test-Path -LiteralPath $IconSource)) {
  try { $form.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($IconSource) } catch { }
}

function New-Label([string]$text, [int]$x, [int]$y, [int]$w, [int]$h) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $text
  $label.Location = New-Object System.Drawing.Point($x, $y)
  $label.Size = New-Object System.Drawing.Size($w, $h)
  $label.ForeColor = $script:text
  $label.BackColor = [System.Drawing.Color]::Transparent
  $form.Controls.Add($label)
  return $label
}


$title = New-Label 'Connect Telegram to OpenCode' 20 16 560 24
$title.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 14)
$title.ForeColor = $script:text

$subtitle = New-Label 'This dialog writes .env inside the TeleCode folder next to the exe. Nothing leaves this PC except Telegram calls.' 20 44 570 32
$subtitle.ForeColor = $script:muted

$tokenLabel = New-Label 'Bot token' 20 78 200 18
$tokenBox = New-Object System.Windows.Forms.TextBox
$tokenBox.Location = New-Object System.Drawing.Point(20, 98)
$tokenBox.Size = New-Object System.Drawing.Size(470, 24)
$tokenBox.UseSystemPasswordChar = $true
Set-DarkControl $tokenBox
$tokenBox.BorderStyle = 'FixedSingle'
$form.Controls.Add($tokenBox)

$showToken = New-Object TeleCodeCheckBox
$showToken.Text = 'Show'
$showToken.Location = New-Object System.Drawing.Point(502, 100)
$showToken.Size = New-Object System.Drawing.Size(70, 22)
Add-DarkCheckBox $showToken | Out-Null
$form.Controls.Add($showToken)

$botFather = New-Object System.Windows.Forms.LinkLabel
$botFather.Text = 'Create a bot with @BotFather and paste its token here.'
$botFather.Location = New-Object System.Drawing.Point(20, 126)
$botFather.Size = New-Object System.Drawing.Size(360, 18)
$botFather.LinkArea = New-Object System.Windows.Forms.LinkArea(18, 10)
$botFather.LinkColor = $script:accent
$botFather.ActiveLinkColor = $script:accentHover
$botFather.VisitedLinkColor = $script:accent
$botFather.ForeColor = $script:muted
$form.Controls.Add($botFather)

$userLabel = New-Label 'Your Telegram user ID (the only account allowed to use the bot)' 20 154 500 18
$userBox = New-Object System.Windows.Forms.TextBox
$userBox.Location = New-Object System.Drawing.Point(20, 174)
$userBox.Size = New-Object System.Drawing.Size(220, 24)
Set-DarkControl $userBox
$userBox.BorderStyle = 'FixedSingle'
$form.Controls.Add($userBox)

$workspaceLabel = New-Label 'OpenCode workspace' 20 208 300 18
$workspaceBox = New-Object System.Windows.Forms.TextBox
$workspaceBox.Location = New-Object System.Drawing.Point(20, 228)
$workspaceBox.Size = New-Object System.Drawing.Size(470, 24)
Set-DarkControl $workspaceBox
$workspaceBox.BorderStyle = 'FixedSingle'
$form.Controls.Add($workspaceBox)

$browse = New-Object System.Windows.Forms.Button
$browse.Text = 'Browse...'
$browse.Location = New-Object System.Drawing.Point(500, 227)
$browse.Size = New-Object System.Drawing.Size(90, 26)
Set-DarkButton $browse
$form.Controls.Add($browse)

$autoApprove = New-Object TeleCodeCheckBox
$autoApprove.Text = 'Auto-approve tools (recommended for remote use)'
$autoApprove.Location = New-Object System.Drawing.Point(20, 264)
$autoApprove.Size = New-Object System.Drawing.Size(400, 22)
Add-DarkCheckBox $autoApprove | Out-Null
$form.Controls.Add($autoApprove)

$status = New-Label '' 20 296 570 44
$status.ForeColor = $script:muted

$detect = New-Object System.Windows.Forms.Button
$detect.Text = 'Detect from Telegram'
$detect.Location = New-Object System.Drawing.Point(20, 356)
$detect.Size = New-Object System.Drawing.Size(160, 32)
Set-DarkButton $detect
$form.Controls.Add($detect)

$save = New-Object System.Windows.Forms.Button
$save.Text = 'Save and start'
$save.Location = New-Object System.Drawing.Point(360, 356)
$save.Size = New-Object System.Drawing.Size(120, 32)
Set-DarkButton $save $true
$form.Controls.Add($save)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.Location = New-Object System.Drawing.Point(490, 356)
$cancel.Size = New-Object System.Drawing.Size(100, 32)
Set-DarkButton $cancel
$form.Controls.Add($cancel)

$hint = New-Label 'Tip: send /start to your bot, then click Detect to fill your user ID automatically.' 20 404 570 18
$hint.ForeColor = $script:muted

# "TeleCode made with <green heart> by gilgeekify programming".
# Build the heart from its code point so the PowerShell script stays ASCII
# (Windows PowerShell reads BOM-less UTF-8 as ANSI).
$creditPanel = New-Object System.Windows.Forms.FlowLayoutPanel
$creditPanel.Location = New-Object System.Drawing.Point(20, 434)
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
$creditPrefix.Margin = New-Object System.Windows.Forms.Padding(0, 0, 4, 0)
$creditPanel.Controls.Add($creditPrefix)

$creditHeart = New-Object System.Windows.Forms.Label
$creditHeart.Text = [char]::ConvertFromUtf32(0x1F49A)
$creditHeart.AutoSize = $true
$creditHeart.ForeColor = [System.Drawing.Color]::FromArgb(63, 185, 80)
try { $creditHeart.Font = New-Object System.Drawing.Font('Segoe UI Emoji', 9) } catch { }
$creditHeart.Margin = New-Object System.Windows.Forms.Padding(0, 0, 4, 0)
$creditPanel.Controls.Add($creditHeart)

$creditBy = New-Object System.Windows.Forms.Label
$creditBy.Text = 'by'
$creditBy.AutoSize = $true
$creditBy.ForeColor = $script:muted
$creditBy.Margin = New-Object System.Windows.Forms.Padding(0, 0, 4, 0)
$creditPanel.Controls.Add($creditBy)

$credit = New-Object System.Windows.Forms.LinkLabel
$credit.Text = 'gilgeekify programming'
$credit.AutoSize = $true
$credit.LinkArea = New-Object System.Windows.Forms.LinkArea(0, 22)
$credit.LinkColor = $script:brand
$credit.ActiveLinkColor = $script:brandHover
$credit.VisitedLinkColor = $script:brand
$credit.ForeColor = $script:muted
$credit.Margin = New-Object System.Windows.Forms.Padding(0)
$creditPanel.Controls.Add($credit)
$credit.Add_LinkClicked({
  Start-Process 'https://www.youtube.com/@gilgeekify'
})

$form.AcceptButton = $save
$form.CancelButton = $cancel

# The launcher starts PowerShell with a hidden window (windowsHide). That also
# hides the first WinForms window, so force it visible once ShowDialog is up.
$form.Add_Shown({
  [void][TeleCodeWindow]::ShowWindow($form.Handle, 5)
  [void][TeleCodeWindow]::SetForegroundWindow($form.Handle)
  Set-DarkTitle $form.Handle
})

function Set-Status([string]$text, [string]$kind) {
  $status.Text = $text
  if ($kind -eq 'error') {
    $status.ForeColor = [System.Drawing.Color]::FromArgb(255, 107, 107)
  } elseif ($kind -eq 'ok') {
    $status.ForeColor = [System.Drawing.Color]::FromArgb(67, 201, 119)
  } else {
    $status.ForeColor = $script:muted
  }
}

function Safe-Error($errorObject) {
  $message = $errorObject.Exception.Message
  $token = $tokenBox.Text.Trim()
  if ($token) { $message = $message.Replace($token, '***') }
  return $message
}

function Telegram-Api([string]$method) {
  $token = $tokenBox.Text.Trim()
  if (-not $token) { throw 'Enter the bot token first.' }
  $uri = 'https://api.telegram.org/bot' + $token + '/' + $method
  return Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 20 -UseBasicParsing
}

if ($init) {
  if ($init.botToken) { $tokenBox.Text = [string]$init.botToken }
  if ($init.userId) { $userBox.Text = [string]$init.userId }
  if ($init.workspace) { $workspaceBox.Text = [string]$init.workspace }
  if ($null -ne $init.autoApprove) { $autoApprove.Checked = [bool]$init.autoApprove }
}

if (-not $workspaceBox.Text) { $workspaceBox.Text = (Get-Location).Path }
if (-not $userBox.Text) { Set-Status 'Paste your bot token, or click Detect after sending /start to the bot.' 'info' }

$showToken.Add_CheckedChanged({
  $tokenBox.UseSystemPasswordChar = -not $showToken.Checked
})

$botFather.Add_LinkClicked({
  Start-Process 'https://t.me/BotFather'
})

$browse.Add_Click({
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = 'Choose the folder OpenCode should work in'
  $dialog.ShowNewFolderButton = $true
  if ($workspaceBox.Text -and (Test-Path -LiteralPath $workspaceBox.Text)) {
    $dialog.SelectedPath = $workspaceBox.Text
  }
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $workspaceBox.Text = $dialog.SelectedPath
  }
})

$detect.Add_Click({
  if ($script:detecting) { return }
  $script:detecting = $true
  # Keep the button enabled while it works: Windows draws disabled flat text
  # nearly black on the dark dialog, which makes the label unreadable.
  $detect.Text = 'Contacting Telegram...'
  $detect.ForeColor = [System.Drawing.Color]::Lime
  $detect.FlatAppearance.BorderColor = [System.Drawing.Color]::Lime
  $form.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
  Set-Status 'Contacting Telegram...' 'info'
  $form.Refresh()
  try {
    $me = Telegram-Api 'getMe'
    if (-not $me.ok) { throw 'Telegram rejected the token.' }
    $script:botUsername = [string]$me.result.username
    try { Telegram-Api 'deleteWebhook?drop_pending_updates=false' | Out-Null } catch { }
    $updates = Telegram-Api 'getUpdates?limit=100&timeout=0'
    $last = $null
    foreach ($update in $updates.result) {
      if ($update.message -and $update.message.chat -and $update.message.from) { $last = $update }
    }
    if ($last) {
      if ([string]$last.message.chat.type -ne 'private') {
        throw 'Open a private chat with the bot (not a group), send /start, then click Detect.'
      }
      $userId = [string]$last.message.from.id
      if ([string]$last.message.chat.id -ne $userId) {
        throw 'Telegram reported different chat and user ids. Send /start again from a private chat.'
      }
      $userBox.Text = $userId
      $script:detectedUpdateId = [int]$last.update_id
      $who = $last.message.from.username
      if (-not $who) { $who = $last.message.from.first_name }
      Set-Status ('Connected to @' + $script:botUsername + '. Detected ' + $who + ' (' + $userBox.Text + ').') 'ok'
    } else {
      Set-Status ('Connected to @' + $script:botUsername + ', but no message was found. Send /start to the bot, then click Detect again.') 'info'
    }
  } catch {
    Set-Status ('Could not detect: ' + (Safe-Error $_)) 'error'
  } finally {
    $script:detecting = $false
    $detect.Text = 'Detect from Telegram'
    $detect.ForeColor = $script:text
    $detect.FlatAppearance.BorderColor = $script:border
    $form.Cursor = [System.Windows.Forms.Cursors]::Default
  }
})

$save.Add_Click({
  if ($script:saving) { return }
  $script:saving = $true
  $save.Text = 'Saving...'
  $form.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
  Set-Status 'Checking the token...' 'info'
  $form.Refresh()
  try {
    $token = $tokenBox.Text.Trim()
    if ($token -notmatch '^\d{5,}:[A-Za-z0-9_-]{20,}$') {
      throw 'The bot token does not look like 123456789:AA...'
    }
    if ($userBox.Text.Trim() -notmatch '^-?\d+$') { throw 'User ID must be a number.' }
    $workspace = $workspaceBox.Text.Trim()
    if (-not $workspace -or -not (Test-Path -LiteralPath $workspace -PathType Container)) {
      throw 'The workspace folder does not exist.'
    }
    if (-not (Get-Command 'opencode' -ErrorAction SilentlyContinue)) {
      throw 'OpenCode CLI was not found in PATH. Install it from https://opencode.ai and try again.'
    }

    $me = Telegram-Api 'getMe'
    if (-not $me.ok) { throw 'Telegram rejected the token.' }
    if (-not $script:botUsername) { $script:botUsername = [string]$me.result.username }

    $result = [ordered]@{
      botToken = $token
      userId = $userBox.Text.Trim()
      workspace = (Resolve-Path -LiteralPath $workspace).Path
      autoApprove = [bool]$autoApprove.Checked
      detectedUpdateId = [int]$script:detectedUpdateId
      botUsername = $script:botUsername
    }
    $json = $result | ConvertTo-Json -Compress
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($OutFile, $json, $utf8)
    $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.Close()
  } catch {
    $script:saving = $false
    $save.Text = 'Save and start'
    Set-Status ('Could not save: ' + (Safe-Error $_)) 'error'
    $form.Cursor = [System.Windows.Forms.Cursors]::Default
  }
})

$cancel.Add_Click({
  $form.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $form.Close()
})

# Create the handle while the dialog is still hidden, so the caption is dark
# from the very first frame instead of turning dark after a focus change.
$null = $form.Handle
Set-DarkTitle $form.Handle

try {
  [void]$form.ShowDialog()
} catch {
  [IO.File]::WriteAllText($OutFile + '.error', $_.Exception.Message, [Text.Encoding]::UTF8)
  exit 1
}

if ($form.DialogResult -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
exit 0
`;

const POWERSHELL_MESSAGE = String.raw`param(
  [Parameter(Mandatory=$true)][string]$TextFile,
  [string]$Title = 'TeleCode',
  [string]$Kind = 'error'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TeleCodeMessageWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}
"@

# Dark palette to match the setup dialog and the web panel.
$script:bg = [System.Drawing.Color]::FromArgb(13, 17, 23)
$script:panel = [System.Drawing.Color]::FromArgb(22, 29, 39)
$script:input = [System.Drawing.Color]::FromArgb(9, 13, 19)
$script:text = [System.Drawing.Color]::FromArgb(230, 237, 243)
$script:muted = [System.Drawing.Color]::FromArgb(139, 155, 176)
$script:border = [System.Drawing.Color]::FromArgb(42, 57, 76)
$script:accent = [System.Drawing.Color]::FromArgb(47, 129, 247)

$message = [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)
$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.ClientSize = New-Object System.Drawing.Size(620, 320)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$form.BackColor = $script:bg
$form.ForeColor = $script:text

function Set-DarkTitle([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return }
  $dark = 1
  $result = [TeleCodeMessageWindow]::DwmSetWindowAttribute($handle, 20, [ref]$dark, 4)
  if ($result -ne 0) {
    try { [void][TeleCodeMessageWindow]::DwmSetWindowAttribute($handle, 19, [ref]$dark, 4) } catch { }
  }
  [void][TeleCodeMessageWindow]::SetWindowPos($handle, [IntPtr]::Zero, 0, 0, 0, 0, 0x0037)
}

$icon = if ($Kind -eq 'error') {
  [System.Drawing.SystemIcons]::Error
} else {
  [System.Drawing.SystemIcons]::Information
}
$iconBox = New-Object System.Windows.Forms.PictureBox
$iconBox.Image = $icon.ToBitmap()
$iconBox.Location = New-Object System.Drawing.Point(20, 20)
$iconBox.Size = New-Object System.Drawing.Size(32, 32)
$iconBox.SizeMode = 'CenterImage'
$iconBox.BackColor = [System.Drawing.Color]::Transparent
$form.Controls.Add($iconBox)

$heading = New-Object System.Windows.Forms.Label
$heading.Text = if ($Kind -eq 'error') { 'TeleCode hit a problem' } else { 'TeleCode' }
$heading.Location = New-Object System.Drawing.Point(64, 18)
$heading.Size = New-Object System.Drawing.Size(520, 24)
$heading.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 12)
$heading.ForeColor = $script:text
$heading.BackColor = [System.Drawing.Color]::Transparent
$form.Controls.Add($heading)

$detail = New-Object System.Windows.Forms.TextBox
$detail.Text = $message
$detail.Location = New-Object System.Drawing.Point(20, 58)
$detail.Size = New-Object System.Drawing.Size(580, 202)
$detail.Multiline = $true
$detail.ReadOnly = $true
$detail.ScrollBars = 'Vertical'
$detail.WordWrap = $true
$detail.BorderStyle = 'FixedSingle'
$detail.BackColor = $script:input
$detail.ForeColor = $script:text
$form.Controls.Add($detail)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = 'OK'
$ok.Location = New-Object System.Drawing.Point(500, 272)
$ok.Size = New-Object System.Drawing.Size(100, 30)
$ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
$ok.FlatStyle = 'Flat'
$ok.UseVisualStyleBackColor = $false
$ok.FlatAppearance.BorderSize = 1
$ok.FlatAppearance.BorderColor = $script:accent
$ok.BackColor = $script:accent
$ok.ForeColor = [System.Drawing.Color]::White
$ok.FlatAppearance.MouseOverBackColor = [System.Drawing.Color]::FromArgb(66, 148, 255)
$ok.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($ok)
$form.AcceptButton = $ok
$form.CancelButton = $ok

$form.Add_Shown({
  [void][TeleCodeMessageWindow]::ShowWindow($form.Handle, 5)
  [void][TeleCodeMessageWindow]::SetForegroundWindow($form.Handle)
  Set-DarkTitle $form.Handle
})

$null = $form.Handle
Set-DarkTitle $form.Handle

[void]$form.ShowDialog()
exit 0
`;

/** A native Windows dialog, used before the bridge console exists. */
export function showNativeMessage(text, { title = 'TeleCode', error = false } = {}) {
  if (process.platform !== 'win32') return;
  const tempDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'telecode-message-'));
  try {
    const textFile = path.join(tempDir, 'message.txt');
    const scriptFile = path.join(tempDir, 'message.ps1');
    fsSync.writeFileSync(textFile, String(text ?? ''), 'utf8');
    fsSync.writeFileSync(scriptFile, POWERSHELL_MESSAGE, 'utf8');
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-STA',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptFile,
        '-TextFile',
        textFile,
        '-Title',
        title,
        '-Kind',
        error ? 'error' : 'info',
      ],
      { windowsHide: true, stdio: 'ignore' },
    );
  } finally {
    fsSync.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function setupPrefill(appRoot, envFile, defaultWorkspace = appRoot) {
  const prefill = {
    botToken: '',
    userId: '',
    workspace: defaultWorkspace,
    autoApprove: true,
  };
  if (!envFile) return prefill;
  try {
    const env = parseEnv(fsSync.readFileSync(envFile, 'utf8'));
    if (env.BOT_TOKEN) prefill.botToken = env.BOT_TOKEN;
    if (env.USER_ID) prefill.userId = env.USER_ID;
    if (env.TELEGRAM_WORKSPACE) {
      prefill.workspace = path.isAbsolute(env.TELEGRAM_WORKSPACE)
        ? env.TELEGRAM_WORKSPACE
        : path.resolve(appRoot, env.TELEGRAM_WORKSPACE);
    }
    if (env.TELEGRAM_AUTO_APPROVE !== undefined) {
      prefill.autoApprove = ['1', 'true', 'yes', 'on'].includes(
        String(env.TELEGRAM_AUTO_APPROVE).trim().toLowerCase(),
      );
    }
  } catch {
    // A missing or unreadable .env simply means a blank form.
  }
  return prefill;
}

/** Updates or appends the values the native wizard owns. */
export function buildEnvContent(existing, values) {
  const managed = ['BOT_TOKEN', 'USER_ID', 'TELEGRAM_WORKSPACE', 'TELEGRAM_AUTO_APPROVE'];
  // CHAT_ID is no longer used: in a private Telegram chat the chat id and the
  // user id are the same number, so USER_ID alone identifies the conversation.
  const obsolete = new Set(['CHAT_ID']);
  const source = String(existing ?? '');
  const lines = source ? source.replace(/\r\n/g, '\n').split('\n') : [];
  const seen = new Set();
  const updated = lines
    .filter((line) => {
      const match = /^([A-Z0-9_]+)=/.exec(line);
      return !(match && obsolete.has(match[1]));
    })
    .map((line) => {
      const match = /^([A-Z0-9_]+)=/.exec(line);
      if (!match || !managed.includes(match[1])) return line;
      seen.add(match[1]);
      return `${match[1]}=${formatEnvValue(values[match[1]] ?? '')}`;
    });
  for (const key of managed) {
    if (!seen.has(key)) updated.push(`${key}=${formatEnvValue(values[key] ?? '')}`);
  }
  while (updated.length && !updated[updated.length - 1].trim()) updated.pop();
  return `${updated.join('\r\n')}\r\n`;
}

export async function runNativeSetup({ appRoot, envFile, defaultWorkspace = appRoot }) {
  if (process.platform !== 'win32') {
    throw new Error('The native setup dialog is only available on Windows.');
  }

  // Remove abandoned setup folders from earlier crashes; keep recent ones so a
  // second launch cannot delete a dialog that is still open.
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  try {
    for (const entry of await fs.readdir(os.tmpdir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('telecode-setup-')) continue;
      const stale = path.join(os.tmpdir(), entry.name);
      const stat = await fs.stat(stale).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) {
        await fs.rm(stale, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // A cleanup failure must not block setup.
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'telecode-setup-'));
  const scriptPath = path.join(tempDir, 'setup.ps1');
  const outFile = path.join(tempDir, 'result.json');
  const initialFile = path.join(tempDir, 'initial.json');

  try {
    await fs.writeFile(scriptPath, POWERSHELL_UI, 'utf8');
    const prefill = setupPrefill(appRoot, envFile, defaultWorkspace);
    await fs.writeFile(initialFile, JSON.stringify(prefill), 'utf8');

    const run = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-STA',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-OutFile',
        outFile,
        '-InitialFile',
        initialFile,
        '-IconSource',
        process.execPath,
      ],
      { windowsHide: true, stdio: 'ignore' },
    );

    if (run.error) throw run.error;
    if (run.status === 2) return null;
    if (run.status !== 0) {
      const detail = await fs.readFile(`${outFile}.error`, 'utf8').catch(() => '');
      throw new Error(detail.trim() || `The setup dialog exited with code ${run.status}.`);
    }

    const result = JSON.parse(await fs.readFile(outFile, 'utf8'));
    if (!result?.botToken || !result?.userId || !result?.workspace) {
      throw new Error('The setup dialog did not return a complete configuration.');
    }

    const stat = await fs.stat(result.workspace).catch(() => null);
    if (!stat?.isDirectory()) {
      throw new Error(`The chosen workspace is not a folder: ${result.workspace}`);
    }

    let existing = '';
    try {
      existing = await fs.readFile(envFile, 'utf8');
    } catch {
      existing = '';
    }
    const content = buildEnvContent(existing, {
      BOT_TOKEN: String(result.botToken),
      USER_ID: String(result.userId).trim(),
      TELEGRAM_WORKSPACE: path.resolve(result.workspace),
      TELEGRAM_AUTO_APPROVE: result.autoApprove === false ? 'false' : 'true',
    });
    await fs.mkdir(path.dirname(envFile), { recursive: true });
    const tempEnv = `${envFile}.setup.tmp`;
    await fs.writeFile(tempEnv, content, 'utf8');
    await fs.rename(tempEnv, envFile);

    // Consume the setup handshake so the bridge does not run it as a prompt.
    // If Detect was not used, ask Telegram for the latest update id and store
    // it without keeping the message text. The token stays in memory only.
    let updateId = Number.parseInt(result.detectedUpdateId, 10);
    if (!(Number.isInteger(updateId) && updateId > 0)) {
      try {
        const api = `https://api.telegram.org/bot${String(result.botToken)}`;
        const signal = AbortSignal.timeout(8000);
        await fetch(`${api}/deleteWebhook?drop_pending_updates=false`, {
          method: 'POST',
          signal,
        }).catch(() => {});
        const response = await fetch(`${api}/getUpdates?limit=1&offset=-1&timeout=0`, {
          signal,
        });
        const payload = await response.json().catch(() => null);
        const id = Number(payload?.result?.at?.(-1)?.update_id);
        if (Number.isInteger(id) && id > 0) updateId = id;
      } catch {
        // A network failure just leaves the pending updates to the bridge.
      }
    }
    if (Number.isInteger(updateId) && updateId > 0) {
      const state = new StateStore({ stateDir: path.join(appRoot, '.state') });
      await state.init();
      await state.writeOffset(updateId);
    }

    return {
      botUsername: String(result.botUsername || ''),
      workspace: path.resolve(result.workspace),
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
