# Runs runtime/windows/setup-wsl.ps1 with stand-ins for everything it could change on this PC:
# wsl.exe, Start-Process (the administrator prompt), the registry and the virtualization switch.
# Used by tests/daemon/test_setup_scripts.py only. $Case is a folder with scenario.json.
param(
    [Parameter(Mandatory = $true)][string]$Case,
    [Parameter(Mandatory = $true)][string]$Script,
    [Parameter(Mandatory = $true)][string]$Python,
    [Parameter(Mandatory = $true)][string]$PlanBase64,
    [string]$RequestedBySid = "",
    [switch]$CheckOnly
)

$global:Case = $Case
$global:Python = $Python
$global:HarnessFile = $PSCommandPath
$global:ScriptUnderTest = $Script
$global:FakeWsl = Join-Path $PSScriptRoot "fake_wsl.py"

# Read again every time: the wsl.exe stand-in changes it.
function global:Read-Scenario {
    Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $global:Case "scenario.json") | ConvertFrom-Json
}

function global:Write-Call([string]$Text) {
    Add-Content -LiteralPath (Join-Path $global:Case "calls.txt") -Value $Text -Encoding UTF8
}

# The stand-in is a real program, so what it prints goes through the same decoding as wsl.exe's.
function global:wsl.exe { $input | & $global:Python -I -S $global:FakeWsl $global:Case @args }

function global:Start-Process {
    param([string]$FilePath, [string[]]$ArgumentList, [string]$Verb, [string]$WindowStyle,
          [switch]$Wait, [switch]$PassThru, [switch]$NoNewWindow,
          [string]$RedirectStandardInput, [string]$RedirectStandardOutput, [string]$RedirectStandardError)
    $Words = $ArgumentList -join " "
    if ($Verb -eq "RunAs") {
        Write-Call "elevate $($Words -replace '-PlanBase64 \S+', '-PlanBase64 ...' -replace '-File "[^"]+"', '-File ...')"
        if ((Read-Scenario).elevation -ne "approved") { throw "The operation was canceled by the user." }
        $Asked = if ($Words -match '-RequestedBySid (\S+)') { $Matches[1] } else { "" }
        $Plan = if ($Words -match '-PlanBase64 (\S+)') { $Matches[1] } else { "" }
        & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $global:HarnessFile `
            -Case $global:Case -Script $global:ScriptUnderTest -Python $global:Python `
            -PlanBase64 $Plan -RequestedBySid $Asked | Out-Null
        return [pscustomobject]@{ ExitCode = $LASTEXITCODE }
    }
    if ($FilePath -ne "wsl.exe") { throw "The stand-in does not start $FilePath" }
    if ((Read-Scenario).statusHangs) {
        Write-Call "wsl $Words"
        $Hung = [pscustomobject]@{ Handle = 0; ExitCode = $null }
        $Hung | Add-Member ScriptMethod WaitForExit { param($Limit) Write-Call "waited $Limit"; $false }
        $Hung | Add-Member ScriptMethod Kill { Write-Call "stopped the wsl program" }
        return $Hung
    }
    $Arguments = "-I -S `"$($global:FakeWsl)`" `"$($global:Case)`" $Words"
    return Microsoft.PowerShell.Management\Start-Process -FilePath $global:Python -ArgumentList $Arguments `
        -NoNewWindow -PassThru -RedirectStandardInput $RedirectStandardInput `
        -RedirectStandardOutput $RedirectStandardOutput -RedirectStandardError $RedirectStandardError
}

function global:Test-Path {
    param([Parameter(Position = 0)][string]$Path, [string]$LiteralPath)
    $Asked = if ($LiteralPath) { $LiteralPath } else { $Path }
    if ($Asked -like "HKLM:*") {
        if ($Asked -like "*Component Based Servicing\RebootPending") { return [bool](Read-Scenario).servicingPending }
        if ($Asked -like "*\Services\vmcompute") {
            # The service of the Virtual Machine Platform: there when WSL works, unless the scenario says more.
            $Now = Read-Scenario
            if ("unreadable" -eq $Now.vmPlatform) { throw "Requested registry access is not allowed." }
            if ($null -ne $Now.vmPlatform) { return [bool]$Now.vmPlatform }
            return [bool]$Now.available
        }
        return $false
    }
    return Microsoft.PowerShell.Management\Test-Path -LiteralPath $Asked
}

$global:Refused = 0
function global:Move-Item {
    # Windows does not replace a file that another program has open: as often as the scenario says.
    [CmdletBinding()]
    param([string]$LiteralPath, [string]$Destination, [switch]$Force)
    if ($global:Refused -lt [int](Read-Scenario).recordInUse) {
        $global:Refused += 1
        Write-Error "Cannot create a file when that file already exists."
        return
    }
    Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force
}

function global:Get-ItemProperty {
    # An ordinary PC nearly always has file renames pending.
    return [pscustomobject]@{ PendingFileRenameOperations = @("\??\C:\old.tmp", "") }
}

function global:Get-CimInstance {
    # "virtualization" answers both questions. "hypervisor" and "firmware" answer one each, also with nothing.
    param([string]$ClassName)
    $Now = Read-Scenario
    if ($Now.cimFails) { throw "The WMI service does not answer." }
    $Given = @($Now.PSObject.Properties.Name)
    if ($ClassName -eq "Win32_ComputerSystem") {
        $Value = if ($Given -contains "hypervisor") { $Now.hypervisor } else { [bool]$Now.virtualization }
        return [pscustomobject]@{ HypervisorPresent = $Value }
    }
    if ($ClassName -ne "Win32_Processor") { throw "The stand-in does not know $ClassName" }
    $Value = if ($Given -contains "firmware") { $Now.firmware } else { [bool]$Now.virtualization }
    return [pscustomobject]@{ VirtualizationFirmwareEnabled = $Value }
}

# Nothing runs unless every name below is the stand-in and the PATH has no wsl.exe program at all.
$Programs = @(Get-Command wsl.exe -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
$Shadowed = @("wsl.exe", "Start-Process", "Test-Path", "Move-Item", "Get-ItemProperty", "Get-CimInstance" |
    Where-Object { (Get-Command $_).CommandType -ne "Function" })
if ($Programs.Count -or $Shadowed.Count) {
    Write-Output "not isolated: programs=[$($Programs -join ';')] real=[$($Shadowed -join ';')]"
    exit 96
}
if ($CheckOnly) {
    Write-Output "isolated"
    exit 0
}

$Extra = @{}
if ($RequestedBySid) {
    $Extra.RequestedBySid = if ((Read-Scenario).askedByAnotherAccount) { "S-1-5-21-1-2-3-1001" } else { $RequestedBySid }
}
& $Script -PlanBase64 $PlanBase64 @Extra
exit $LASTEXITCODE
