param([switch]$Release)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $RepoRoot ".venv\Scripts\python.exe"
$Resources = Join-Path $RepoRoot "src-tauri\resources"
$DaemonOutput = Join-Path $Resources "nanomuckd.exe"
if (-not (Test-Path -LiteralPath $Python)) {
    throw 'Make .venv first: python -m venv .venv, then .venv\Scripts\python -m pip install -e ".[dev,package]", then npm ci.'
}
$TreeStatus = @(git -C $RepoRoot status --porcelain)
if ($LASTEXITCODE -ne 0) { throw "Cannot inspect Git state." }
if ($Release -and $TreeStatus.Count -gt 0) {
    throw "Release builds require a reviewed, committed clean tree. Preserve and commit changes first."
}
$TrackedExamples = @(git -C $RepoRoot ls-files -- examples)
if ($LASTEXITCODE -ne 0) { throw "Cannot enumerate tracked example files." }
$ExampleStage = Join-Path $RepoRoot ("work\packaged-examples-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $ExampleStage | Out-Null
try {
# The samples of New project, each folder whole and nothing else of examples\. The same list is RELEASE in
# daemon\nanomuckd\projects\templates.py; tests\daemon\test_packaging.py compares the two, the --add-data
# lines below and pyproject.toml. Forward slashes, as Git writes the names (the test for tracked files below).
foreach ($ExampleName in @('empty', 'counter', 'digital-learning/digital-fifo', 'rc-transient', 'sky130-ota', 'pwm-analog-lab', 'sine-dac', 'microfabrication-process', 'optical-filter', 'pressure-sensor', 'nanowire-sensor', 'ttihp-mcu', 'tiny8-processor', 'inference-mac', 'build-experiment', 'gf180-node', 'ihp-node', 'ttihp-counter', 'ttihp-uart', 'ws-chip', 'mcu-chip')) {
    $ExampleSource = (Resolve-Path (Join-Path $RepoRoot "examples\$ExampleName")).Path
    $ExampleDestination = Join-Path $ExampleStage $ExampleName
    Get-ChildItem -LiteralPath $ExampleSource -Recurse -File | ForEach-Object {
        # Keep packaging compatible with Windows PowerShell 5.1 as well as pwsh.
        $ExampleRelative = $_.FullName.Substring($ExampleSource.Length).TrimStart([char[]]"\/")
        if ($Release -and ("examples/$ExampleName/" + $ExampleRelative.Replace('\', '/')) -notin $TrackedExamples) { return }
        if ($ExampleRelative -match '(^|[\\/])(\.wafersmith|\.siliconbench|__pycache__)([\\/]|$)' -or $_.Extension -in @('.ext', '.pyc')) { return }
        $ExampleTarget = Join-Path $ExampleDestination $ExampleRelative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ExampleTarget) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $ExampleTarget
    }
}

if (-not (Test-Path $Python)) {
    throw 'Make .venv first: python -m venv .venv, then .venv\Scripts\python -m pip install -e ".[dev,package]", then npm ci.'
}

New-Item -ItemType Directory -Force -Path $Resources | Out-Null

# The web interface is packed into the window only (Tauri, below). The service program does not hold it: it would bring
# Graphviz (EPL-2.0) into a program that is under the GPL because of KLayout. The licence gate refuses it (notShipped).
# The source revision, shown in the IDE next to the daemon's (a lagging install is visible).
$Revision = (git -C $RepoRoot rev-parse --short=7 HEAD).Trim()
if ($LASTEXITCODE -ne 0) { throw "Cannot resolve the build revision." }
# A build from a working tree with uncommitted changes is not that commit: say so.
if ($TreeStatus.Count -gt 0) { $Revision = "$Revision-dirty" }

# The installer this build must produce, by exact name (never "the first *-setup.exe":
# an older installer in the same folder would be picked). Remove only that file first;
# if another program holds it (an antivirus scan, an open installer), stop here instead
# of letting the bundler fail or leave the old file in place.
$Version = (Get-Content (Join-Path $RepoRoot 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$Installer = Join-Path $RepoRoot "src-tauri\target\release\bundle\nsis\NanoMuck_${Version}_x64-setup.exe"
if (Test-Path -LiteralPath $Installer) {
    try { Remove-Item -LiteralPath $Installer -ErrorAction Stop }
    catch { throw "The previous installer $Installer is in use by another program (for example an antivirus scan or a running installer). Close it or wait, then build again. $($_.Exception.Message)" }
}
$BuildStarted = Get-Date
Set-Content -Path (Join-Path $Resources 'revision.txt') -Value $Revision -Encoding ascii -NoNewline
$env:VITE_APP_REVISION = $Revision

Push-Location $RepoRoot
try {
    npm --prefix app run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

# The service has no window of its own. These four packages carry Microsoft .NET and WebView2 files whose terms
# nobody has read: never pack them, even where one is installed and a module names it. The licence gate refuses
# them too (notShipped in THIRD_PARTY\policy.json).
& $Python -m PyInstaller `
    --noconfirm `
    --clean `
    --onefile `
    --windowed `
    --name nanomuckd `
    --paths (Join-Path $RepoRoot "daemon") `
    --collect-all uvicorn `
    --collect-all klayout `
    --collect-submodules nanomuckd `
    --exclude-module webview `
    --exclude-module pythonnet `
    --exclude-module clr `
    --exclude-module clr_loader `
    --add-data "$(Join-Path $RepoRoot 'schemas\project.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\process-profile.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\microfabrication-device.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'daemon\nanomuckd\resources\microfabrication-starter.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'daemon\nanomuckd\resources\mnt-materials.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'daemon\nanomuckd\resources\mnt-showcase.json');nanomuckd/resources" `
    --add-data "$(Join-Path $Resources 'revision.txt');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\flow.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\inference-lab.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\measurement-dataset.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\project-lock.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'schemas\toolchain-manifest.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $RepoRoot 'runtime\toolchains');nanomuckd/resources/toolchains" `
    --add-data "$(Join-Path $RepoRoot 'daemon\nanomuckd\toolchains\trusted-keys.json');nanomuckd/toolchains" `
    --add-data "$(Join-Path $RepoRoot 'schemas\evidence-ledger.schema.json');nanomuckd/resources" `
    --add-data "$(Join-Path $ExampleStage 'empty');nanomuckd/resources/empty" `
    --add-data "$(Join-Path $ExampleStage 'counter');nanomuckd/resources/counter" `
    --add-data "$(Join-Path $ExampleStage 'digital-learning/digital-fifo');nanomuckd/resources/digital-learning/digital-fifo" `
    --add-data "$(Join-Path $ExampleStage 'rc-transient');nanomuckd/resources/rc-transient" `
    --add-data "$(Join-Path $ExampleStage 'sky130-ota');nanomuckd/resources/sky130-ota" `
    --add-data "$(Join-Path $ExampleStage 'pwm-analog-lab');nanomuckd/resources/pwm-analog-lab" `
    --add-data "$(Join-Path $ExampleStage 'sine-dac');nanomuckd/resources/sine-dac" `
    --add-data "$(Join-Path $ExampleStage 'microfabrication-process');nanomuckd/resources/microfabrication-process" `
    --add-data "$(Join-Path $ExampleStage 'optical-filter');nanomuckd/resources/optical-filter" `
    --add-data "$(Join-Path $ExampleStage 'pressure-sensor');nanomuckd/resources/pressure-sensor" `
    --add-data "$(Join-Path $ExampleStage 'nanowire-sensor');nanomuckd/resources/nanowire-sensor" `
    --add-data "$(Join-Path $ExampleStage 'ttihp-mcu');nanomuckd/resources/ttihp-mcu" `
    --add-data "$(Join-Path $ExampleStage 'tiny8-processor');nanomuckd/resources/tiny8-processor" `
    --add-data "$(Join-Path $ExampleStage 'inference-mac');nanomuckd/resources/inference-mac" `
    --add-data "$(Join-Path $ExampleStage 'build-experiment');nanomuckd/resources/build-experiment" `
    --add-data "$(Join-Path $ExampleStage 'gf180-node');nanomuckd/resources/gf180-node" `
    --add-data "$(Join-Path $ExampleStage 'ihp-node');nanomuckd/resources/ihp-node" `
    --add-data "$(Join-Path $ExampleStage 'ttihp-counter');nanomuckd/resources/ttihp-counter" `
    --add-data "$(Join-Path $ExampleStage 'ttihp-uart');nanomuckd/resources/ttihp-uart" `
    --add-data "$(Join-Path $ExampleStage 'ws-chip');nanomuckd/resources/ws-chip" `
    --add-data "$(Join-Path $ExampleStage 'mcu-chip');nanomuckd/resources/mcu-chip" `
    --add-data "$(Join-Path $RepoRoot 'targets');nanomuckd/resources/targets" `
    --add-data "$(Join-Path $RepoRoot 'runtime\windows\setup-wsl.ps1');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\windows\provision-eda.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\embedded-tool-session.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\librelane-catalogue.py');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\pty-bridge.py');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\sb-tools.py');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\tt-precheck.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\install-pdk-nodes.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\tt-repo-checks.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\orfs-run.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\ws-run.sh');nanomuckd/resources/runtime" `
    --add-data "$(Join-Path $RepoRoot 'runtime\linux\ll-run.sh');nanomuckd/resources/runtime" `
    --distpath $Resources `
    --workpath (Join-Path $RepoRoot "work\pyinstaller") `
    --specpath (Join-Path $RepoRoot "work") `
    (Join-Path $RepoRoot "daemon\nanomuckd\__main__.py")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }

if (-not (Test-Path -LiteralPath $DaemonOutput) -or (Get-Item -LiteralPath $DaemonOutput).LastWriteTime -lt $BuildStarted) {
    throw "The packaged nanomuckd service was not created."
}

# The licence files of everything in this installer, as one zip that the installer brings along (tauri.conf.json). It
# is made from what PyInstaller packed, the Rust crates and the npm packages, and it refuses a service program that
# holds a package of the notShipped list. cargo fetch only fills the crate cache, as the Tauri build below would; with
# CARGO_NET_OFFLINE=true it uses no network.
$LicenceZip = Join-Path $RepoRoot "work\installer\third-party-licences.zip"
cargo fetch --locked --target x86_64-pc-windows-msvc --manifest-path (Join-Path $RepoRoot "src-tauri\Cargo.toml")
if ($LASTEXITCODE -ne 0) { throw "The Rust crates of the desktop shell are not available (cargo fetch exit code $LASTEXITCODE)." }
& $Python (Join-Path $RepoRoot "scripts\sbom\licence_zip.py") --toc (Join-Path $RepoRoot "work\pyinstaller\nanomuckd") --exe $DaemonOutput --output $LicenceZip
if ($LASTEXITCODE -ne 0) { throw "The licence files of the installer were not collected (exit code $LASTEXITCODE)." }

Push-Location $RepoRoot
try {
    # UPD-1 (docs/UPDATES.md): tauri.conf.json asks for updater artifacts, which `tauri build` signs with the release key
    # (TAURI_SIGNING_PRIVATE_KEY: held by the release infrastructure, never in this repository). Measured with the Tauri
    # CLI 2.11.5: with updater artifacts on and a public key configured it ends with exit code 1 when that variable is
    # not set. So a build without the key is an unsigned build, and says so: it carries no updater artifacts and can
    # never be offered as an update.
    $TauriBuild = @('build')
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY) {
        New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot 'work') | Out-Null
        $NoUpdaterArtifacts = Join-Path $RepoRoot 'work\no-updater-artifacts.tauri.json'
        Set-Content -LiteralPath $NoUpdaterArtifacts -Encoding Ascii -Value '{"bundle":{"createUpdaterArtifacts":false}}'
        $TauriBuild += @('--config', $NoUpdaterArtifacts)
        "TAURI_SIGNING_PRIVATE_KEY is not set: building WITHOUT updater artifacts (an unsigned build, not an update)."
    }
    npm run tauri -- @TauriBuild
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

if (-not (Test-Path -LiteralPath $Installer) -or (Get-Item -LiteralPath $Installer).LastWriteTime -lt $BuildStarted) {
    throw "This build did not write $Installer"
}
"Installer: $Installer"
"Version $Version, revision $Revision, SHA-256 $((Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLower())"
$InstallerHash = (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLower()
Set-Content -LiteralPath "$Installer.sha256" -Encoding Ascii -Value "$InstallerHash  $([IO.Path]::GetFileName($Installer))"
@{ version = $Version; revision = $Revision; sha256 = $InstallerHash;
   releaseMode = [bool]$Release; signatureStatus = (Get-AuthenticodeSignature -LiteralPath $Installer).Status.ToString()
} | ConvertTo-Json | Set-Content -LiteralPath "$Installer.manifest.json" -Encoding UTF8
} finally {
    # Delete only this invocation's generated staging directory, after checking confinement.
    $StagingResolved = [IO.Path]::GetFullPath($ExampleStage)
    $WorkRoot = [IO.Path]::GetFullPath((Join-Path $RepoRoot 'work')) + [IO.Path]::DirectorySeparatorChar
    if ($StagingResolved.StartsWith($WorkRoot, [StringComparison]::OrdinalIgnoreCase) -and
        ([IO.Path]::GetFileName($StagingResolved) -match '^packaged-examples-[a-f0-9]{32}$')) {
        if (Test-Path -LiteralPath $StagingResolved) {
            Remove-Item -LiteralPath $StagingResolved -Recurse -Force
        }
    } else { throw "Refusing cleanup outside generated staging directory." }
}
