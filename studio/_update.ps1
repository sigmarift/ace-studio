# _update.ps1 — pull the latest ACE Studio code from a URL and copy it over the
# current studio folder, WITHOUT touching local state (.venv, database, session,
# cached options) or the launcher scripts themselves. Called by run.bat when an
# update_url.txt is present. Fails soft: any problem = keep the current version.
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Dest,
  [string]$Token = ''      # for PRIVATE repos: a read-only GitHub token
)

# Never overwrite the currently-running launchers (would corrupt execution).
$skip = @('run.bat', 'run.sh', 'run.command', '_update.ps1')

try {
  $tmp = Join-Path $env:TEMP ('ace_upd_' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  $zip = Join-Path $tmp 'src.zip'

  # A token authenticates access to a private repo. GitHub API zipball redirects to a
  # pre-signed codeload URL, so the header is only needed on the first request.
  $headers = @{ 'User-Agent' = 'ace-studio-updater' }
  if ($Token) { $headers['Authorization'] = "Bearer $Token" }
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $zip -Headers $headers -TimeoutSec 40
  Expand-Archive -Path $zip -DestinationPath $tmp -Force

  # Locate the app files inside the extracted archive. GitHub nests everything under
  # a "<repo>-<branch>/" folder. Two supported layouts:
  #   1. the repo CONTAINS a studio/ subfolder  -> use that
  #   2. the repo root IS the studio contents    -> use the single top-level folder
  $studio = Get-ChildItem -Path $tmp -Directory -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -eq 'studio' } |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'app.py') } |
            Select-Object -First 1
  if ($studio) {
    $base = $studio.FullName
  }
  else {
    $top = Get-ChildItem -Path $tmp -Directory |
           Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'app.py') } |
           Select-Object -First 1
    if (-not $top) { throw 'could not find the app (app.py) in the downloaded archive' }
    $base = $top.FullName
  }
  $count = 0
  # .NET IO is used for the copies so the '[Master]' brackets in the path are treated
  # literally (PowerShell cmdlets would glob them).
  Get-ChildItem -Path $base -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($base.Length).TrimStart('\')
    if ($rel -like '.venv\*') { return }
    if ($skip -contains (Split-Path $rel -Leaf)) { return }
    $target = Join-Path $Dest $rel
    [System.IO.Directory]::CreateDirectory((Split-Path $target -Parent)) | Out-Null
    [System.IO.File]::Copy($_.FullName, $target, $true)
    $count++
  }

  # README + developer docs live at the repo ROOT (one level above studio/). Copy
  # them into the recipient's ROOT too — the folder that CONTAINS studio — so the
  # docs sit beside the app folder, not buried inside studio\. Isolated in its own
  # try so a doc-copy hiccup never aborts the (already-completed) code update.
  try {
    $srcRoot  = Split-Path $base -Parent   # repo root inside the extracted archive
    $destRoot = Split-Path $Dest -Parent   # folder that contains the recipient's studio\
    if ($destRoot) {
      foreach ($doc in @('README.md', 'DEVELOPERS.md')) {
        $srcDoc = Join-Path $srcRoot $doc
        if (Test-Path -LiteralPath $srcDoc) {
          [System.IO.File]::Copy($srcDoc, (Join-Path $destRoot $doc), $true)
          $count++
        }
      }
    }
  }
  catch { }

  Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
  Write-Host "  Updated $count file(s) to the latest version."
}
catch {
  Write-Host "  Update skipped: $($_.Exception.Message)"
  Write-Host "  (Offline or bad URL? Continuing with the version you already have.)"
}
