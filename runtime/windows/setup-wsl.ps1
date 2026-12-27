# Windows PowerShell 5.1 reads this file in the PC's own code page: keep every character ASCII.
param(
    [Parameter(Mandatory = $true)][string]$PlanBase64,
    # Set only for the run that Windows starts after the administrator prompt: the account that asked.
    [string]$RequestedBySid = ""
)

$ErrorActionPreference = "Stop"
$PlanJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PlanBase64))
$Plan = $PlanJson | ConvertFrom-Json
$StatePath = [string]$Plan.statePath
$Logs = [System.Collections.Generic.List[string]]::new()
# Windows has restarted since setup asked for it. The record keeps this until WSL works, so that the
# next "Resume setup" does not ask for one more restart.
$Restarted = [bool]$Plan.restartedSinceRequest

function Write-State {
    param([string]$Status, [double]$Progress, [string]$Detail, [string]$ErrorMessage = "")
    $State = [ordered]@{
        platform = "windows"
        supported = $true
        wslInstalled = $Status -notin @("starting", "installing_wsl")
        distributionInstalled = $Status -in @("installing_toolchain", "verifying", "ready")
        distributionName = [string]$Plan.distributionName
        installLocation = [string]$Plan.installLocation
        status = $Status
        progress = $Progress
        detail = $Detail
        commands = @($Plan.commands)
        logs = @($Logs | Select-Object -Last 500)
        error = if ($ErrorMessage) { $ErrorMessage } else { $null }
        updatedAt = [DateTime]::UtcNow.ToString("o")
        windowsRestarted = $Restarted
    }
    $Directory = Split-Path -Parent $StatePath
    New-Item -ItemType Directory -Force -Path $Directory | Out-Null
    $Temporary = "$StatePath.tmp"
    $State | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Temporary -Encoding UTF8
    # NanoMuck reads the record every two seconds. Windows cannot replace a file that is open.
    for ($Attempt = 1; $Attempt -lt 20; $Attempt++) {
        try {
            Move-Item -Force -LiteralPath $Temporary -Destination $StatePath -ErrorAction Stop
            return
        } catch { Start-Sleep -Milliseconds 50 }
    }
    Move-Item -Force -LiteralPath $Temporary -Destination $StatePath
}

function Add-SetupLog {
    param([string]$Message)
    $Logs.Add($Message.Replace(([char]0).ToString(), ""))
}

$StatusLimitSeconds = 90
$StatusText = ""  # what 'wsl --status' said last, for the failure text
# 'wsl --status' can end with code 0 and still say that WSL cannot start, in the language of this Windows.
# The codes and the address are the same in every language. The English words are only one more hint.
$StatusCodes = "\b(WSL|HCS)_E_\w+|\b0x8[0-9a-f]{7}\b|aka\.ms/enablevirtualization"
$StatusWords = "not installed|unable to start|enable virtualization"

function Read-WslText {
    # What wsl.exe itself says is UTF-16, in the language of this Windows.
    param([string]$Path)
    $Bytes = [IO.File]::ReadAllBytes($Path)
    $Encoding = if ($Bytes -contains 0) { [Text.Encoding]::Unicode } else { [Text.Encoding]::UTF8 }
    return $Encoding.GetString($Bytes).Trim([char]0xFEFF).Trim()
}

