import { SpeechState } from './state.js';
import { getSpeechEngine, normalizeBaseUrl } from './engine-adapter.js';
import { downloadBlob, escapeHTML, formatTime } from '../../core/utils.js';

async function measureAudioBlobDuration(blob) {
    if (typeof AudioContext === 'undefined' && typeof webkitAudioContext === 'undefined') {
        return 0;
    }
    let audioCtx = null;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AudioCtx();
        const arrayBuf = await blob.arrayBuffer();
        const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
        return Number.isFinite(decoded?.duration) ? decoded.duration : 0;
    } catch (error) {
        return 0;
    } finally {
        if (audioCtx) {
            try { await audioCtx.close(); } catch (e) {}
        }
    }
}

export function renderTtsPanelMarkup(icon) {
    return `
        <div id="openttsTtsPane" class="tts-pane is-hidden">
            <div id="ttsNotOpenTtsHint" class="help-box is-hidden">
                <div class="help-summary">当前适配器不支持 TTS 配音</div>
                <p class="muted-note" style="margin:0">请点右上角「引擎」切回 <strong>OpenTTS Studio</strong>（默认 <code>http://127.0.0.1:8765</code> 或 <code>/api/opentts</code>）。</p>
            </div>

            <div class="tts-form">
                <div class="field-grid">
                    <label class="field">
                        <span class="field-label">TTS 模型</span>
                        <select id="ttsModelSelect" class="input input-sm">
                            <option value="">连接 OpenTTS 后自动加载</option>
                        </select>
                    </label>
                    <label class="field">
                        <span class="field-label">音色（style_id）</span>
                        <select id="ttsVoiceSelect" class="input input-sm">
                            <option value="">默认音色</option>
                        </select>
                    </label>
                </div>

                <div class="tts-speed-row">
                    <span class="field-label">语速 <strong id="ttsSpeedValue" class="mono">1.0×</strong></span>
                    <input id="ttsSpeedSlider" type="range" class="range-compact" style="width:120px" min="0.5" max="2.0" step="0.1" value="1.0">
                    <select id="ttsFormatSelect" class="rate-select mono" aria-label="输出格式">
                        <option value="wav" selected>WAV</option>
                        <option value="mp3">MP3</option>
                    </select>
                </div>

                <label class="field">
                    <div class="tts-label-bar">
                        <span class="field-label">配音文案</span>
                        <button type="button" id="ttsFillFromTranscriptBtn" class="btn-link">填入已识别字幕</button>
                    </div>
                    <textarea id="ttsInputText" class="review-textarea" rows="4" placeholder="输入需要配音的中文或英文台词，点击下方即可调用本机 OpenTTS Studio 合成并实测精确时长..."></textarea>
                </label>

                <div class="tts-action-row">
                    <button type="button" id="ttsRefreshCatalogBtn" class="btn btn-xs btn-ghost">刷新模型音色</button>
                    <button type="button" id="ttsSynthesizeBtn" class="btn btn-sm btn-primary">
                        ${icon('speaker', 'icon icon-sm')} <span id="ttsSynthesizeBtnLabel">合成配音</span>
                    </button>
                </div>
            </div>

            <div id="ttsResultCard" class="tts-result-card is-hidden">
                <div class="tts-result-head">
                    <span class="section-title">${icon('music', 'icon icon-xs')} 合成结果</span>
                    <span id="ttsDurationBadge" class="badge badge-success mono">00:00.000</span>
                </div>
                <audio id="ttsPreviewAudio" class="tts-audio-player" controls></audio>
                <div class="tts-result-actions">
                    <button type="button" id="ttsDownloadBtn" class="btn btn-xs btn-subtle-accent">
                        ${icon('download', 'icon icon-xs')} 下载配音音频
                    </button>
                </div>
            </div>
        </div>
    `;
}

