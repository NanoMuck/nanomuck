# Smoke test of an INSTALLED NanoMuck daemon through its HTTP API.
#
# Used by CI right after a fresh-machine install (.github/workflows/windows-installer.yml),
# and usable by hand against a manual install: start nanomuckd.exe --port 8799 from the
# install folder, then run this script. It creates projects only under -ProjectsDir (a new
# folder) and never deletes anything. It covers what the packaged daemon must carry (and that it holds no
# web interface, which is in the window): every sample that New project offers (and no other), pinned target assets, process nodes, and the
# microfabrication device and coupon exports (bundled KLayout Python and schemas).
# It does not run EDA tools in the WSL runtime and does not check the desktop window.
param(
    [string]$Daemon = "http://127.0.0.1:8799",
    [Parameter(Mandatory = $true)][string]$ProjectsDir,
    [string]$ExpectRevision = "",
    [string]$ExpectVersion = "",
    [string]$Report = "",
    # The folder the installer wrote the application to (CI passes it). With it, the other files the
    # installer is configured to ship (src-tauri/tauri.conf.json bundle.resources) must be there, byte for byte.
    [string]$InstallDir = ""
)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$lines = New-Object System.Collections.Generic.List[string]
function Note([string]$text) { $lines.Add($text); Write-Output $text }
function Check([bool]$ok, [string]$what) { if (-not $ok) { throw "FAILED: $what" }; Note "ok   $what" }
function Api([string]$method, [string]$path, $body = $null) {
    $uri = "$Daemon$path"
    if ($null -eq $body) { return Invoke-RestMethod -Method $method $uri -TimeoutSec 120 }
    return Invoke-RestMethod -Method $method $uri -ContentType "application/json" -TimeoutSec 300 `
        -Body ([System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 30 -Compress)))
}
function Q([string]$value) { [uri]::EscapeDataString($value) }

if (Test-Path $ProjectsDir) { throw "-ProjectsDir must be a new folder: $ProjectsDir" }
New-Item -ItemType Directory -Path $ProjectsDir | Out-Null

$health = Api GET "/api/v1/health"
# This answer comes at once. In the first seconds the service does not know yet which runtime this PC has: "unknown" is not "missing".
for ($wait = 0; $health.runtime.status -eq "unknown" -and $wait -lt 60; $wait++) { Start-Sleep 1; $health = Api GET "/api/v1/health" }
Check ($health.status -eq "ok") "daemon healthy ($($health.daemon) $($health.version), revision $($health.revision), API v$($health.apiVersion))"
Note "     runtime: $($health.runtime.type) / $($health.runtime.status)"
if ($ExpectVersion) { Check ($health.version -eq $ExpectVersion) "daemon version is $ExpectVersion" }
if ($ExpectRevision) { Check ($health.revision -eq $ExpectRevision) "daemon revision is $ExpectRevision" }
# The packed service has no pages of its own: the interface is in the window. A service that runs from source serves app\dist.
try { $ui = [int](Invoke-WebRequest "$Daemon/" -UseBasicParsing).StatusCode } catch { $ui = [int]$_.Exception.Response.StatusCode }
Check ($ui -eq 404 -or $ui -eq 401) "the packed service holds no web interface (HTTP $ui)"

# Every sample that New project offers, and only those: the ids of RELEASE in the source this service was built from.
$lists = Get-Content (Join-Path $RepoRoot "daemon\nanomuckd\projects\templates.py") -Raw
$releaseAt = $lists.IndexOf("RELEASE: dict"); $sourceOnlyAt = $lists.IndexOf("SOURCE_ONLY: dict")
function SampleIds([string]$text) {
    $ids = @([regex]::Matches($text, '(?m)^\s+"([a-z0-9-]+)": \("[a-z0-9/-]+", "[^"]+\.sbproj"\)') | ForEach-Object { $_.Groups[1].Value })
    if ($ids.Count -eq 0 -or $ids.Count -ne [regex]::Matches($text, '\.sbproj"').Count) { throw "FAILED: the sample list in templates.py was not read completely" }
    return $ids
}
$templates = @(SampleIds $lists.Substring($releaseAt, $sourceOnlyAt - $releaseAt))
$sourceOnly = @(SampleIds $lists.Substring($sourceOnlyAt))
Note "ok   sample lists read ($($templates.Count) offered, $($sourceOnly.Count) in the source only)"
$created = @{}
foreach ($template in $templates) {
    $project = Api POST "/api/v1/projects" @{ parentPath = $ProjectsDir; name = "it-$template"; template = $template }
    Check (Test-Path $project.descriptorPath) "template $template creates a project"
    foreach ($page in "README.md", "GUIDE.md") { if (-not (Test-Path -LiteralPath (Join-Path $project.root $page))) { throw "FAILED: $template has no $page" } }
    $declared = Api GET ("/api/v1/projects/declared-files?descriptorPath=" + (Q $project.descriptorPath))
    $gone = @($declared.files | Where-Object { $_.state -ne "present" } | ForEach-Object { $_.path })
    if ($gone.Count -gt 0) { throw "FAILED: $template lacks files that its project names: $($gone -join ', ')" }
    $created[$template] = $project
}
Note "ok   each of them has README.md, GUIDE.md and every file that its project names"
foreach ($template in $sourceOnly) {
    $answer = ""
    try { $null = Api POST "/api/v1/projects" @{ parentPath = $ProjectsDir; name = "no-$template"; template = $template } } catch { $answer = [string]$_.ErrorDetails.Message }
    if ($answer -notmatch "This example is not part of this version") { throw "FAILED: $template is not offered, but the service answered: $answer" }
    if (Test-Path -LiteralPath (Join-Path $ProjectsDir "no-$template")) { throw "FAILED: the refused $template left a folder behind" }
}
Note "ok   the $($sourceOnly.Count) examples that are in the source only are refused with the reason"
# Projects that people made from an example that is no longer offered: a copy of its folder must open as before.
$older = @{}
foreach ($template in "tt-counter", "ttgf-counter", "riscv-ooo") {
    $folder = Join-Path $ProjectsDir "older-$template"
    Copy-Item -LiteralPath (Join-Path $RepoRoot "examples\$template") -Destination $folder -Recurse
    $older[$template] = Api POST "/api/v1/projects/open" @{ descriptorPath = (Join-Path $folder "$template.sbproj") }
}
Note "ok   projects made from examples that are no longer offered open ($($older.Count) tried)"

foreach ($tile in $created["ttihp-counter"], $older["tt-counter"], $older["ttgf-counter"]) {
    $tt = Api GET ("/api/v1/targets/tinytapeout?descriptorPath=" + (Q $tile.descriptorPath))
    Check ($tt.target -and -not $tt.assetsError) "Tiny Tapeout pinned assets verified ($($tt.shuttle), template $($tt.assets.template.commit.Substring(0,7)))"
}
$ws = Api GET ("/api/v1/targets/waferspace?descriptorPath=" + (Q $older["riscv-ooo"].descriptorPath))
Check (-not $ws.assetsError) "wafer.space pinned assets verified (template $($ws.assets.template.commit.Substring(0,7)))"
Check ($ws.errors.Count -eq 0 -and $ws.target.srams.Count -eq 16) "RISC-V tutorial target valid with 16 SRAM placements"
$nodes = Api GET "/api/v1/pdks"
$ids = ($nodes | ForEach-Object { $_.id }) -join ","
Check ($ids -eq "sky130A,gf180mcuD,ihp-sg13g2,ihp-sg13cmos5l,asap7") "process nodes $ids"
$gf = $nodes | Where-Object { $_.id -eq "gf180mcuD" }
Check ([bool]$gf.installation.klayoutDrcDeck) "pinned GF180 KLayout DRC deck present"
$guide = Api GET ("/api/v1/projects/guide?descriptorPath=" + (Q $created["ttihp-counter"].descriptorPath))
Check ($guide.stages.Count -eq 7 -and -not $guide.readyToSubmit) "new project guide: 7 stages, not ready to submit"
$overview = Api GET ("/api/v1/projects/overview?descriptorPath=" + (Q $created["ttihp-mcu"].descriptorPath))
Check ($overview.results.Count -gt 0) "project overview answers ($($overview.results.Count) result kinds)"

# Microfabrication: real KLayout geometry in the packaged daemon.
$micro = $created["microfabrication-process"]
$path = $micro.descriptorPath
$profile = Api GET ("/api/v1/microfabrication/profile?descriptorPath=" + (Q $path))
Check ($profile.configured -and $profile.fabricationApproved -eq $false) "process profile loads, fabricationApproved false"
$device = Api GET ("/api/v1/microfabrication/device?descriptorPath=" + (Q $path))
if (-not $device.configured) { $device = Api PUT "/api/v1/microfabrication/device" @{ descriptorPath = $path; device = $device.device; expectedSha256 = "" } }
$deviceRun = Api POST "/api/v1/microfabrication/export" @{ descriptorPath = $path; profileSha256 = $profile.sha256; deviceSha256 = $device.sha256 }
$deviceGds = Join-Path $micro.root ($deviceRun.artifacts | Where-Object { $_.name -eq "device.gds" }).path
Check ((Test-Path $deviceGds) -and (Get-Item $deviceGds).Length -gt 0 -and $deviceRun.fabricationApproved -eq $false) "single-device review export writes device.gds ($($deviceRun.id))"
$coupon = Api GET ("/api/v1/microfabrication/coupon?descriptorPath=" + (Q $path))
Check ($coupon.coupon.devices.Count -eq 9) "teaching coupon offered (9 devices)"
$preview = Api POST "/api/v1/microfabrication/coupon/preview" @{ descriptorPath = $path; coupon = $coupon.coupon }
Check ($preview.polygons.Count -eq 9 -and $preview.devices.Count -eq 9) "coupon preview: 9 polygons, measurement map, mask layer $($preview.layer)/$($preview.datatype) ($($preview.tool))"
$saved = Api PUT "/api/v1/microfabrication/coupon" @{ descriptorPath = $path; coupon = $coupon.coupon; expectedSha256 = "" }
Check ($saved.configured -and $saved.path -eq "process/coupon.json") "coupon saved to process/coupon.json"
$profile = Api GET ("/api/v1/microfabrication/profile?descriptorPath=" + (Q $path))
$couponRun = Api POST "/api/v1/microfabrication/coupon/export" @{ descriptorPath = $path; profileSha256 = $profile.sha256; couponSha256 = $saved.sha256 }
$names = ($couponRun.artifacts | ForEach-Object { $_.name }) -join ","
Check ($couponRun.id -like "microcoupon-*" -and $couponRun.fabricationApproved -eq $false) "coupon review export recorded ($($couponRun.id))"
foreach ($artifact in $couponRun.artifacts) {
    $file = Join-Path $micro.root $artifact.path
    Check ((Test-Path $file) -and (Get-Item $file).Length -gt 0) "coupon artifact $($artifact.name) written"
}
$csv = Invoke-WebRequest ("$Daemon/api/v1/jobs/$($couponRun.id)/artifacts/" + ($couponRun.artifacts | Where-Object { $_.name -eq "measurements.csv" }).path) -UseBasicParsing
Check ($csv.StatusCode -eq 200 -and $csv.Content -match "device_id") "measurement CSV served through the run artifact route"
$jobs = Api GET "/api/v1/jobs"
Check (@($jobs | Where-Object { $_.id -eq $couponRun.id }).Count -eq 1) "coupon run listed with all jobs (Results library source)"
$microOverview = Api GET ("/api/v1/projects/overview?descriptorPath=" + (Q $path))
$evidence = $microOverview.results | Where-Object { $_.kind -eq "microfabrication" }
Check ($evidence.state -eq "review") "overview shows the microfabrication export as review required, not passed"

# Beta additions: what the packaged daemon must carry or enforce that no unit test sees (a missing
# bundled schema or manifest passes every source-tree test). None of these needs the WSL runtime.
$appVersion = [uri]::EscapeDataString([string]$health.version)
$appRevision = [uri]::EscapeDataString([string]$health.revision)
$ready = Api GET "/api/v1/readiness?appVersion=$appVersion&appRevision=$appRevision"
$readyIds = (@($ready.components | ForEach-Object { $_.id }) | Sort-Object) -join ","
Check ($readyIds -eq "app,daemon,pdk,runtime,tools") "readiness reports five separate components ($readyIds)"
$runtimeIsReal = ($health.runtime.status -eq "available")
if (-not $runtimeIsReal) {
    Check (-not $ready.ready -and $ready.overall -ne "ready") "readiness is never 'ready' without a runtime (overall: $($ready.overall))"
}
$toolchains = Api GET "/api/v1/toolchains"
Check (@($toolchains.invalid).Count -eq 0 -and @($toolchains.manifests).Count -ge 1) "toolchain manifests load from the package ($(@($toolchains.manifests).Count) manifest, none invalid)"
$lab = Api GET ("/api/v1/inference/lab?descriptorPath=" + (Q $created["inference-mac"].descriptorPath))
Check ($lab.present -and @($lab.errors).Count -eq 0) "inference lab descriptor validates against the packaged schema"
$lock = Api GET ("/api/v1/projects/lock?descriptorPath=" + (Q $created["counter"].descriptorPath))
Check ($lock.state -in @("unpinned", "pinned-matches", "pinned-mismatch", "pinned-unavailable")) "project lock state is readable ($($lock.state))"
$pipelineList = Api GET ("/api/v1/pipelines?descriptorPath=" + (Q $created["counter"].descriptorPath))
Check (@($pipelineList.runs).Count -eq 0) "pipelines list answers for a new project (no runs)"

# Trust boundary: a web page the user has open must not be able to drive the daemon.
$daemonPort = ([uri]$Daemon).Port
function RawStatus([string]$path, [string]$hostHeader, [string]$origin) {
    $client = New-Object System.Net.Sockets.TcpClient("127.0.0.1", $daemonPort)
    try {
        $stream = $client.GetStream()
        $request = "GET $path HTTP/1.1`r`nHost: $hostHeader`r`nConnection: close`r`n"
        if ($origin) { $request += "Origin: $origin`r`n" }
        $bytes = [System.Text.Encoding]::ASCII.GetBytes($request + "`r`n")
        $stream.Write($bytes, 0, $bytes.Length)
        $reader = New-Object System.IO.StreamReader($stream)
        $status = $reader.ReadLine()
        return [int]($status -split " ")[1]
    } finally { $client.Close() }
}
Check ((RawStatus "/api/v1/health" "127.0.0.1:$daemonPort" "https://evil.example") -eq 403) "a request from a foreign web page is refused (403)"
Check ((RawStatus "/api/v1/health" "evil.example:$daemonPort" "") -eq 403) "a request addressed to a non-loopback host is refused (403, DNS rebinding)"
Check ((RawStatus "/api/v1/health" "127.0.0.1:$daemonPort" "") -eq 200) "a command-line request without an Origin is served"

# The other installed files: whatever src-tauri/tauri.conf.json tells the installer to ship besides the service itself
# (NOTICE.txt, LICENSE.txt, the third-party licence texts, the source offer and a script) must be in the install
# folder, byte for byte. Read from the configuration of the source this installer was built from, as the template
# list is: if the configuration ships nothing of the kind, there is nothing to check.
$filesChecked = 0
if ($InstallDir) {
    $tauriDir = Join-Path $RepoRoot "src-tauri"
    $bundle = (Get-Content (Join-Path $tauriDir "tauri.conf.json") -Raw | ConvertFrom-Json).bundle
    $shipped = @()
    if ($bundle.resources) { foreach ($entry in $bundle.resources.PSObject.Properties) { if ($entry.Value -ne "nanomuckd.exe") { $shipped += , @($entry.Name, [string]$entry.Value) } } }
    Check ($shipped.Count -ge 1) "the installer is configured to ship other files ($($shipped.Count) resource entries besides the service)"
    foreach ($pair in $shipped) {
        $source = [IO.Path]::GetFullPath((Join-Path $tauriDir $pair[0]))
        $destination = Join-Path $InstallDir ($pair[1].TrimEnd([char[]]"/\") -replace "/", "\")   # a char array: the same call in Windows PowerShell 5.1 and in pwsh
        $files = if (Test-Path -LiteralPath $source -PathType Container) { @(Get-ChildItem -LiteralPath $source -Recurse -File) } else { @(Get-Item -LiteralPath $source) }
        Check ($files.Count -ge 1) "resource source $($pair[0]) exists in the repository ($($files.Count) files)"
        foreach ($file in $files) {
            $relative = if (Test-Path -LiteralPath $source -PathType Container) { $file.FullName.Substring($source.Length).TrimStart([char[]]"\/") } else { "" }
            $installed = if ($relative) { Join-Path $destination $relative } else { $destination }
            if (-not (Test-Path -LiteralPath $installed -PathType Leaf)) { throw "FAILED: the installer did not write $installed (from $($pair[0]))" }
            $same = (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            if (-not $same) { throw "FAILED: $installed differs from its source $($file.FullName)" }
            $filesChecked++
        }
    }
    foreach ($required in @("NOTICE.txt", "LICENSE.txt")) {
        Check ((Test-Path -LiteralPath (Join-Path $InstallDir $required)) -and (Get-Item -LiteralPath (Join-Path $InstallDir $required)).Length -gt 0) "$required is installed and not empty"
    }
    Note "     $filesChecked installed files equal their sources (legal texts and scripts)"
} else {
    Note "skip the other installed files (legal texts and scripts): no -InstallDir was given (CI passes it)"
}

Note "SMOKE PASSED: $($templates.Count) samples and no other, targets, nodes, microfabrication device and coupon exports, readiness, toolchain manifests, inference lab schema, trust boundary, $filesChecked installed files compared"
if ($Report) { $lines | Set-Content -Path $Report -Encoding utf8 }
