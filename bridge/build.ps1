param(
    [string]$SdkRoot = ''
)

$ErrorActionPreference = 'Stop'
$BridgeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $BridgeDir

if ([string]::IsNullOrWhiteSpace($SdkRoot)) {
    $candidates = Get-ChildItem -Path (Join-Path $RepoRoot 'sdk') -Directory -Filter 'OrbbecSDK_*' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending
    if ($candidates) {
        $SdkRoot = Join-Path $candidates[0].FullName 'SDK'
    }
}

if ([string]::IsNullOrWhiteSpace($SdkRoot) -or -not (Test-Path (Join-Path $SdkRoot 'include\libobsensor\ObSensor.h'))) {
    throw "未找到 OrbbecSDK 头文件。请先将 OrbbecSDK v1.x (win_x64) 解压到 sdk\ 目录，或通过 -SdkRoot 指定 SDK 路径。"
}

$gpp = Get-Command g++ -ErrorAction SilentlyContinue
if (-not $gpp) {
    throw "未检测到 g++ (MinGW-w64)。请先安装 WinLibs/MinGW-w64 并确保 g++ 在 PATH 中。"
}

Write-Host "使用 OrbbecSDK: $SdkRoot" -ForegroundColor Cyan
Write-Host "正在复制运行时 DLL..." -ForegroundColor Cyan
Copy-Item -Path (Join-Path $SdkRoot 'lib\*.dll') -Destination $BridgeDir -Force

$src = Join-Path $BridgeDir 'orbbec_bridge.cpp'
$exe = Join-Path $BridgeDir 'orbbec_bridge.exe'

Write-Host "正在编译 orbbec_bridge.exe..." -ForegroundColor Cyan
& $gpp.Source -O2 -std=c++17 $src `
    "-I$(Join-Path $SdkRoot 'include')" `
    "-L$(Join-Path $SdkRoot 'lib')" `
    -lOrbbecSDK -lws2_32 -static-libgcc -static-libstdc++ `
    -o $exe

if ($LASTEXITCODE -ne 0) {
    throw "编译失败，退出码: $LASTEXITCODE"
}

$sizeMB = [Math]::Round(((Get-Item $exe).Length / 1MB), 2)
Write-Host "编译成功: $exe ($sizeMB MB)" -ForegroundColor Green
