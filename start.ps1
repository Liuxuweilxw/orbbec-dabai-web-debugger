param(
    [int]$Port = 8080,
    [int]$BridgePort = 8081
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BridgeExe = Join-Path $Root 'bridge\orbbec_bridge.exe'
$BridgeDir = Join-Path $Root 'bridge'
$BridgeProc = $null

function Stop-AllServices {
    param($ListenerObj, $ProcObj)
    if ($ListenerObj) {
        try { if ($ListenerObj.IsListening) { $ListenerObj.Abort() } } catch {}
        try { $ListenerObj.Close() } catch {}
    }
    if ($ProcObj -and -not $ProcObj.HasExited) {
        try { Stop-Process -Id $ProcObj.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    Get-Process -Name 'orbbec_bridge' -ErrorAction SilentlyContinue | ForEach-Object {
        try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
}

if (Test-Path $BridgeExe) {
    $existing = Get-Process -Name 'orbbec_bridge' -ErrorAction SilentlyContinue
    if (-not $existing) {
        Write-Host "正在启动 OrbbecSDK 桥接服务 (127.0.0.1:$BridgePort)..." -ForegroundColor Cyan
        $BridgeProc = Start-Process -FilePath $BridgeExe -ArgumentList "$BridgePort" -WorkingDirectory $BridgeDir -PassThru -WindowStyle Minimized
        Start-Sleep -Seconds 2
    } else {
        Write-Host "检测到 orbbec_bridge.exe 已在运行。" -ForegroundColor Yellow
    }
}

$MimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.htm'  = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.svg'  = 'image/svg+xml'
    '.ico'  = 'image/x-icon'
}

$Listener = New-Object System.Net.HttpListener
$Prefix = "http://localhost:$Port/"
$Listener.Prefixes.Add($Prefix)

try {
    $Listener.Start()
} catch {
    Write-Host "端口 $Port 已被占用，尝试切换到 $($Port + 1)..." -ForegroundColor Yellow
    $Port = $Port + 1
    $Listener = New-Object System.Net.HttpListener
    $Prefix = "http://localhost:$Port/"
    $Listener.Prefixes.Add($Prefix)
    $Listener.Start()
}

# Handle console close / Ctrl+C reliably across CMD, PowerShell, and Windows Terminal
$hasInteractiveConsole = $true
$origTreatCtrlC = $false
try {
    $origTreatCtrlC = [Console]::TreatControlCAsInput
    [Console]::TreatControlCAsInput = $true
} catch {
    $hasInteractiveConsole = $false
}

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host " Orbbec DaBai DC1 Web 调试台已启动" -ForegroundColor Green
Write-Host " Web 界面: $Prefix" -ForegroundColor White
Write-Host " SDK 桥接: http://127.0.0.1:$BridgePort/api/status" -ForegroundColor White
Write-Host " 按 Ctrl+C / Q / Esc 立即停止全部服务" -ForegroundColor Yellow
Write-Host "==============================================" -ForegroundColor Cyan

Start-Process $Prefix | Out-Null

$asyncResult = $null
try {
    while ($Listener.IsListening) {
        if ($hasInteractiveConsole) {
            try {
                $isCtrlC = $false
                $isQuit = $false
                while ([Console]::KeyAvailable) {
                    $key = [Console]::ReadKey($true)
                    $isCtrlC = (($key.Modifiers -band [ConsoleModifiers]::Control) -and $key.Key -eq [ConsoleKey]::C) -or ([int][char]$key.KeyChar -eq 3)
                    $isQuit = ($key.Key -eq [ConsoleKey]::Q) -or ($key.Key -eq [ConsoleKey]::Escape)
                    if ($isCtrlC -or $isQuit) {
                        Write-Host "`n正在停止 Web 服务与 OrbbecSDK 桥接..." -ForegroundColor Yellow
                        break
                    }
                }
                if ($isCtrlC -or $isQuit) { break }
            } catch {
                $hasInteractiveConsole = $false
            }
        }

        if ($null -eq $asyncResult) {
            $asyncResult = $Listener.BeginGetContext($null, $null)
        }

        if (-not $asyncResult.AsyncWaitHandle.WaitOne(100)) {
            continue
        }

        try {
            $Context = $Listener.EndGetContext($asyncResult)
        } catch {
            $asyncResult = $null
            continue
        }
        $asyncResult = $null

        $Request = $Context.Request
        $Response = $Context.Response

        $RelPath = $Request.Url.AbsolutePath.TrimStart('/')
        if ([string]::IsNullOrEmpty($RelPath)) {
            $RelPath = 'index.html'
        }

        $SafePath = [System.IO.Path]::GetFullPath((Join-Path $Root $RelPath))
        if (-not $SafePath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $SafePath -PathType Leaf)) {
            $Response.StatusCode = 404
            $Bytes = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
            $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
            $Response.OutputStream.Close()
            continue
        }

        $Ext = [System.IO.Path]::GetExtension($SafePath).ToLowerInvariant()
        $Response.ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { 'application/octet-stream' }
        $Response.Headers.Add('Cache-Control', 'no-cache')

        $Content = [System.IO.File]::ReadAllBytes($SafePath)
        $Response.ContentLength64 = $Content.Length
        $Response.OutputStream.Write($Content, 0, $Content.Length)
        $Response.OutputStream.Close()
    }
} finally {
    if ($hasInteractiveConsole) {
        try { [Console]::TreatControlCAsInput = $origTreatCtrlC } catch {}
    }
    Stop-AllServices -ListenerObj $Listener -ProcObj $BridgeProc
    Write-Host "已全部停止。" -ForegroundColor Green
}