export function bindTtsPanelController(ctx, { openEngineModal }) {
    function syncModelVoices() {
        const modelSel = document.getElementById('ttsModelSelect');
        const voiceSel = document.getElementById('ttsVoiceSelect');
        if (!modelSel || !voiceSel) return;

        const selectedModelId = modelSel.value;
        const selectedModel = SpeechState.ttsCatalog.models.find((m) => m.id === selectedModelId);
        const isDoubao = selectedModel?.adapter === 'doubao_web' || /doubao/i.test(selectedModelId);

        const voiceList = isDoubao && SpeechState.ttsCatalog.doubaoVoices.length > 0
            ? SpeechState.ttsCatalog.doubaoVoices
            : SpeechState.ttsCatalog.voices;

        const prevVoice = voiceSel.value;
        const options = ['<option value="">默认音色</option>'].concat(
            voiceList.map((v) => `<option value="${escapeHTML(v.value)}">${escapeHTML(v.label)}</option>`)
        );
        voiceSel.innerHTML = options.join('');
        if (prevVoice && voiceList.some((v) => v.value === prevVoice)) {
            voiceSel.value = prevVoice;
        }
    }

    function renderCatalogOptions() {
        const notOpenTts = SpeechState.provider !== 'opentts';
        document.getElementById('ttsNotOpenTtsHint')?.classList.toggle('is-hidden', !notOpenTts);

        const modelSel = document.getElementById('ttsModelSelect');
        if (!modelSel) return;

        const prev = modelSel.value;
        if (SpeechState.ttsCatalog.models.length === 0) {
            modelSel.innerHTML = '<option value="">请先连接 OpenTTS Studio</option>';
        } else {
            modelSel.innerHTML = SpeechState.ttsCatalog.models
                .map((m) => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.label)}</option>`)
                .join('');
            if (prev && SpeechState.ttsCatalog.models.some((m) => m.id === prev)) {
                modelSel.value = prev;
            }
        }
        syncModelVoices();
    }

    async function refreshCatalog({ silent = false } = {}) {
        if (SpeechState.provider !== 'opentts') {
            renderCatalogOptions();
            return;
        }
        const endpoint = normalizeBaseUrl(SpeechState.serverApiUrl);
        if (!endpoint) {
            renderCatalogOptions();
            return;
        }
        const adapter = getSpeechEngine('opentts');
        if (typeof adapter?.listCatalog !== 'function') return;

        try {
            const catalog = await adapter.listCatalog({ endpoint, apiKey: SpeechState.apiKey });
            SpeechState.ttsCatalog = catalog;
            renderCatalogOptions();
            if (!silent) {
                ctx.actions.toast(`已加载 ${catalog.models.length} 个模型、${catalog.voices.length + catalog.doubaoVoices.length} 个音色`, 'success', 2200);
            }
        } catch (error) {
            if (!silent) {
                ctx.actions.toast(`获取模型列表失败: ${error.message}`, 'error');
            }
        }
    }

    document.getElementById('ttsModelSelect')?.addEventListener('change', syncModelVoices);

    document.getElementById('ttsSpeedSlider')?.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 1;
        const label = document.getElementById('ttsSpeedValue');
        if (label) label.textContent = `${val.toFixed(1)}×`;
    });

    document.getElementById('ttsFillFromTranscriptBtn')?.addEventListener('click', () => {
        const text = SpeechState.transcriptionResult?.text?.trim();
        if (!text) {
            ctx.actions.toast('当前视频尚未识别字幕文本', 'info', 2000);
            return;
        }
        const input = document.getElementById('ttsInputText');
        if (input) input.value = text;
    });

    document.getElementById('ttsRefreshCatalogBtn')?.addEventListener('click', () => refreshCatalog({ silent: false }));

    document.getElementById('ttsSynthesizeBtn')?.addEventListener('click', async () => {
        if (SpeechState.provider !== 'opentts') {
            openEngineModal();
            ctx.actions.toast('请先切换为 OpenTTS Studio 适配器', 'warning');
            return;
        }
        const endpoint = normalizeBaseUrl(SpeechState.serverApiUrl);
        if (!endpoint) {
            openEngineModal();
            ctx.actions.toast('请先配置 OpenTTS 服务地址', 'info');
            return;
        }
        const model = document.getElementById('ttsModelSelect')?.value;
        const voice = document.getElementById('ttsVoiceSelect')?.value || '';
        const speed = parseFloat(document.getElementById('ttsSpeedSlider')?.value || '1.0');
        const responseFormat = document.getElementById('ttsFormatSelect')?.value || 'wav';
        const input = document.getElementById('ttsInputText')?.value.trim() || '';

        if (!model) {
            ctx.actions.toast('请先连接并刷新可用的 OpenTTS 模型', 'warning');
            return;
        }
        if (!input) {
            ctx.actions.toast('请先输入配音文案', 'warning');
            return;
        }

        const btn = document.getElementById('ttsSynthesizeBtn');
        const label = document.getElementById('ttsSynthesizeBtnLabel');
        if (btn) btn.disabled = true;
        if (label) label.textContent = '合成中...';

        try {
            const adapter = getSpeechEngine('opentts');
            const result = await adapter.synthesize({
                endpoint,
                apiKey: SpeechState.apiKey,
                model,
                input,
                voice,
                speed,
                responseFormat
            });

            if (SpeechState.ttsResult?.objectUrl) {
                URL.revokeObjectURL(SpeechState.ttsResult.objectUrl);
            }
            const duration = await measureAudioBlobDuration(result.blob);
            const objectUrl = URL.createObjectURL(result.blob);
            SpeechState.ttsResult = {
                ...result,
                duration,
                objectUrl
            };

            const card = document.getElementById('ttsResultCard');
            const audioEl = document.getElementById('ttsPreviewAudio');
            const durBadge = document.getElementById('ttsDurationBadge');
            if (audioEl) audioEl.src = objectUrl;
            if (durBadge) durBadge.textContent = duration > 0 ? `实测 ${formatTime(duration)}` : '已生成';
            card?.classList.remove('is-hidden');
            ctx.actions.log(`[OpenTTS 配音] 模型 ${result.model} 合成成功（实测时长 ${formatTime(duration)}）`, 'success');
            ctx.actions.toast('配音合成完成，可直接试听或下载', 'success');
        } catch (error) {
            ctx.actions.log(`[OpenTTS 配音失败] ${error.message}`, 'error');
            ctx.actions.toast(`配音合成失败: ${error.message}`, 'error');
        } finally {
            if (btn) btn.disabled = false;
            if (label) label.textContent = '合成配音';
        }
    });

    document.getElementById('ttsDownloadBtn')?.addEventListener('click', () => {
        if (!SpeechState.ttsResult?.blob) return;
        const ext = SpeechState.ttsResult.format || 'wav';
        downloadBlob(SpeechState.ttsResult.blob, `opentts_dub_${Date.now()}.${ext}`);
    });

    renderCatalogOptions();
    return {
        refreshCatalog,
        renderCatalogOptions,
        cleanup() {
            if (SpeechState.ttsResult?.objectUrl) {
                URL.revokeObjectURL(SpeechState.ttsResult.objectUrl);
                SpeechState.ttsResult = null;
            }
        }
    };
}
