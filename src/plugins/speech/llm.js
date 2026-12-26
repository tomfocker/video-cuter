import { SpeechState } from './state.js';
import { getRenderableChunks, resolveSrtContent } from './srt.js';
import { renderTranscriptionText, updateTranscriptionHighlight } from './transcription.js';
import { escapeHTML } from '../../core/utils.js';

let pluginCtx = null;

export function bindLlmContext(ctx) {
    pluginCtx = ctx;
}

export async function callLLM(prompt, systemPrompt = 'You are a helpful assistant.') {
    if (!SpeechState.llmConfig.apiKey) {
        throw new Error('请先配置 LLM API Key');
    }
    const baseUrl = SpeechState.llmConfig.apiUrl.trim();
    const apiUrl = baseUrl.endsWith('/chat/completions')
        ? baseUrl
        : `${baseUrl.replace(/\/+$/, '')}/chat/completions`;

    const response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${SpeechState.llmConfig.apiKey}`
        },
        body: JSON.stringify({
            model: SpeechState.llmConfig.model,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: prompt }
            ],
            temperature: 0.3
        })
    });

    if (!response.ok) {
        throw new Error(`LLM API 调用失败: HTTP ${response.status}`);
    }
    const data = await response.json();
    return data.choices[0].message.content;
}

function renderMarkedTranscription() {
    const chunks = getRenderableChunks(SpeechState.transcriptionResult);
    if (chunks.length === 0) return;
    const textEl = document.getElementById('transcriptionText');
    if (!textEl) return;

    const iconFn = pluginCtx?.ui?.icon || (() => '');
    let html = `
        <div class="filler-toolbar">
            <span class="filler-hint">${iconFn('sparkles', 'icon icon-xs')} 点击词块切换删留，确认后自动生成保留片段</span>
            <div class="filler-actions">
                <button type="button" id="confirmDeletionsBtn" class="btn btn-xs btn-primary">${iconFn('check', 'icon icon-xs')} 确认应用</button>
                <button type="button" id="cancelMarksBtn" class="btn btn-xs btn-ghost">${iconFn('x', 'icon icon-xs')} 取消</button>
            </div>
        </div>
        <div id="markedTranscriptionContainer" class="marked-transcript-body">
    `;

    chunks.forEach((chunk, idx) => {
        if (!chunk.text) return;
        const isDeleted = SpeechState.deletionMap.has(idx);
        html += `<span class="filler-token ${isDeleted ? 'is-deleted' : ''}" data-start="${chunk.timestamp[0]}" data-end="${chunk.timestamp[1]}" data-idx="${idx}">${escapeHTML(chunk.text)}</span>`;
    });

    html += '</div>';
    textEl.innerHTML = html;

    textEl.querySelectorAll('.filler-token').forEach((span) => {
        span.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const tokenIdx = parseInt(span.dataset.idx, 10);
            if (SpeechState.deletionMap.has(tokenIdx)) {
                SpeechState.deletionMap.delete(tokenIdx);
                span.classList.remove('is-deleted');
            } else {
                SpeechState.deletionMap.add(tokenIdx);
                span.classList.add('is-deleted');
            }
        });
        span.addEventListener('mouseenter', () => {
            const start = parseFloat(span.dataset.start);
            const end = parseFloat(span.dataset.end);
            if (!Number.isNaN(start) && !Number.isNaN(end)) {
                pluginCtx?.actions?.highlightRegionAtTime(start, end);
            }
        });
        span.addEventListener('mouseleave', () => {
            if (SpeechState.isPreviewMode) return;
            pluginCtx?.actions?.clearHighlightRegion();
        });
    });

    document.getElementById('confirmDeletionsBtn')?.addEventListener('click', confirmDeletions);
    document.getElementById('cancelMarksBtn')?.addEventListener('click', () => {
        SpeechState.deletionMap.clear();
        renderTranscriptionText(SpeechState.transcriptionResult);
    });
}

function confirmDeletions() {
    const chunks = getRenderableChunks(SpeechState.transcriptionResult);
    if (chunks.length === 0) return;

    const appState = pluginCtx?.AppState;
    if (appState?.wsRegions) {
        appState.wsRegions.getRegions().forEach((r) => {
            if (!r.isHighlight) r.remove();
        });
    }
    if (appState && appState.currentVideoIndex >= 0 && appState.videoFiles[appState.currentVideoIndex]) {
        appState.videoFiles[appState.currentVideoIndex].segments = [];
    }

    const regionsToCreate = [];
    let currentRegion = null;

    for (let i = 0; i < chunks.length; i++) {
        if (!SpeechState.deletionMap.has(i)) {
            const [start, end] = chunks[i].timestamp;
            if (currentRegion === null) {
                currentRegion = { startIdx: i, endIdx: i, start, end };
            } else if (i === currentRegion.endIdx + 1) {
                currentRegion.endIdx = i;
                currentRegion.end = end;
            } else {
                regionsToCreate.push(currentRegion);
                currentRegion = { startIdx: i, endIdx: i, start, end };
            }
        }
    }
    if (currentRegion !== null) regionsToCreate.push(currentRegion);

    regionsToCreate.forEach((region) => pluginCtx?.actions?.addRegionAtTime(region.start, region.end));
    SpeechState.deletionMap.clear();
    pluginCtx?.actions?.renderAllSegments();
    updateTranscriptionHighlight();
    renderTranscriptionText(SpeechState.transcriptionResult);
    pluginCtx?.actions?.toast(`去水词完成，生成 ${regionsToCreate.length} 个保留片段`, 'success');
}

export async function removeFillerWords() {
    const chunks = getRenderableChunks(SpeechState.transcriptionResult);
    if (chunks.length === 0) {
        pluginCtx?.actions?.toast('暂无可用字幕内容', 'warning');
        return;
    }

    const btn = document.getElementById('removeFillerBtn');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '分析中...';
    }

    try {
        const chunkTexts = chunks.map((c, idx) => `${idx}|${c.text}`).join('\n');
        const llmResponse = await callLLM(
            `请仔细分析以下按行编号的语音识别文本片段，只标记那些明显是纯粹语气词或填充词的片段。只返回需要删除的行号，用英文逗号分隔，如果没有需要删除的，返回 "NONE"。\n\n文本片段（格式：行号|文本）：\n${chunkTexts}`,
            '你是一个非常谨慎的文本编辑助手。'
        );

        SpeechState.deletionMap = new Set();
        if (llmResponse.trim() !== 'NONE') {
            llmResponse
                .split(',')
                .map((s) => parseInt(s.trim(), 10))
                .filter((n) => !Number.isNaN(n) && n >= 0 && n < chunks.length)
                .forEach((idx) => SpeechState.deletionMap.add(idx));
        }

        renderMarkedTranscription();
        pluginCtx?.actions?.toast(`智能分析完成，标记了 ${SpeechState.deletionMap.size} 处疑似水词`, 'info');
    } catch (err) {
        pluginCtx?.actions?.log(`[LLM 去水词失败] ${err.message}`, 'error');
        pluginCtx?.actions?.toast(`分析失败: ${err.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '智能去水词';
        }
    }
}

