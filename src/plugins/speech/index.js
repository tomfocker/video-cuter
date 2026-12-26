import { SpeechState } from './state.js';
import {
    getSpeechEngine,
    listSpeechEngines,
    normalizeBaseUrl,
    buildServerHelpState
} from './engine-adapter.js';
import { downloadSrt, downloadBilingualSrt } from './srt.js';
import {
    bindTranscriptionContext,
    renderTranscriptionText,
    updateTranscriptionHighlight,
    setSelectionMode,
    clearPendingSelections,
    confirmPendingSelections,
    resetTranscriptionState
} from './transcription.js';
import { bindLlmContext, callLLM, removeFillerWords, translateToBilingual } from './llm.js';
import { escapeHTML } from '../../core/utils.js';

function removeTranscriptionResultAtIndex(idx) {
    const nextResults = {};
    Object.entries(SpeechState.transcriptionResults).forEach(([key, value]) => {
        const numericKey = Number(key);
        if (!Number.isInteger(numericKey)) {
            nextResults[key] = value;
            return;
        }
        if (numericKey < idx) nextResults[numericKey] = value;
        else if (numericKey > idx) nextResults[numericKey - 1] = value;
    });
    SpeechState.transcriptionResults = nextResults;
}

function clearTranscriptionView() {
    SpeechState.transcriptionResult = null;
    SpeechState.bilingualSrtContent = null;
    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];
    SpeechState.pendingPreviewRegion = null;
    SpeechState.isPreviewMode = false;
    SpeechState.isResetState = false;
    SpeechState.deletionMap.clear();

    document.getElementById('transcriptionEmpty')?.classList.remove('is-hidden');
    document.getElementById('transcriptionContent')?.classList.add('is-hidden');
    document.getElementById('transcriptionLoading')?.classList.add('is-hidden');
    const textEl = document.getElementById('transcriptionText');
    if (textEl) textEl.textContent = '';
    document.getElementById('downloadBilingualSrtBtn')?.classList.add('is-hidden');
}

function setConnectionStatus(text, tone = 'neutral') {
    const el = document.getElementById('connectionStatus');
    if (!el) return;
    el.textContent = text;
    el.className = `form-status is-${tone}`;
    el.classList.remove('is-hidden');
}

function renderServerHelp(baseUrl = SpeechState.serverApiUrl, errorMessage = '') {
    const summary = document.getElementById('serverHelpSummary');
    const list = document.getElementById('serverHelpList');
    if (!summary || !list) return;

    const help = buildServerHelpState(baseUrl, errorMessage, SpeechState.provider);
    summary.textContent = help.summary;
    list.innerHTML = help.items.map((item) => `<li>${escapeHTML(item)}</li>`).join('');
}

