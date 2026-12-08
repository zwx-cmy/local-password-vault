# ============================================================
# Install MSVC build tools required for Android APK build (run once)
# Double-click INSTALL-BUILD-TOOLS.cmd to launch this script.
# This file is intentionally ASCII-only to avoid PowerShell 5.1
# ANSI/UTF-8 encoding issues. No passwords or keys are contained.
# ============================================================

$ErrorActionPreference = "Stop"
$log = Join-Path $env:TEMP 'pwdvault-buildtools-install.log'

function Log([string]$msg) {
    $line = "[$(Get-Date -Format 'HH:mm:ss')] $msg"
    Write-Host $line
    Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

# ---- 0. Self-elevate to administrator ----
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Log 'Not elevated. Requesting administrator rights via UAC...'
    $scriptPath = $MyInvocation.MyCommand.Path
    $argList = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $scriptPath
    try {
        Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait
        Log 'Elevated window finished. See results above.'
    } catch {
        Log ('Failed to request elevation: ' + $_.Exception.Message)
        Log 'Please right-click INSTALL-BUILD-TOOLS.cmd and choose Run as administrator.'
    }
    Read-Host 'Press Enter to close'
    exit
}

try {
    Log '===== Running as administrator; starting install ====='
    $bootstrapper = Join-Path $env:TEMP 'vs_buildtools.exe'
    $url = 'https://aka.ms/vs/17/release/vs_buildtools.exe'

    # ---- 1. Prepare bootstrapper (reuse valid download) ----
    if (Test-Path -LiteralPath $bootstrapper) {
        $sig = Get-AuthenticodeSignature -LiteralPath $bootstrapper
        if ($sig.Status -eq 'Valid' -and (Get-Item $bootstrapper).Length -gt 1MB) {
            Log 'Valid bootstrapper already downloaded; skipping download.'
        } else {
            Log 'Existing bootstrapper invalid; re-downloading...'
            Remove-Item -LiteralPath $bootstrapper -Force
            Invoke-WebRequest -Uri $url -OutFile $bootstrapper -UseBasicParsing
        }
    } else {
        Log 'Downloading Visual Studio Build Tools bootstrapper...'
        Invoke-WebRequest -Uri $url -OutFile $bootstrapper -UseBasicParsing
    }
    Log ('Bootstrapper ready: ' + (Get-Item $bootstrapper).Length + ' bytes')

    # ---- 2. Silent install ----
    Log 'Installing: C++ desktop tools + Windows 11 SDK + MSVC v143...'
    Log 'This takes 10-30 min and may look frozen. Please wait.'
    $instArgs = @(
        '--quiet', '--norestart', '--wait',
        '--add', 'Microsoft.VisualStudio.Workload.VCTools',
        '--add', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '--add', 'Microsoft.VisualStudio.Component.Windows11SDK.22621',
        '--includeRecommended'
    )
    $proc = Start-Process -FilePath $bootstrapper -ArgumentList $instArgs -Wait -PassThru
    $code = $proc.ExitCode
    Log ('Installer exit code: ' + $code)

    if ($code -eq 0) {
        Log 'SUCCESS. Reopen your terminal, then tell the assistant to continue the APK build.'
    } elseif ($code -eq 3010) {
        Log 'SUCCESS but a reboot is required. Reboot, then tell the assistant to continue.'
    } else {
        Log ('Install did not succeed, exit code ' + $code + '. Send the log to the assistant.')
    }
} catch {
    Log ('Error: ' + $_.Exception.Message)
    Log ('Stack: ' + $_.ScriptStackTrace)
} finally {
    Log '===== Script finished ====='
    Write-Host ''
    Write-Host ('Full log: ' + $log)
    Read-Host 'Press Enter to close'
}
