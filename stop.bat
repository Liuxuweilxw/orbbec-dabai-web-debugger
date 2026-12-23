@echo off
chcp 65001 >nul
echo 正在停止 Orbbec DaBai DC1 桥接服务...
taskkill /F /IM orbbec_bridge.exe >nul 2>&1
if %errorlevel%==0 (
  echo 已停止 orbbec_bridge.exe
) else (
  echo 未检测到运行中的 orbbec_bridge.exe
)
pause