export default {
    id: 'speech',
    name: '外部语音与字幕引擎',

    async mount(ctx) {
        bindTranscriptionContext(ctx);
        bindLlmContext(ctx);

        const icon = ctx.ui.icon;
        const unsubscribers = [];

        const updateTranscribeStatus = () => {
            const btn = document.getElementById('transcribeBtn');
            const dot = document.getElementById('speechEngineDot');
            const hint = document.getElementById('transcribeStatus');
            if (!btn) return;

            const hasVideo = ctx.AppState.currentVideoIndex !== -1 && Boolean(ctx.AppState.wavesurfer);
            if (!hasVideo) {
                btn.disabled = true;
                if (dot) dot.dataset.state = SpeechState.serverReady ? 'ready' : 'idle';
                if (hint) hint.textContent = '导入视频后可发起语音转文字';
                return;
            }

            if (SpeechState.serverReady) {
                btn.disabled = false;
                if (dot) dot.dataset.state = 'ready';
                const modelLabel = SpeechState.serverInfo?.model ? ` · ${SpeechState.serverInfo.model}` : '';
                if (hint) hint.textContent = `引擎就绪${modelLabel}`;
                return;
            }

            btn.disabled = false;
            if (dot) dot.dataset.state = 'offline';
            if (hint) hint.textContent = SpeechState.serverApiUrl ? '未连上引擎，点右侧齿轮检查' : '未配置外部语音引擎';
        };

        const connectToServer = async () => {
            const endpoint = normalizeBaseUrl(SpeechState.serverApiUrl);
            if (!endpoint) {
                SpeechState.serverReady = false;
                SpeechState.serverInfo = null;
                setConnectionStatus('请先填写外部语音引擎地址', 'warning');
                renderServerHelp(endpoint);
                updateTranscribeStatus();
                return false;
            }

            SpeechState.serverApiUrl = endpoint;
            setConnectionStatus('连接测试中...', 'neutral');
            renderServerHelp(endpoint);

            const adapter = getSpeechEngine(SpeechState.provider);
            try {
                const res = await adapter.checkHealth(endpoint, { locationLike: window.location });
                SpeechState.serverApiUrl = res.endpoint;
                SpeechState.serverReady = Boolean(res.ready);
                SpeechState.serverInfo = res.info;

                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('serverApiUrl', res.endpoint);
                    localStorage.setItem('speechEngineProvider', SpeechState.provider);
                }

                if (SpeechState.serverReady) {
                    setConnectionStatus(`✓ 已连接 ${res.endpoint} · ${res.info?.model || adapter.id}`, 'success');
                    renderServerHelp(res.endpoint);
                } else {
                    setConnectionStatus('服务在线，但模型尚未就绪', 'warning');
                    renderServerHelp(res.endpoint, 'HTTP 503');
                }
                updateTranscribeStatus();
                return SpeechState.serverReady;
            } catch (error) {
                SpeechState.serverReady = false;
                SpeechState.serverInfo = null;
                setConnectionStatus(`✗ 连接失败: ${error?.message || '未知错误'}`, 'error');
                renderServerHelp(endpoint, error?.message || '');
                updateTranscribeStatus();
                return false;
            }
        };

        const extractAudioForSpeech = async (videoFile, inputDir, audioOutput) => {
            try { await ctx.AppState.ffmpeg.createDir(inputDir); } catch (e) {}
            await ctx.AppState.ffmpeg.mount('WORKERFS', { files: [videoFile.file] }, inputDir);
            const inputPath = `${inputDir}/${videoFile.file.name}`;
            const args = ['-i', inputPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audioOutput];
            ctx.actions.log(`[外部语音插件 · 提取音频]: ffmpeg ${args.join(' ')}`, 'system');
            const code = await ctx.AppState.ffmpeg.exec(args);
            if (code !== 0) throw new Error('音频提取失败');
            const data = await ctx.AppState.ffmpeg.readFile(audioOutput);
            return new Blob([data.buffer], { type: 'audio/wav' });
        };

        const transcribeCurrentVideo = async () => {
            if (ctx.AppState.currentVideoIndex === -1) {
                ctx.actions.toast('请先导入视频', 'warning');
                return;
            }
            if (!ctx.AppState.ffmpeg) {
                ctx.actions.toast('FFmpeg 内核正在加载，请稍候', 'warning');
                return;
            }
            if (!normalizeBaseUrl(SpeechState.serverApiUrl)) {
                ctx.ui.openModal('serverSettingsModal');
                renderServerHelp('');
                ctx.actions.toast('请先配置外部语音引擎地址', 'info');
                return;
            }

            const ready = SpeechState.serverReady || (await connectToServer());
            if (!ready) {
                ctx.ui.openModal('serverSettingsModal');
                ctx.actions.toast('外部语音引擎不可用，请检查配置', 'error');
                return;
            }

            ctx.slots.activateInspectorTab('transcript');
            const loadingEl = document.getElementById('transcriptionLoading');
            const emptyEl = document.getElementById('transcriptionEmpty');
            const contentEl = document.getElementById('transcriptionContent');
            const loadingText = document.getElementById('transcriptionLoadingText');
            const progressEl = document.getElementById('whisperProgress');
            const btn = document.getElementById('transcribeBtn');

            emptyEl?.classList.add('is-hidden');
            contentEl?.classList.add('is-hidden');
            loadingEl?.classList.remove('is-hidden');
            if (btn) btn.disabled = true;
            if (progressEl) progressEl.style.width = '12%';

            const videoIndex = ctx.AppState.currentVideoIndex;
            const inputDir = `/speech_input_${videoIndex}`;
            const audioOutput = `speech_audio_${videoIndex}.wav`;

            try {
                if (loadingText) loadingText.textContent = '正在本地提取 16kHz 音频...';
                const audioBlob = await extractAudioForSpeech(ctx.AppState.videoFiles[videoIndex], inputDir, audioOutput);
                if (progressEl) progressEl.style.width = '45%';

                if (loadingText) loadingText.textContent = '正在调用外部语音引擎识别...';
                const adapter = getSpeechEngine(SpeechState.provider);
                const result = await adapter.transcribe(audioBlob, { endpoint: SpeechState.serverApiUrl });
                if (progressEl) progressEl.style.width = '100%';

                SpeechState.transcriptionResults[videoIndex] = result;
                SpeechState.transcriptionResult = result;
                renderTranscriptionText(result);
                ctx.actions.log(`语音识别完成，共 ${result.displayChunks.length} 条字幕片段`, 'success');
                ctx.actions.toast(`识别完成，共 ${result.displayChunks.length} 条字幕`, 'success');
            } catch (error) {
                ctx.actions.log(`[语音识别失败] ${error.message}`, 'error');
                ctx.actions.toast(`识别失败: ${error.message}`, 'error');
                const textEl = document.getElementById('transcriptionText');
                if (textEl) {
                    textEl.innerHTML = `<div class="form-status is-error">识别失败: ${escapeHTML(error.message)}</div>`;
                }
                contentEl?.classList.remove('is-hidden');
            } finally {
                loadingEl?.classList.add('is-hidden');
                if (btn) btn.disabled = false;
                try { await ctx.AppState.ffmpeg.deleteFile(audioOutput); } catch (e) {}
                try { await ctx.AppState.ffmpeg.unmount(inputDir); } catch (e) {}
                try { await ctx.AppState.ffmpeg.deleteDir(inputDir); } catch (e) {}
                updateTranscribeStatus();
            }
        };

        // 1. 挂载播控条插件槽
        ctx.slots.mountToolbar('speech-controls', `
            <div class="transport-divider"></div>
            <div class="speech-toolbar-group">
                <button type="button" id="transcribeBtn" class="btn btn-xs btn-subtle-accent" title="调用外部语音引擎转文字">
                    <span id="speechEngineDot" class="status-dot" data-state="idle"></span>
                    ${icon('mic', 'icon icon-xs')}
                    <span>语音转文字</span>
                </button>
                <button type="button" id="serverSettingsBtn" class="btn-icon" title="外部语音引擎设置" aria-label="外部语音引擎设置">
                    ${icon('settings', 'icon icon-sm')}
                </button>
            </div>
        `);

        // 2. 挂载右侧检查器「语音字幕」Tab
        ctx.slots.registerInspectorTab({
            id: 'transcript',
            label: '语音字幕',
            iconName: 'file-text',
            element: `
                <div id="transcriptionPanel" class="transcript-pane">
                    <div class="pane-toolbar">
                        <span id="transcribeStatus" class="pane-status-text">未配置外部语音引擎</span>
                        <div class="pane-toolbar-actions">
                            <button type="button" id="openSpeechEngineFromTabBtn" class="btn btn-xs btn-ghost">${icon('plug', 'icon icon-xs')} 引擎</button>
                            <button type="button" id="llmSettingsBtn" class="btn btn-xs btn-ghost">${icon('bot', 'icon icon-xs')} LLM</button>
                            <button type="button" id="clearTranscriptionBtn" class="btn-icon btn-icon-danger" title="清除当前字幕">${icon('trash-2', 'icon icon-xs')}</button>
                        </div>
                    </div>

                    <div id="transcriptionEmpty" class="empty-inline">
                        <div class="empty-inline-icon">${icon('mic', 'icon icon-lg')}</div>
                        <p class="empty-inline-title">外部语音字幕工作流</p>
                        <p class="empty-inline-desc">接入外部 OpenAI 兼容识别服务或后续 OpenTTS 引擎，即可划词选区裁剪、智能去水词并导出 SRT。</p>
                        <div class="empty-inline-actions">
                            <button type="button" id="startTranscribeInlineBtn" class="btn btn-sm btn-primary">${icon('mic', 'icon icon-sm')} 开始语音转文字</button>
                        </div>
                    </div>

                    <div id="transcriptionLoading" class="empty-inline is-hidden">
                        <div class="spinner-ring">${icon('loader-2', 'icon icon-lg is-spin')}</div>
                        <p id="transcriptionLoadingText" class="empty-inline-title">正在处理语音...</p>
                        <div class="progress-track"><div id="whisperProgress" class="progress-fill" style="width:0%"></div></div>
                    </div>

                    <div id="transcriptionContent" class="transcript-content is-hidden">
                        <div class="transcript-mode-bar">
                            <div class="segmented-mini">
                                <button type="button" id="keepModeBtn" class="seg-btn is-active">保留模式</button>
                                <button type="button" id="excludeModeBtn" class="seg-btn">排除模式</button>
                            </div>
                            <span id="pendingSelectionCount" class="badge badge-success is-hidden">待保留 <span>0</span></span>
                            <span id="excludeSelectionCount" class="badge badge-danger is-hidden">待排除 <span>0</span></span>
                        </div>

                        <div id="transcriptionText" class="transcript-box"></div>

                        <div class="transcript-actions">
                            <div class="transcript-action-row">
                                <button type="button" id="clearPendingSelectionsBtn" class="btn btn-xs btn-ghost is-hidden">清空待选</button>
                                <button type="button" id="resetTranscriptionBtn" class="btn btn-xs btn-ghost">重置选区</button>
                                <button type="button" id="confirmSelectionsBtn" class="btn btn-xs btn-primary is-hidden">确认添加选区</button>
                            </div>
                            <div class="transcript-action-row">
                                <button type="button" id="removeFillerBtn" class="btn btn-xs btn-ghost">智能去水词</button>
                                <button type="button" id="translateBtn" class="btn btn-xs btn-ghost">双语翻译</button>
                                <button type="button" id="downloadSrtBtn" class="btn btn-xs btn-subtle-accent">下载 SRT</button>
                                <button type="button" id="downloadBilingualSrtBtn" class="btn btn-xs btn-subtle-success is-hidden">双语 SRT</button>
                            </div>
                        </div>
                    </div>
                </div>
            `
        });

        // 3. 挂载外部语音引擎 & LLM 设置弹窗
        const engineOptionsHtml = listSpeechEngines()
            .map((engine) => `<option value="${escapeHTML(engine.id)}">${escapeHTML(engine.label)}</option>`)
            .join('');

        ctx.slots.mountModal('speech-modals', `
            <div id="serverSettingsModal" class="modal-backdrop is-hidden" aria-hidden="true">
                <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="serverModalTitle">
                    <div class="modal-header">
                        <div>
                            <h3 id="serverModalTitle" class="modal-title">外部语音引擎配置</h3>
                            <p class="modal-subtitle">选择适配器并填入本地或远端语音识别服务地址。</p>
                        </div>
                        <button type="button" id="closeSettingsBtn" class="btn-icon" data-modal-close aria-label="关闭">${icon('x', 'icon')}</button>
                    </div>
                    <div class="modal-body">
                        <label class="field">
                            <span class="field-label">引擎适配器</span>
                            <select id="speechProviderSelect" class="input">${engineOptionsHtml}</select>
                        </label>
                        <label class="field">
                            <span class="field-label">服务根地址</span>
                            <input id="serverApiInput" type="text" class="input mono" placeholder="http://127.0.0.1:8000">
                        </label>
                        <div class="preset-row">
                            <button type="button" id="serverPresetLocalBtn" class="chip">本机 127.0.0.1:8000</button>
                            <button type="button" id="serverPresetBundleBtn" class="chip">端口 127.0.0.1:18000</button>
                            <button type="button" id="serverPresetProxyBtn" class="chip">当前页面同源</button>
                        </div>
                        <div class="help-box">
                            <div id="serverHelpSummary" class="help-summary"></div>
                            <ul id="serverHelpList" class="help-list"></ul>
                        </div>
                        <div id="connectionStatus" class="form-status is-hidden"></div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" id="testConnectionBtn" class="btn btn-sm btn-ghost">测试连接</button>
                        <button type="button" id="saveSettingsBtn" class="btn btn-sm btn-primary">保存并测试</button>
                    </div>
                </div>
            </div>

            <div id="llmSettingsModal" class="modal-backdrop is-hidden" aria-hidden="true">
                <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="llmModalTitle">
                    <div class="modal-header">
                        <div>
                            <h3 id="llmModalTitle" class="modal-title">LLM 辅助配置</h3>
                            <p class="modal-subtitle">用于智能去除语气水词与双语 SRT 字幕翻译。</p>
                        </div>
                        <button type="button" id="closeLlmSettingsBtn" class="btn-icon" data-modal-close aria-label="关闭">${icon('x', 'icon')}</button>
                    </div>
                    <div class="modal-body">
                        <label class="field">
                            <span class="field-label">API 地址</span>
                            <input id="llmApiUrl" type="text" class="input mono" placeholder="https://api.openai.com/v1">
                        </label>
                        <label class="field">
                            <span class="field-label">API Key</span>
                            <input id="llmApiKey" type="password" class="input mono" placeholder="sk-...">
                        </label>
                        <div class="field-grid">
                            <label class="field">
                                <span class="field-label">模型名称</span>
                                <input id="llmModel" type="text" class="input mono" placeholder="gpt-4o-mini">
                            </label>
                            <label class="field">
                                <span class="field-label">目标翻译语言</span>
                                <input id="llmTargetLang" type="text" class="input" placeholder="中文">
                            </label>
                        </div>
                        <div id="llmConnectionStatus" class="form-status is-hidden"></div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" id="testLlmConnectionBtn" class="btn btn-sm btn-ghost">测试连接</button>
                        <button type="button" id="saveLlmSettingsBtn" class="btn btn-sm btn-primary">保存配置</button>
                    </div>
                </div>
            </div>
        `);

        // 4. 绑定控件事件
        const openEngineModal = () => {
            const providerSelect = document.getElementById('speechProviderSelect');
            const input = document.getElementById('serverApiInput');
            if (providerSelect) providerSelect.value = SpeechState.provider;
            if (input) input.value = SpeechState.serverApiUrl;
            document.getElementById('connectionStatus')?.classList.add('is-hidden');
            renderServerHelp(SpeechState.serverApiUrl);
            ctx.ui.openModal('serverSettingsModal');
        };

        document.getElementById('transcribeBtn')?.addEventListener('click', transcribeCurrentVideo);
        document.getElementById('startTranscribeInlineBtn')?.addEventListener('click', transcribeCurrentVideo);
        document.getElementById('serverSettingsBtn')?.addEventListener('click', openEngineModal);
        document.getElementById('openSpeechEngineFromTabBtn')?.addEventListener('click', openEngineModal);

        document.getElementById('speechProviderSelect')?.addEventListener('change', (e) => {
            SpeechState.provider = e.target.value;
            const adapter = getSpeechEngine(SpeechState.provider);
            const input = document.getElementById('serverApiInput');
            if (input && !input.value.trim() && adapter?.defaultEndpoint) {
                input.value = adapter.defaultEndpoint;
            }
            renderServerHelp(input?.value || SpeechState.serverApiUrl);
        });

        document.getElementById('serverApiInput')?.addEventListener('input', (e) => {
            renderServerHelp(e.target.value);
        });

        document.getElementById('serverPresetLocalBtn')?.addEventListener('click', () => {
            const input = document.getElementById('serverApiInput');
            if (input) input.value = 'http://127.0.0.1:8000';
            renderServerHelp('http://127.0.0.1:8000');
        });
        document.getElementById('serverPresetBundleBtn')?.addEventListener('click', () => {
            const input = document.getElementById('serverApiInput');
            if (input) input.value = 'http://127.0.0.1:18000';
            renderServerHelp('http://127.0.0.1:18000');
        });
        document.getElementById('serverPresetProxyBtn')?.addEventListener('click', () => {
            const origin = window.location?.origin?.replace(/\/+$/, '') || '';
            const input = document.getElementById('serverApiInput');
            if (input) input.value = origin;
            renderServerHelp(origin);
        });

        document.getElementById('testConnectionBtn')?.addEventListener('click', () => {
            const inputVal = document.getElementById('serverApiInput')?.value.trim();
            if (inputVal !== undefined) SpeechState.serverApiUrl = inputVal;
            connectToServer();
        });

        document.getElementById('saveSettingsBtn')?.addEventListener('click', async () => {
            const inputVal = document.getElementById('serverApiInput')?.value.trim() || '';
            SpeechState.serverApiUrl = normalizeBaseUrl(inputVal);
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('serverApiUrl', SpeechState.serverApiUrl);
                localStorage.setItem('speechEngineProvider', SpeechState.provider);
            }
            ctx.ui.closeModal('serverSettingsModal');
            await connectToServer();
        });

        document.getElementById('llmSettingsBtn')?.addEventListener('click', () => {
            const apiUrlEl = document.getElementById('llmApiUrl');
            const apiKeyEl = document.getElementById('llmApiKey');
            const modelEl = document.getElementById('llmModel');
            const langEl = document.getElementById('llmTargetLang');
            if (apiUrlEl) apiUrlEl.value = SpeechState.llmConfig.apiUrl;
            if (apiKeyEl) apiKeyEl.value = SpeechState.llmConfig.apiKey;
            if (modelEl) modelEl.value = SpeechState.llmConfig.model;
            if (langEl) langEl.value = SpeechState.llmConfig.targetLang;
            document.getElementById('llmConnectionStatus')?.classList.add('is-hidden');
            ctx.ui.openModal('llmSettingsModal');
        });

        document.getElementById('testLlmConnectionBtn')?.addEventListener('click', async () => {
            const statusEl = document.getElementById('llmConnectionStatus');
            const apiUrl = document.getElementById('llmApiUrl')?.value.trim();
            const apiKey = document.getElementById('llmApiKey')?.value.trim();
            const model = document.getElementById('llmModel')?.value.trim();
            const targetLang = document.getElementById('llmTargetLang')?.value.trim();
            if (!apiUrl || !apiKey) return;

            if (statusEl) {
                statusEl.textContent = '测试连接中...';
                statusEl.className = 'form-status is-neutral';
                statusEl.classList.remove('is-hidden');
            }
            const original = { ...SpeechState.llmConfig };
            try {
                SpeechState.llmConfig = { apiUrl, apiKey, model, targetLang };
                await callLLM('Hello', 'You are a test assistant.');
                if (statusEl) {
                    statusEl.textContent = '✓ 连接成功';
                    statusEl.className = 'form-status is-success';
                }
            } catch (err) {
                if (statusEl) {
                    statusEl.textContent = `✗ 失败: ${err.message}`;
                    statusEl.className = 'form-status is-error';
                }
            } finally {
                SpeechState.llmConfig = original;
            }
        });

        document.getElementById('saveLlmSettingsBtn')?.addEventListener('click', () => {
            SpeechState.llmConfig.apiUrl = document.getElementById('llmApiUrl')?.value.trim() || '';
            SpeechState.llmConfig.apiKey = document.getElementById('llmApiKey')?.value.trim() || '';
            SpeechState.llmConfig.model = document.getElementById('llmModel')?.value.trim() || 'gpt-4o-mini';
            SpeechState.llmConfig.targetLang = document.getElementById('llmTargetLang')?.value.trim() || '中文';
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('llmApiUrl', SpeechState.llmConfig.apiUrl);
                localStorage.setItem('llmApiKey', SpeechState.llmConfig.apiKey);
                localStorage.setItem('llmModel', SpeechState.llmConfig.model);
                localStorage.setItem('llmTargetLang', SpeechState.llmConfig.targetLang);
            }
            ctx.ui.closeModal('llmSettingsModal');
            ctx.actions.toast('LLM 配置已保存', 'success', 2000);
        });

        document.getElementById('keepModeBtn')?.addEventListener('click', () => setSelectionMode('keep'));
        document.getElementById('excludeModeBtn')?.addEventListener('click', () => setSelectionMode('exclude'));
        document.getElementById('clearPendingSelectionsBtn')?.addEventListener('click', clearPendingSelections);
        document.getElementById('confirmSelectionsBtn')?.addEventListener('click', confirmPendingSelections);
        document.getElementById('resetTranscriptionBtn')?.addEventListener('click', resetTranscriptionState);
        document.getElementById('removeFillerBtn')?.addEventListener('click', removeFillerWords);
        document.getElementById('translateBtn')?.addEventListener('click', translateToBilingual);
        document.getElementById('downloadSrtBtn')?.addEventListener('click', () => {
            if (downloadSrt(SpeechState.transcriptionResult)) {
                ctx.actions.toast('SRT 字幕已下载', 'success', 2000);
            }
        });
        document.getElementById('downloadBilingualSrtBtn')?.addEventListener('click', () => {
            if (downloadBilingualSrt(SpeechState.bilingualSrtContent)) {
                ctx.actions.toast('双语 SRT 已下载', 'success', 2000);
            }
        });
        document.getElementById('clearTranscriptionBtn')?.addEventListener('click', () => {
            if (ctx.AppState.currentVideoIndex >= 0) {
                delete SpeechState.transcriptionResults[ctx.AppState.currentVideoIndex];
            }
            clearTranscriptionView();
            ctx.actions.toast('已清除当前字幕', 'info', 2000);
        });

        // 5. 订阅核心事件总线（零反向耦合）
        unsubscribers.push(
            ctx.events.on('video:switched', ({ index }) => {
                if (SpeechState.transcriptionResults[index]) {
                    SpeechState.transcriptionResult = SpeechState.transcriptionResults[index];
                    renderTranscriptionText(SpeechState.transcriptionResult);
                } else {
                    clearTranscriptionView();
                }
                updateTranscribeStatus();
            }),
            ctx.events.on('video:removed', ({ index }) => {
                removeTranscriptionResultAtIndex(index);
                updateTranscribeStatus();
            }),
            ctx.events.on('workspace:reset', () => {
                SpeechState.transcriptionResults = {};
                clearTranscriptionView();
                updateTranscribeStatus();
            }),
            ctx.events.on('waveform:decoded', () => {
                updateTranscribeStatus();
            }),
            ctx.events.on('region:created', ({ region, isRestoring }) => {
                const hasChunks = Boolean(SpeechState.transcriptionResult?.chunks?.length);
                if (!isRestoring && hasChunks) {
                    SpeechState.isPreviewMode = true;
                    SpeechState.pendingPreviewRegion = region;
                    updateTranscriptionHighlight();
                }
            }),
            ctx.events.on('region:updating', ({ region }) => {
                if (SpeechState.transcriptionResult?.chunks?.length) {
                    updateTranscriptionHighlight({ start: region.start, end: region.end });
                }
            }),
            ctx.events.on('region:updated', () => {
                SpeechState.isPreviewMode = false;
                SpeechState.pendingPreviewRegion = null;
                if (SpeechState.transcriptionResult?.chunks?.length) {
                    updateTranscriptionHighlight();
                }
            }),
            ctx.events.on('region:removed', () => {
                if (SpeechState.transcriptionResult?.chunks?.length) {
                    updateTranscriptionHighlight();
                }
            }),
            ctx.events.on('segments:cleared', () => {
                updateTranscriptionHighlight();
            })
        );

        updateTranscribeStatus();
        if (normalizeBaseUrl(SpeechState.serverApiUrl)) {
            connectToServer().catch(() => {});
        }

        return () => {
            unsubscribers.forEach((off) => off());
            ctx.actions.setSuppressRegionRender(false);
            bindTranscriptionContext(null);
            bindLlmContext(null);
        };
    }
};
