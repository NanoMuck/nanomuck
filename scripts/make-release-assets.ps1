<#
.SYNOPSIS
Collects the files of one NanoMuck release into one folder, from a committed source tree.

.DESCRIPTION
Run it after `scripts\build-windows.ps1 -Release` on the same clean commit. It writes the installer, its SHA-256
and build manifest, the four SBOMs, the licence gate's report, the source archive of the exact commit, every pinned
upstream source file that the offer of corresponding source promises (THIRD_PARTY\SOURCE_OFFER.txt), the licence
bundle, the installation guide, the release notes, the tester guide, the readiness audit, SHA256SUMS.txt
and RELEASE_ASSETS.md (what each file is, with its SHA-256). The work is done by scripts\release_assets.py.

Before the folder gets its name, scripts\personal_data_gate.py reads every file in it, also inside the installer and
the archives (under a minute). Only the upstream source archives are not read: it recognises them by their pinned
SHA-256. Personal data, or a file it cannot open, stops the script. To have your own words looked for
too (an account name, a folder name), put them in a text file outside the repository, one per line, and name that file
in the environment variable NANOMUCK_PRIVATE_TERMS. Without it RELEASE_ASSETS.md says: private terms: not checked.

It builds, signs, tags, pushes and publishes nothing. It refuses a source tree with uncommitted changes, an
installer that is not the one the build manifest describes, and a folder that is not empty. It needs no network.
It downloads nothing. Somebody else obtains the upstream source files that THIRD_PARTY\licenses\SOURCES.json pins with
"release": true, from the addresses written there, and puts them into one folder under the file names written there:
-SourceFolder <folder>. The script refuses a file whose size or SHA-256 differs from its pin, and it refuses to write
a folder while one is missing. A pin without a SHA-256 counts as missing.

The installer must hold the same licence bundle as this folder (scripts\build-windows.ps1 puts it there).

Exit code: 0 complete; 1 written, a check failed; 2 refused or failed; 3 written but not publishable as it stands
(a pinned source file is missing, or the source commit is not the tree the tools ran in).

.PARAMETER Installer
NanoMuck_<version>_x64-setup.exe. Default: the exact name for the version in src-tauri\tauri.conf.json, in
src-tauri\target\release\bundle\nsis of the build root.

.PARAMETER Output
New or empty folder. Default: C:\sbw\dist-release-<version> (dist-release\<version> in the repository if C:\sbw
does not exist).

.PARAMETER Repo
The committed source tree (default: the repository this script is in).

.PARAMETER Commit
The commit the installer was built from (default: HEAD). If it is not HEAD, the folder says it is not ready.

.PARAMETER BuildRoot
The tree the installer was built in, when it is not -Repo (a separate build checkout): where work\pyinstaller,
src-tauri\resources and node_modules are looked for.

.PARAMETER SourceFolder
A folder with the pinned source files, each under the "filename" of its pin. Other files in it are left alone.

.PARAMETER KlayoutSource
One pinned source file, under any name (alias: SourceFile; repeatable), checked in the same way. For a single file that
is kept somewhere else.

.PARAMETER AllowMissingSources
Write the folder without the pinned source files. It then says it is not ready to publish.

.PARAMETER Timestamp
ISO 8601 time to record in the SBOMs and RELEASE_ASSETS.md (the output has no clock otherwise).

.EXAMPLE
pwsh -NoProfile -File scripts\make-release-assets.ps1 -SourceFolder C:\sources\nanomuck
#>
param(
    [string]$Installer,
    [string]$Output,
    [string]$Repo,
    [string]$Commit = 'HEAD',
    [string]$BuildRoot,
    [string]$Toc,
    [string]$DaemonExe,
    [string]$Manifest,
    [string]$NodeModules,
    [string]$SourceFolder,
    [Alias('SourceFile')][string[]]$KlayoutSource,
    [switch]$AllowMissingSources,
    [string]$Timestamp,
    [switch]$Json
)
$ErrorActionPreference = 'Stop'
$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Repo) { $Repo = Split-Path -Parent $ScriptRoot }
$Repo = (Resolve-Path -LiteralPath $Repo).Path
if (-not $BuildRoot) { $BuildRoot = $Repo }
$Python = Join-Path $Repo '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $Python)) { $Python = Join-Path $BuildRoot '.venv\Scripts\python.exe' }
if (-not (Test-Path -LiteralPath $Python)) { throw 'No .venv\Scripts\python.exe: make it as for the build (README.md, the part on the Windows installer).' }

if (-not $Installer) {
    # the exact name for this version, never "the first *-setup.exe" (an older installer may sit next to it)
    $Version = (Get-Content -LiteralPath (Join-Path $Repo 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
    $Installer = Join-Path $BuildRoot "src-tauri\target\release\bundle\nsis\NanoMuck_${Version}_x64-setup.exe"
}

$Arguments = @((Join-Path $Repo 'scripts\release_assets.py'), '--repo', $Repo, '--commit', $Commit,
    '--build-root', $BuildRoot, '--installer', $Installer, '--python', $Python)
if ($Output) { $Arguments += @('--output', $Output) }
if ($Toc) { $Arguments += @('--toc', $Toc) }
if ($DaemonExe) { $Arguments += @('--daemon-exe', $DaemonExe) }
if ($Manifest) { $Arguments += @('--manifest', $Manifest) }
if ($NodeModules) { $Arguments += @('--node-modules', $NodeModules) }
if ($SourceFolder) { $Arguments += @('--source-folder', $SourceFolder) }
if ($Timestamp) { $Arguments += @('--timestamp', $Timestamp) }
foreach ($File in @($KlayoutSource)) { if ($File) { $Arguments += @('--source-file', $File) } }
if ($AllowMissingSources) { $Arguments += '--allow-missing-sources' }
if ($Json) { $Arguments += '--json' }

& $Python @Arguments
exit $LASTEXITCODE
