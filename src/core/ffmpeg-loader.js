import { AppState } from './state.js';
import { events } from './events.js';
import { getRuntimeAssetConfig, buildAssetUrlCandidates } from './runtime-config.js';
import { resolveCachedAsset } from './asset-cache.js';

const FFMPEG_CACHE_NAME = 'ffmpeg-wasm-cache-v1';

function formatAssetLabel(url) {
    const parts = String(url || '').split('/');
    return parts[parts.length - 1] || url;
}

function logSystem(message, level = 'system') {
    events.emit('ffmpeg:log', { message, level });
}

export async function loadFFmpegEngine() {
    if (AppState.ffmpeg) {
        return AppState.ffmpeg;
    }

    const assetConfig = getRuntimeAssetConfig();
    AppState.ffmpegStatus = 'loading';
    events.emit('ffmpeg:status', { status: 'loading', label: '加载内核...', progress: 10 });
    logSystem('开始加载 FFmpeg.wasm 内核...');

    const fetchCached = async (urls, mimeType, extra = {}) => {
        const asset = await resolveCachedAsset({
            cacheName: FFMPEG_CACHE_NAME,
            urls,
            mimeType,
            ...extra
        });
        logSystem(`[${asset.fromCache ? '缓存命中' : '已下载'}] ${formatAssetLabel(asset.url)}`);
        return asset.objectUrl;
    };

    try {
        const ffmpegBlobURL = await fetchCached(
            buildAssetUrlCandidates(assetConfig.ffmpegPackageBaseUrls, 'ffmpeg.js'),
            'text/javascript',
            {
                cacheKeySuffix: '::patched',
                patcher: (js) => js.replace('new URL(e.p+e.u(814),e.b)', 'r.workerLoadURL')
            }
        );
        events.emit('ffmpeg:status', { status: 'loading', label: '初始化内核...', progress: 35 });

        await import(ffmpegBlobURL);

        const FFmpegWASM = window.FFmpegWASM;
        if (!FFmpegWASM) {
            throw new Error('FFmpeg WASM 模块未找到');
        }

        const instance = new FFmpegWASM.FFmpeg();
        instance.on('log', ({ message }) => {
            if (message && !message.startsWith('frame=')) {
                console.debug('[FFmpeg]', message);
            }
        });
        instance.on('progress', (p) => {
            const pct = Math.max(0, Math.min(100, Math.round((p?.progress || 0) * 100)));
            const status = AppState.ffmpegStatus === 'loading'
                ? 'loading'
                : (pct >= 100 ? 'ready' : 'busy');
            events.emit('ffmpeg:status', {
                status,
                progress: pct >= 100 ? 0 : pct
            });
        });

        const [workerLoadURL, coreURL, wasmURL] = await Promise.all([
            fetchCached(buildAssetUrlCandidates(assetConfig.ffmpegPackageBaseUrls, '814.ffmpeg.js'), 'text/javascript'),
            fetchCached(buildAssetUrlCandidates(assetConfig.ffmpegCoreBaseUrls, 'ffmpeg-core.js'), 'text/javascript'),
            fetchCached(buildAssetUrlCandidates(assetConfig.ffmpegCoreBaseUrls, 'ffmpeg-core.wasm'), 'application/wasm')
        ]);
        events.emit('ffmpeg:status', { status: 'loading', label: '启动引擎...', progress: 85 });

        await instance.load({ workerLoadURL, coreURL, wasmURL });

        AppState.ffmpeg = instance;
        AppState.ffmpegStatus = 'ready';
        events.emit('ffmpeg:status', { status: 'ready', label: '内核就绪', progress: 0 });
        logSystem('FFmpeg 内核加载成功，可离线极速流复制裁剪。', 'success');
        return instance;
    } catch (error) {
        AppState.ffmpegStatus = 'error';
        events.emit('ffmpeg:status', { status: 'error', label: '内核加载失败', progress: 0 });
        logSystem(`[错误] FFmpeg 加载失败: ${error.message}`, 'error');
        throw error;
    }
}
