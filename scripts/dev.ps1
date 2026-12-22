$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path (Join-Path $RepoRoot ".venv"))) {
    python -m venv (Join-Path $RepoRoot ".venv")
}

& (Join-Path $RepoRoot ".venv\Scripts\python.exe") -m pip install -e "${RepoRoot}[dev]"
npm install --prefix $RepoRoot

$Daemon = Start-Process -FilePath (Join-Path $RepoRoot ".venv\Scripts\python.exe") `
    -ArgumentList "-m", "nanomuckd" `
    -WorkingDirectory $RepoRoot `
    -WindowStyle Hidden `
    -PassThru

try {
    $Ready = $false
    for ($Attempt = 0; $Attempt -lt 40; $Attempt++) {
        try {
            Invoke-RestMethod "http://127.0.0.1:8765/api/v1/health" | Out-Null
            $Ready = $true
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if (-not $Ready) { throw "nanomuckd did not become ready" }
    npm run tauri:dev
} finally {
    if (-not $Daemon.HasExited) { Stop-Process -Id $Daemon.Id }
}
