param([string]$DriverPath)
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
for ($attempt = 0; $attempt -lt 40; $attempt++) {
  foreach ($window in $shell.Windows()) {
    try {
      foreach ($item in $window.Document.SelectedItems()) {
        if ($item.Path -eq $DriverPath) { exit 0 }
      }
    } catch {
      # Explorer can still be loading the target folder.
    }
  }
  Start-Sleep -Milliseconds 250
}
throw 'Explorer did not select the installed driver.'