function Test-WslAvailable {
    # On a PC without WSL this call may wait for a key press: give it no input and a time limit.
    param([string]$Stage, [double]$Progress)
    Write-State $Stage $Progress "Checking WSL (can take a minute)"
    $Folder = Join-Path ([IO.Path]::GetTempPath()) ("nanomuck-" + [Guid]::NewGuid().ToString("N"))
    $PreviousPreference = $ErrorActionPreference
    try {
        New-Item -ItemType Directory -Force -Path $Folder | Out-Null
        $Files = @("input", "output", "errors" | ForEach-Object { Join-Path $Folder $_ })
        [IO.File]::WriteAllText($Files[0], "")
        $Status = Start-Process -FilePath "wsl.exe" -ArgumentList "--status" -NoNewWindow -PassThru `
            -RedirectStandardInput $Files[0] -RedirectStandardOutput $Files[1] -RedirectStandardError $Files[2]
        $null = $Status.Handle  # read now, or the exit code is lost
        if (-not $Status.WaitForExit($StatusLimitSeconds * 1000)) {
            $Status.Kill()
            $script:StatusText = "no answer within $StatusLimitSeconds seconds"
            return $false
        }
        $script:StatusText = (@($Files[1], $Files[2] | ForEach-Object { Read-WslText $_ }) -join " ").Trim()
        $ExitCode = $Status.ExitCode
        if ($null -eq $ExitCode) {  # it ended before its handle was read; it does answer, so ask again
            $ErrorActionPreference = "Continue"
            $null | & wsl.exe --status *> $null
            $ExitCode = $LASTEXITCODE
        }
        return $ExitCode -eq 0 -and $StatusText -notmatch $StatusCodes -and $StatusText -notmatch $StatusWords -and
            -not (Test-VirtualMachinePlatformMissing)
    } catch {  # this Windows has no wsl.exe at all
        $script:StatusText = $_.Exception.Message
        return $false
    } finally {
        $ErrorActionPreference = $PreviousPreference
        Remove-Item -Recurse -Force -LiteralPath $Folder -ErrorAction SilentlyContinue
    }
}

function Test-RestartPending {
    # Only Windows' own component servicing counts. Pending file renames are there on most PCs and say
    # nothing about WSL: counting them turned a failed download into "restart Windows".
    return Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending"
}

function Test-VirtualMachinePlatformMissing {
    # WSL2 starts its virtual machine through this service of Windows. 'wsl --status' looks for the same one.
    # Windows that does not let us look has not said that it is missing.
    try {
        return -not (Test-Path -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\vmcompute" -ErrorAction Stop)
    } catch {
        return $false
    }
}

function Test-VirtualizationOff {
    # A running hypervisor hides the firmware switch (it then reads "off" on a PC where WSL2 works), so both
    # have to say no. A value that Windows does not give is neither yes nor no.
    try {
        $Computer = Get-CimInstance -ClassName Win32_ComputerSystem
        $Processor = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
        return $Computer.HypervisorPresent -eq $false -and $Processor.VirtualizationFirmwareEnabled -eq $false
    } catch {
        return $false
    }
}

function Get-Distributions {
    # wsl.exe prints UTF-16: drop the NUL characters before comparing.
    return @($null | & wsl.exe --list --quiet | ForEach-Object { ([string]$_).Replace(([char]0).ToString(), "").Trim() })
}

function Invoke-WithUtf8 {
    # Programs inside Linux print UTF-8. Read in the console's own code page, a folder whose name has a
    # letter outside ASCII (an account called Juergen with a u-umlaut) came back as another folder.
    param([scriptblock]$Operation)
    $PreviousEncoding = [Console]::OutputEncoding
    try {
        try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }
        & $Operation
    } finally {
        try { [Console]::OutputEncoding = $PreviousEncoding } catch { }
    }
}

function Invoke-Logged {
    param([string]$Stage, [double]$Progress, [string]$Detail, [scriptblock]$Operation)
    Write-State $Stage $Progress $Detail
    $PreviousPreference = $ErrorActionPreference
    $ExitCode = 1
    try {
        $ErrorActionPreference = "Continue"
        & $Operation 2>&1 | ForEach-Object {
            Add-SetupLog ([string]$_)
            # The Linux script names its steps this way, so progress and a failure name the real one.
            if ([string]$_ -match "^\[nanomuck\] (?!Warning)(.+)") { $Detail = $Matches[1].Trim() }
            Write-State $Stage $Progress $Detail
        }
        $ExitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $PreviousPreference
    }
    if ($ExitCode -ne 0) {
        throw "$Detail failed with exit code $ExitCode"
    }
}

$Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$Principal = [Security.Principal.WindowsPrincipal]::new($Identity)
$IsAdmin = $Principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($RequestedBySid -and $RequestedBySid -ne $Identity.User.Value) {
    # A Linux environment belongs to the Windows account that installs it: change nothing here.
    $OtherAccount = "Windows approved setup with another account. The Linux environment would belong to that account. " +
        "Ask an administrator to run `"wsl --install --no-distribution`" once in an administrator terminal and " +
        "restart Windows. Then choose Resume setup here."
    Add-SetupLog $OtherAccount
    Write-State "failed" 0 $OtherAccount $OtherAccount
    exit 1
}
$WslAvailable = Test-WslAvailable "starting" 0.01
if (-not $IsAdmin -and -not $RequestedBySid -and -not $WslAvailable) {
    Write-State "starting" 0.01 "Waiting for Windows administrator approval..."
    $Arguments = @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"",
        "-PlanBase64", $PlanBase64, "-RequestedBySid", $Identity.User.Value
    )
    try {
        $Elevated = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $Arguments
        exit $Elevated.ExitCode
    } catch {
        Write-State "failed" 0 "Administrator approval was declined or could not be requested." $_.Exception.Message
        exit 1
    }
}