export async function translateToBilingual() {
    if (getRenderableChunks(SpeechState.transcriptionResult).length === 0) {
        pluginCtx?.actions?.toast('暂无可用字幕内容', 'warning');
        return;
    }

    const btn = document.getElementById('translateBtn');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '翻译中...';
    }

    try {
        const srtContent = resolveSrtContent(SpeechState.transcriptionResult);
        if (!srtContent) throw new Error('无法生成 SRT 内容');

        const targetLang = SpeechState.llmConfig.targetLang || '中文';
        const translatedSrt = await callLLM(
            `请将以下 SRT 字幕翻译成${targetLang}，保持 SRT 格式不变。每一条字幕的内容部分要显示双语，格式为：原文\\n译文\n\nSRT 内容：\n${srtContent}`,
            `你是一个专业的字幕翻译助手。请将 SRT 字幕翻译成${targetLang}，并保持 SRT 格式不变。`
        );

        SpeechState.bilingualSrtContent = translatedSrt;
        document.getElementById('downloadBilingualSrtBtn')?.classList.remove('is-hidden');
        const textEl = document.getElementById('transcriptionText');
        if (textEl) {
            textEl.innerHTML = `
                <div class="bilingual-preview-head">已生成双语字幕预览（${escapeHTML(targetLang)}）</div>
                <pre class="bilingual-preview-code mono">${escapeHTML(translatedSrt.slice(0, 1200))}${translatedSrt.length > 1200 ? '\n...' : ''}</pre>
            `;
        }
        pluginCtx?.actions?.toast('双语字幕翻译完成', 'success');
    } catch (err) {
        pluginCtx?.actions?.log(`[LLM 翻译失败] ${err.message}`, 'error');
        pluginCtx?.actions?.toast(`翻译失败: ${err.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '双语翻译';
        }
    }
}
