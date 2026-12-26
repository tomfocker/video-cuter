# Video Cuter

一款纯浏览器本地运行的极速视频切片与合并工作台：基于 `FFmpeg.wasm` 无损流复制与 `WaveSurfer.js` 交互音频波形，无需上传文件、无重编码画质损耗，开箱即用。

- 在线演示（GitHub Pages）：https://tomfocker.github.io/video-cuter/

## 核心特性

- **100% 本地纯净运行**：视频导入、波形解析、分段截取、多视频拼接与 WAV 音频提取全部在浏览器内完成，零上传、默认零外部后端请求。
- **极速无损流复制**：分段导出与多片段合并统一采用 `-c copy` + `ffconcat` 清单拼接，不触发重编码。
- **现代暗黑剪辑工作台**：零公网 CSS/图标框架依赖（原生 Design Tokens + 内置 SVG 图标），支持 `Space` 播控、`←/→` 微调、`I/O` 入出点快捷标记、波形边缘防重叠吸附与可折叠任务日志抽屉。
- **可选外部语音插件（预留 OpenTTS 接入）**：将原 `full/` 版本的语音转文字、划词选区裁剪、SRT/双语字幕导出与 LLM 去水词抽离为按需懒加载插件（`src/plugins/speech/`），默认关闭，可在右上角「扩展插件」中开启并配置外部引擎适配器。
- **多模式工作台底座**：内置 `workbench-modes.js` 模式注册表与 `plugin-host.js` 插槽机制，便于后续扩展审片标注等新模式。

## 快速开始

### 1. 本地静态运行（零构建）

```bash
python -m http.server 4173
```

或 Windows PowerShell 直接运行：

```powershell
.\scripts\dev.ps1
```

浏览器打开：

- 纯净剪辑工作台：`http://127.0.0.1:4173/`
- 启动时直接开启外部语音插件：`http://127.0.0.1:4173/?plugins=speech`

### 2. Docker 静态部署（内置 FFmpeg / WaveSurfer 静态资源）

镜像基于 `caddy:2-alpine`，构建时已将 `FFmpeg.wasm` 与 `WaveSurfer.js` 预置到同源 `/vendor/` 目录，国内与离线环境首屏加载更稳：

```bash
docker build -t video-cuter:latest .
docker run --rm -p 8080:8000 video-cuter:latest
```

打开 `http://127.0.0.1:8080/` 即可使用。

## 目录结构

```text
video-cuter/
├── index.html                  # 统一暗黑剪辑工作台入口（零 UI CDN）
├── config.js                   # 运行时配置（镜像源与插件默认开关）
├── styles/                     # 模块化原生 CSS Design System（tokens / base / layout / components）
├── src/
│   ├── bootstrap.js            # 统一启动器（多源回退加载 WaveSurfer 后启动核心）
│   ├── main.js                 # 工作台装配、事件接线与插件宿主初始化
│   ├── core/                   # 纯浏览器核心（状态/事件总线/波形/导出/FFmpeg/模式与插件宿主）
│   ├── ui/                     # 零依赖 UI 组件（内置 SVG 图标/播控条/任务抽屉/弹窗/Toast）
│   └── plugins/speech/         # 可选外部语音与字幕插件（OpenAI 兼容适配器 + 预留 OpenTTS 适配器）
├── deploy/config.docker.js     # Docker 镜像内置 /vendor/ 资源配置
├── scripts/
│   ├── build-static.mjs        # 打包纯净静态产物（dist/pages），供 GitHub Pages 发布
│   └── dev.ps1                 # Windows 本地开发起服脚本
├── tests/                      # Node 原生自动化测试（node --test tests/*.test.mjs）
├── Caddyfile                   # 纯静态文件服务配置
└── Dockerfile                  # 唯一前端镜像构建文件
```

## 自定义资源镜像与运行时配置

浏览器侧 `FFmpeg.wasm` 与 `WaveSurfer.js` 默认按顺序走 `jsDelivr` → `unpkg`，并通过浏览器 `Cache API` 持久化缓存。如需自定义内网镜像或默认开启外部语音插件，可在 `config.js` 或部署前注入 `window.__CUT_CONFIG__`：

```js
window.__CUT_CONFIG__ = {
    ffmpegPackageBaseUrls: ['https://your-mirror.example/@ffmpeg/ffmpeg@0.12.15/dist/umd'],
    ffmpegCoreBaseUrls: ['https://your-mirror.example/@ffmpeg/core@0.12.10/dist/umd'],
    wavesurferBaseUrls: ['https://your-mirror.example/wavesurfer.js@7/dist'],
    plugins: {
        speech: false
    },
    speechEngine: {
        provider: 'openai-compatible', // 或 'opentts'
        endpoint: ''
    }
};
```

## 自动化测试与构建

```bash
# 运行全部自动化测试
node --test tests/*.test.mjs

# 构建纯净静态发布目录（输出到 dist/pages）
node scripts/build-static.mjs --out dist/pages
```

## GitHub Actions

- [pages.yml](.github/workflows/pages.yml)：推送到 `main` 自动执行 `scripts/build-static.mjs` 并仅将纯净静态目录 `dist/pages` 发布到 GitHub Pages（首次启用请在仓库 `Settings > Pages` 将 Source 设为 `GitHub Actions`）。
- [dockerhub.yml](.github/workflows/dockerhub.yml)：推送到 `main` 或打 `v*` 标签自动构建发布 `tomfocker/video-cuter`（需在仓库配置 `DOCKERHUB_USERNAME` 与 `DOCKERHUB_TOKEN`）。
- [ci.yml](.github/workflows/ci.yml)：每次 push / PR 自动执行测试与静态打包校验。
