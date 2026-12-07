param([string]$ResultDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Pi Studio native control test'
$form.ClientSize = New-Object System.Drawing.Size(420, 220)
$entry = New-Object System.Windows.Forms.TextBox
$entry.Multiline = $true
$entry.Dock = 'Fill'
$form.Controls.Add($entry)
$entry.Add_TextChanged({
  [IO.File]::WriteAllText((Join-Path $ResultDirectory 'text'), $entry.Text)
})
$form.Add_Shown({
  $entry.Focus()
  [IO.File]::WriteAllText((Join-Path $ResultDirectory 'window.json'),
    (@{pid = $PID; window_id = $form.Handle.ToInt64()} | ConvertTo-Json -Compress))
})
[System.Windows.Forms.Application]::Run($form)
