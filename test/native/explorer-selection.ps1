param([string]$DriverPath)
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
$parentMatches = $false
$selectedCount = 0
for ($attempt = 0; $attempt -lt 40; $attempt++) {
  foreach ($window in $shell.Windows()) {
    try {
      $document = $window.Document
      if ($document.Folder.Self.Path -ne [IO.Path]::GetDirectoryName($DriverPath)) { continue }
      $parentMatches = $true
      $items = $document.SelectedItems()
      $selectedCount = $items.Count
      for ($i = 0; $i -lt $selectedCount; $i++) {
        if ($items.Item($i).Path -eq $DriverPath) { exit 0 }
      }
    } catch {
      # Explorer can still be loading the target folder.
    }
  }
  Start-Sleep -Milliseconds 250
}
$session = (Get-Process -Id $PID).SessionId
$explorers = @(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
$windows = @($shell.Windows())
throw "Explorer did not select the installed driver. Session $session, interactive=$([Environment]::UserInteractive), explorer processes=$($explorers.Count), shell windows=$($windows.Count), target folder=$parentMatches, selected items=$selectedCount."
