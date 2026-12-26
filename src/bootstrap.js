import { getRuntimeAssetConfig } from './core/runtime-config.js';

async function importWaveSurferBundle() {
    const { wavesurferBaseUrls } = getRuntimeAssetConfig();
    let lastError = null;

    for (const baseUrl of wavesurferBaseUrls) {
        try {
            const [waveSurferModule, regionsModule, timelineModule, hoverModule] = await Promise.all([
                import(`${baseUrl}/wavesurfer.esm.js`),
                import(`${baseUrl}/plugins/regions.esm.js`),
                import(`${baseUrl}/plugins/timeline.esm.js`),
                import(`${baseUrl}/plugins/hover.esm.js`)
            ]);

            window.WaveSurfer = waveSurferModule.default;
            window.RegionsPlugin = regionsModule.default;
            window.TimelinePlugin = timelineModule.default;
            window.HoverPlugin = hoverModule.default;
            return;
        } catch (error) {
            lastError = error;
            console.warn(`[assets] WaveSurfer load failed from ${baseUrl}:`, error);
        }
    }

    throw lastError || new Error('WaveSurfer 资源加载失败');
}

async function bootstrap() {
    await importWaveSurferBundle();
    await import('./main.js');
}

bootstrap().catch((error) => {
    console.error('Failed to load frontend bootstrap:', error);
    const fallback = document.getElementById('engineStatusText');
    if (fallback) fallback.textContent = '前端资源加载失败';
    if (window.location.protocol === 'file:') {
        alert('请通过本地 HTTP 服务运行（例如 python -m http.server 4173），以支持浏览器 ES Module 加载。');
    }
});
