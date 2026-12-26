# Video Cuter

一款纯浏览器本地运行的极速视频切片与合并工作台：基于 `FFmpeg.wasm` 无损流复制与 `WaveSurfer.js` 交互音频波形，无需上传文件、无重编码画质损耗，开箱即用。

- 在线演示（GitHub Pages）：https://tomfocker.github.io/video-cuter/

## 核心特性

- **100% 本地纯净运行**：视频导入、波形解析、分段截取、多视频拼接、WAV 音频提取与**画面红框审片标注**全部在浏览器内完成，零上传、默认零外部后端请求。
- **双模式专业暗黑工作台**：
  - **剪辑工作台**：`FFmpeg.wasm` 无损流复制（`-c copy` + `ffconcat`）分段与合并导出、`WaveSurfer.js` 波形选区边缘防重叠吸附、`Space`/`←→`/`I`/`O` 专业播控快捷键、可折叠任务日志抽屉。
  - **审片标注模式**：直接在视频画面拖拽画红框、目标移位框（自动算像素偏移 Δx/Δy）、黄色箭头、自由画笔与三分/12格参考网格，支持单帧步进（`,` / `.`）、按状态筛选、一键将批注转入剪辑队列，以及纯浏览器零依赖导出 **全中文离线 HTML 审片报告**、**带高清红框截图 Word (`.docx`)**、**Markdown (`.md`)** 与 **微信修改清单**。
- **可选 OpenTTS / 外部语音引擎插件**：默认关闭、按需懒加载（`src/plugins/speech/`）。原生对接本机 **OpenTTS Studio（端口 `8765`）**：
  - 语音转字幕：支持 `Qwen3-ASR + ForcedAligner` 异步带时间戳字幕与真实 SRT 导出（以及 `SenseVoice` 快速纯文本），支持划词选区裁剪、智能去水词、双语翻译与**审片模式一键引用当前时间点台词**。
  - OpenTTS 配音合成：自动读取已安装模型与音色（豆包严格传 `style_id`），支持本地合成试听、WebAudio 实测精确时长与下载。
  - 兼容标准 OpenAI / FunASR `/v1/audio/transcriptions` 外部 HTTP 服务。

## 快速开始

### 1. 本地运行（含审片模式 & OpenTTS 同源代理）

```powershell
# 推荐：零依赖 Node 开发服（默认 5173 端口并开启 /api/opentts -> 127.0.0.1:8765 同源代理，零跨域）
.\scripts\dev.ps1
```

或使用任意静态服务（如 `python -m http.server 5173`）：

- 纯净剪辑 + 审片工作台：`http://127.0.0.1:5173/`
- 启动时直接启用 OpenTTS / 语音插件：`http://127.0.0.1:5173/?plugins=speech`（插件引擎地址填 `/api/opentts` 或 `http://127.0.0.1:8765`）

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
