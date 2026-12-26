import { AppState } from './core/state.js';
import { events } from './core/events.js';
import { initDB } from './core/database.js';
import { loadFFmpegEngine } from './core/ffmpeg-loader.js';
import {
    setSwitchToVideoCallback,
    setSegmentActionHandlers,
    addRegionAtTime,
    highlightRegionAtTime,
    clearHighlightRegion,
    renderAllSegments,
    setSuppressRegionRender
} from './core/waveform.js';
import {
    switchToVideo,
    handleFileSelect,
    clearAllSegments,
    resetWorkspace,
    saveCurrentWorkspace,
    restoreWorkspace
} from './core/video.js';
import {
    processAudioExport,
    processMergeAudioExport,
    executeSmartVideoExport,
    exportSingleAudioSegment,
    exportSingleVideoSegment
} from './core/export.js';
import { registerMode } from './core/workbench-modes.js';
import { createPluginHost, resolveInitialPluginState } from './core/plugin-host.js';
import { initKeyboardShortcuts } from './core/shortcuts.js';
import { mountReviewMode } from './modes/review/index.js';
import { icon, hydrateIcons } from './ui/icons.js';
import { showToast } from './ui/toast.js';
import { openModal, closeModal, initModalDismissHandlers } from './ui/modal.js';
import { initTaskDrawer, setTaskDrawerOpen } from './ui/task-drawer.js';
import { initTransportControls } from './ui/transport.js';

setSwitchToVideoCallback(switchToVideo);
setSegmentActionHandlers({
    exportSingleAudio: exportSingleAudioSegment,
    exportSingleVideo: exportSingleVideoSegment
});
window.saveCurrentWorkspace = saveCurrentWorkspace;

function renderPluginManagerList(pluginHost) {
    const container = document.getElementById('pluginManagerList');
    if (!container) return;

    const catalog = pluginHost.listCatalog();
    container.innerHTML = catalog
        .map((plugin) => `
            <div class="plugin-card">
                <div class="plugin-card-info">
                    <div class="plugin-card-title">
                        <span>${plugin.name}</span>
                        <span class="badge ${plugin.enabled ? 'badge-success' : 'badge-muted'}">${plugin.enabled ? '已启用' : '未启用'}</span>
                    </div>
                    <p class="plugin-card-desc">${plugin.description}</p>
                </div>
                <label class="switch" aria-label="切换 ${plugin.name}">
                    <input type="checkbox" data-plugin-toggle="${plugin.id}" ${plugin.enabled ? 'checked' : ''}>
                    <span class="switch-track"></span>
                </label>
            </div>
        `)
        .join('');

    container.querySelectorAll('[data-plugin-toggle]').forEach((input) => {
        input.addEventListener('change', async () => {
            const id = input.dataset.pluginToggle;
            input.disabled = true;
            try {
                if (input.checked) {
                    await pluginHost.enablePlugin(id);
                    showToast('外部语音与字幕插件已启用', 'success');
                } else {
                    await pluginHost.disablePlugin(id);
                    showToast('外部语音与字幕插件已关闭', 'info');
                }
            } catch (error) {
                input.checked = !input.checked;
                showToast(`插件切换失败: ${error.message}`, 'error');
            } finally {
                input.disabled = false;
                renderPluginManagerList(pluginHost);
            }
        });
    });
}

function updateEmptyStateRestoreHint(savedWorkspace) {
    const hint = document.getElementById('savedWorkspaceHint');
    if (!hint) return;
    if (savedWorkspace?.videoFiles?.length > 0) {
        const totalSegments = savedWorkspace.videoFiles.reduce(
            (sum, v) => sum + (Array.isArray(v.segments) ? v.segments.length : 0),
            0
        );
        if (totalSegments > 0) {
            hint.textContent = `检测到上次本地记录（${savedWorkspace.videoFiles.length} 个视频 / ${totalSegments} 个片段），重新拖入同名文件将自动恢复选区`;
            hint.classList.remove('is-hidden');
            return;
        }
    }
    hint.classList.add('is-hidden');
}

