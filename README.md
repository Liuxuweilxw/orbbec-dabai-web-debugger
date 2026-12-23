# Orbbec DaBai DC1 Web 摄像头调试台

本地零 Python/Node 依赖的 Web 端调试工具，内置基于官方 `OrbbecSDK v1.10.37` 编译的 C++ 桥接服务，支持 **Depth 深度图 + IR 红外图 + RGB 彩色图** 三流同步调试以及 **WebRTC UVC** 模式。

## 快速启动与停止

- **启动**：双击运行 `start.bat`（自动拉起 `bridge\orbbec_bridge.exe` 与本地 Web 服务 `http://localhost:8080/`）。
- **停止**：在启动窗口按 **`Ctrl+C`、`Q` 或 `Esc`**，会自动同时停止 Web 服务与 SDK 桥接程序；若窗口异常关闭导致进程残留，可双击 **`stop.bat`** 一键清理。

## 当前硬件与驱动状态

- **RGB 彩色流 (UVC)**：`USB\VID_2BC5&PID_0557` — **正常**（`640×480 @ 30fps MJPG`）
- **深度 / IR 流 (OpenNI)**：`USB\VID_2BC5&PID_0657` — **正常**（已安装 `obdrv4 v4.3.0.22`）
- **SDK 桥接服务**：`OrbbecSDK v1.10.37`，监听 `http://127.0.0.1:8081`（`/api/status` 返回出厂深度相机内参 `fx`/`fy`/`cx`/`cy`）

## 从源码编译桥接服务（Windows + MinGW-w64）

仓库不包含第三方 `OrbbecSDK` 源码/DLL 与私有驱动，如需自行编译 `orbbec_bridge.exe`：

1. 安装 [Orbbec SDK v1.x](https://github.com/orbbec/OrbbecSDK/releases)（`win_x64_release.zip`），解压至 `sdk\OrbbecSDK_v1.10.37\`。
2. 如设备管理器中 `USB\VID_2BC5&PID_0657` 缺少驱动，请安装 SDK 中 `Driver\` 目录下的 `SensorDriver_V4.3.0.22.exe` 并重新插拔 USB。
3. 在 PowerShell 中运行一键编译脚本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\bridge\build.ps1
```

也可以指定自定义 SDK 路径：

```powershell
.\bridge\build.ps1 -SdkRoot "D:\path\to\OrbbecSDK_v1.10.37\SDK"
```

也可以直接从 GitHub **Releases** 下载预编译的 `orbbec_bridge.exe`，放入 `bridge\` 目录并将官方 SDK `SDK\lib\*.dll` 复制到同目录即可运行。

## 主要功能

- **SDK 三流 + 3D 点云模式（默认，2×2 布局）**
  - `DEPTH` 深度图（`640×400 Y11 @ 30fps`）：`Turbo` / `Jet` / `灰度` 伪彩、距离上下限滑块（mm）、中心准星测距、鼠标悬停精确测距（mm）
  - `IR` 红外图（`640×400 Y10 @ 30fps`）：实时红外增益调节
  - `COLOR` 彩色图（`640×480 MJPG @ 30fps`）
  - `POINT CLOUD` 3D 点云图（零依赖 WebGL）：使用 SDK 出厂标定内参实时反投影、XYZ 坐标轴、左键旋转 / 右键或 Shift 平移 / 滚轮缩放、自动旋转、重置视角、点大小与采样步长滑块、导出标准 `.ply` 点云文件
  - 一键开关红外散斑激光器、分别导出 Depth / IR / Color PNG 截图
- **WebRTC RGB 模式**
  - 切换模式时自动释放/恢复摄像头占用，避免 `NotReadableError`
  - 左右拆分 (SBS)、红青立体、左右绝对差异、UVC 硬件参数调节、十字准星/网格/极线叠加、实时 RGB 直方图、冻结帧、截图与 WebM 录像