try {
    # Empty when the Linux environment exists and nobody recorded its folder: setup does not move it.
    $Location = [string]$Plan.installLocation
    if ($Location) {
        $Location = [IO.Path]::GetFullPath($Location)
        if ($Location -eq [IO.Path]::GetPathRoot($Location)) { throw "A drive root cannot store the distribution." }
        if (-not (Test-Path -LiteralPath $Location)) { New-Item -ItemType Directory -Force -Path $Location | Out-Null }
    }

    $NoVirtualization = if ($Restarted) {  # a restart alone does not turn it on
        "Windows has restarted, but virtualization is turned off in this PC's firmware. Turn on Intel VT-x or AMD SVM, then choose Resume setup."
    } else {
        "Virtualization is turned off in this PC's firmware, and the Linux environment cannot start without it. Restart Windows into the firmware settings (BIOS or UEFI), turn on Intel VT-x or AMD SVM, then choose Resume setup."
    }
    # WSL answers on such a PC too, and the first Linux program would then fail with a bare error code.
    if ($WslAvailable -and (Test-VirtualizationOff)) { throw $NoVirtualization }

    if (-not $WslAvailable) {
        try {
            Invoke-Logged "installing_wsl" 0.08 "Installing Windows Subsystem for Linux" {
                & wsl.exe --install --no-distribution --web-download
            }
        } catch {
            # With virtualization off this step may fail too: that is the first thing to put right.
            if (-not (Test-RestartPending) -and -not (Test-VirtualizationOff)) { throw }
        }
        $WslAvailable = Test-WslAvailable "installing_wsl" 0.18
        if (Test-VirtualizationOff) { throw $NoVirtualization }
        if (-not $WslAvailable -and $Restarted) {
            # Asking for one more restart would go round in circles: say why WSL does not work instead.
            $Again = if (Test-RestartPending) { " Windows also says that another restart is pending: choose Restart, then Resume setup." } else { "" }
            throw "Windows has restarted, but WSL still does not work. It says: $($StatusText.TrimEnd('.')).$Again"
        }
        if (-not $WslAvailable -or (Test-RestartPending)) {
            $Restarted = $false
            Write-State "reboot_required" 0.2 "Windows enabled WSL components. Restart Windows (choose Restart, not Shut down), reopen NanoMuck, and select Resume setup."
            exit 0
        }
    }
    $Restarted = $false

    $Updated = $true
    try {
        Invoke-Logged "installing_wsl" 0.22 "Updating WSL" { & wsl.exe --update --web-download }
    } catch {
        $Updated = $false
        Add-SetupLog "Warning: $($_.Exception.Message). Setup goes on with the WSL that is installed."
    }

    # The plan can be older than the answer of WSL. An environment that was set up when the program was
    # called Wafersmith or SiliconBench is used as it is, so a second one is never downloaded beside it.
    $Names = @(Get-Distributions)
    $Earlier = @("Wafersmith", "SiliconBench" | Where-Object { $Names -contains $_ })
    if ([string]$Plan.distributionName -eq "NanoMuck" -and $Names -notcontains "NanoMuck" -and $Earlier.Count -gt 0) {
        $Plan.distributionName = $Earlier[0]
        $Plan.installLocation = ""  # the folder in the plan was for a new one
    }
    if ($Names -notcontains [string]$Plan.distributionName) {
        if (-not $Location) { throw "Choose a folder for the Linux disk, then choose Resume setup." }
        # Only here, where WSL works and has said that the environment is missing: without WSL nobody knows.
        if (@(Get-ChildItem -Force -LiteralPath $Location).Count -gt 0) {
            throw "The folder $Location is not empty and the NanoMuck Linux environment is not installed there. Leave it as it is, choose a new folder, then choose Resume setup."
        }
        if (-not $Updated) {
            # The two options below came with a later WSL. Its own help says whether this one has them.
            $Help = ($null | & wsl.exe --help | Out-String).Replace(([char]0).ToString(), "")
            if ($Help -notmatch "--location" -or $Help -notmatch "--name") {
                throw "This WSL is too old. Run wsl --update in a terminal, then choose Resume setup."
            }
        }
        Invoke-Logged "installing_distribution" 0.3 "Downloading Ubuntu into the selected location" {
            & wsl.exe --install ([string]$Plan.distribution) --name ([string]$Plan.distributionName) `
                --location $Location --version 2 --web-download --no-launch
        }
    }

    $SetupDetail = if ([bool]$Plan.installToolchain) { "Installing LibreLane, OpenROAD, and analog tools" } else { "Configuring the managed Linux runtime" }
    Write-State "installing_toolchain" 0.5 $SetupDetail
    $LinuxScript = Invoke-WithUtf8 {
        & wsl.exe --distribution ([string]$Plan.distributionName) --user root `
            --exec wslpath -a -u ([string]$Plan.provisionScript)
    }
    if ($LASTEXITCODE -ne 0 -or -not $LinuxScript) { throw "Could not map the toolchain installer into WSL." }
    $PdkMode = if ([bool]$Plan.installSky130) { "--sky130" } else { "--no-sky130" }
    $ToolMode = if ([bool]$Plan.installToolchain) { "--full" } else { "--minimal" }
    Invoke-WithUtf8 {
        Invoke-Logged "installing_toolchain" 0.6 $SetupDetail {
            & wsl.exe --distribution ([string]$Plan.distributionName) --user root `
                --exec bash $LinuxScript $PdkMode $ToolMode
        }
    }

    Write-State "verifying" 0.92 "Restarting WSL and verifying the managed environment"
    & wsl.exe --terminate ([string]$Plan.distributionName) *> $null
    $VerifyCommand = if ([bool]$Plan.installToolchain) { "siliconbench-toolchain-doctor" } else { "id" }
    Invoke-WithUtf8 {
        Invoke-Logged "verifying" 0.95 "Verifying the managed environment" {
            & wsl.exe --distribution ([string]$Plan.distributionName) --user siliconbench `
                --exec $VerifyCommand
        }
    }
    $ReadyText = if (-not [bool]$Plan.installToolchain) {
        "The Linux environment is ready. The design tools were not installed; tick Digital + analog toolchain and choose Repair / verify to add them."
    } elseif ($Logs -contains "[nanomuck] Warning: analog tools are missing") {
        # The last line of siliconbench-toolchain-doctor (provision-eda.sh) when only those did not answer.
        "Digital design is ready. Xschem, ngspice and CACE could not be installed, so analog and mixed-signal projects will not run yet. Choose Repair / verify to try again."
    } else {
        "WSL2 and the open-source EDA toolchain are ready."
    }
    Write-State "ready" 1 $ReadyText
    exit 0
} catch {
    Add-SetupLog $_.Exception.Message
    Write-State "failed" 0 "Runtime setup failed. Review the setup log and retry safely." $_.Exception.Message
    exit 1
}