export async function initApp() {
    hydrateIcons(document);
    initModalDismissHandlers();
    initTaskDrawer();
    initTransportControls();
    initKeyboardShortcuts();

    let transcriptProvider = null;

    registerMode({
        id: 'clip',
        label: '剪辑工作台',
        icon: 'scissors',
        description: '本地波形选区与无损流复制裁剪',
        order: 1,
        onActivate() {
            document.querySelector('#inspectorTabs [data-inspector-tab="segments"]')?.click();
        }
    });

    mountReviewMode({
        getTranscriptAtTime: (seconds) => (
            typeof transcriptProvider === 'function' ? transcriptProvider(seconds) : ''
        )
    });

    try {
        await initDB();
    } catch (error) {
        console.warn('[db] IndexedDB unavailable:', error);
    }

    const savedWorkspace = restoreWorkspace();
    if (savedWorkspace?.videoFiles?.length > 0) {
        AppState.savedWorkspaceData = savedWorkspace;
    }
    updateEmptyStateRestoreHint(savedWorkspace);

    const fileInput = document.getElementById('fileInput');
    const uploadSection = document.getElementById('uploadSection');
    const addVideoInput = document.getElementById('addVideoInput');
    const addVideoBtn = document.getElementById('addVideoBtn');
    const addVideoInlineBtn = document.getElementById('addVideoInlineBtn');
    const resetWorkspaceBtn = document.getElementById('resetWorkspaceBtn');
    const smartBatchVideoBtn = document.getElementById('smartBatchVideoBtn');
    const smartMergeVideoBtn = document.getElementById('smartMergeVideoBtn');
    const batchAudioBtn = document.getElementById('batchAudioBtn');
    const mergeAudioBtn = document.getElementById('mergeAudioBtn');
    const clearAllSegmentsBtn = document.getElementById('clearAllSegmentsBtn');
    const shortcutsBtn = document.getElementById('shortcutsBtn');
    const pluginsBtn = document.getElementById('pluginsBtn');
    const overlayOpenLogBtn = document.getElementById('overlayOpenLogBtn');
    const mediaDrawerToggle = document.getElementById('mediaDrawerToggle');
    const mediaDrawerBody = document.getElementById('mediaDrawerBody');

    if (uploadSection && fileInput) {
        uploadSection.addEventListener('click', (e) => {
            if (e.target.closest('button') || e.target === uploadSection || e.target.closest('.dropzone-card')) {
                fileInput.click();
            }
        });
        uploadSection.addEventListener('dragover', (e) => {
            e.preventDefault();
            uploadSection.classList.add('is-dragover');
        });
        uploadSection.addEventListener('dragleave', (e) => {
            if (!uploadSection.contains(e.relatedTarget)) {
                uploadSection.classList.remove('is-dragover');
            }
        });
        uploadSection.addEventListener('drop', (e) => {
            e.preventDefault();
            uploadSection.classList.remove('is-dragover');
            handleFileSelect(e.dataTransfer.files);
        });
        fileInput.addEventListener('change', (e) => {
            if (e.target.files?.length > 0) {
                handleFileSelect(e.target.files);
                fileInput.value = '';
            }
        });
    }

    const triggerAddVideo = () => addVideoInput?.click();
    addVideoBtn?.addEventListener('click', triggerAddVideo);
    addVideoInlineBtn?.addEventListener('click', triggerAddVideo);
    addVideoInput?.addEventListener('change', (e) => {
        if (e.target.files?.length > 0) {
            handleFileSelect(e.target.files);
            addVideoInput.value = '';
        }
    });

    mediaDrawerToggle?.addEventListener('click', () => {
        const collapsed = mediaDrawerBody?.classList.toggle('is-hidden');
        mediaDrawerToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        mediaDrawerToggle.classList.toggle('is-collapsed', Boolean(collapsed));
    });

    resetWorkspaceBtn?.addEventListener('click', resetWorkspace);
    clearAllSegmentsBtn?.addEventListener('click', clearAllSegments);
    shortcutsBtn?.addEventListener('click', () => openModal('shortcutsModal'));
    overlayOpenLogBtn?.addEventListener('click', () => setTaskDrawerOpen(true));

    smartBatchVideoBtn?.addEventListener('click', async () => {
        const segmentsWithFiles = AppState.allSegments.map((s) => ({
            ...s,
            videoFile: AppState.videoFiles[s.videoIndex].file
        }));
        await executeSmartVideoExport(
            segmentsWithFiles,
            AppState.allSegments.map((_, i) => i + 1),
            false
        );
    });

    smartMergeVideoBtn?.addEventListener('click', async () => {
        const segmentsWithFiles = AppState.allSegments.map((s) => ({
            ...s,
            videoFile: AppState.videoFiles[s.videoIndex].file
        }));
        await executeSmartVideoExport(segmentsWithFiles, [], true);
    });

    batchAudioBtn?.addEventListener('click', async () => {
        for (let i = 0; i < AppState.allSegments.length; i++) {
            const seg = AppState.allSegments[i];
            await processAudioExport(AppState.videoFiles[seg.videoIndex].file, [seg], [i + 1]);
        }
    });

    mergeAudioBtn?.addEventListener('click', async () => {
        await processMergeAudioExport(AppState.allSegments);
    });

    const pluginHost = createPluginHost(() => ({
        AppState,
        events,
        actions: {
            addRegionAtTime,
            highlightRegionAtTime,
            clearHighlightRegion,
            clearAllSegments,
            renderAllSegments,
            switchToVideo,
            saveCurrentWorkspace,
            setSuppressRegionRender,
            registerTranscriptProvider: (fn) => {
                transcriptProvider = fn;
                return () => {
                    if (transcriptProvider === fn) transcriptProvider = null;
                };
            },
            getVideoPlayer: () => document.getElementById('videoPlayer'),
            log: (message, level = 'system') => events.emit('ffmpeg:log', { message, level }),
            toast: showToast
        },
        ui: {
            icon,
            hydrateIcons,
            openModal,
            closeModal
        }
    }));

    pluginHost.bindBuiltInTabs();
    pluginHost.registerPlugin({
        id: 'speech',
        name: 'OpenTTS / 外部语音与字幕引擎',
        description: '接入本机 OpenTTS Studio（端口 8765：Qwen3-ASR 带时间戳字幕 + 本地/豆包配音合成）或 OpenAI 兼容识别服务。',
        load: () => import('./plugins/speech/index.js')
    });

    pluginsBtn?.addEventListener('click', () => {
        renderPluginManagerList(pluginHost);
        openModal('pluginsModal');
    });

    events.on('plugin:changed', () => {
        const activeCount = pluginHost.listCatalog().filter((p) => p.enabled).length;
        const badge = document.getElementById('pluginsActiveDot');
        if (badge) badge.classList.toggle('is-hidden', activeCount === 0);
    });

    const initialPlugins = resolveInitialPluginState({
        runtimeConfig: window.__CUT_CONFIG__ || {},
        search: window.location?.search || ''
    });

    for (const pluginId of initialPlugins) {
        try {
            await pluginHost.enablePlugin(pluginId, { persist: false });
        } catch (error) {
            console.warn(`[plugins] failed to auto-enable "${pluginId}":`, error);
        }
    }

    loadFFmpegEngine().catch(() => {});
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}
