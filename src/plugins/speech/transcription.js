import { SpeechState } from './state.js';
import { getRenderableChunks } from './srt.js';
import { escapeHTML } from '../../core/utils.js';

let pluginCtx = null;

export function bindTranscriptionContext(ctx) {
    pluginCtx = ctx;
}

export function mergeSelections(selections) {
    if (!Array.isArray(selections) || selections.length <= 1) return selections || [];
    const sorted = [...selections].sort((a, b) => a.startIdx - b.startIdx);
    const merged = [{ ...sorted[0] }];

    for (let i = 1; i < sorted.length; i++) {
        const current = sorted[i];
        const last = merged[merged.length - 1];

        if (current.startIdx <= last.endIdx + 1) {
            last.endIdx = Math.max(last.endIdx, current.endIdx);
            last.end = Math.max(last.end, current.end);
            last.text = last.text + current.text;
        } else {
            merged.push({ ...current });
        }
    }

    return merged;
}

export function updateTranscriptionHighlight(previewRegion = null) {
    const appState = pluginCtx?.AppState;
    if (!SpeechState.transcriptionResult || getRenderableChunks(SpeechState.transcriptionResult).length === 0 || !appState?.wsRegions) {
        return;
    }
    if (SpeechState.isResetState) return;

    const regions = appState.wsRegions.getRegions().filter((r) => !r.isHighlight);
    document.querySelectorAll('.transcript-token').forEach((span) => {
        const start = parseFloat(span.dataset.start);
        const end = parseFloat(span.dataset.end);
        let isIncluded = false;

        for (const region of regions) {
            if (start < region.end && end > region.start) {
                isIncluded = true;
                break;
            }
        }

        const preview = previewRegion || SpeechState.pendingPreviewRegion;
        if (preview && start < preview.end && end > preview.start) {
            isIncluded = true;
        }

        span.classList.toggle('is-included', isIncluded);
        span.classList.toggle('is-excluded', !isIncluded);
    });
}

export function updatePendingSelectionsUI() {
    const keepCount = SpeechState.pendingSelections.length;
    const excludeCount = SpeechState.excludeSelections.length;

    const pendingBadge = document.getElementById('pendingSelectionCount');
    const excludeBadge = document.getElementById('excludeSelectionCount');
    const clearBtn = document.getElementById('clearPendingSelectionsBtn');
    const confirmBtn = document.getElementById('confirmSelectionsBtn');

    if (pendingBadge) {
        pendingBadge.classList.toggle('is-hidden', keepCount === 0);
        const span = pendingBadge.querySelector('span');
        if (span) span.textContent = String(keepCount);
    }

    if (excludeBadge) {
        excludeBadge.classList.toggle('is-hidden', excludeCount === 0);
        const span = excludeBadge.querySelector('span');
        if (span) span.textContent = String(excludeCount);
    }

    const hasPending = keepCount > 0 || excludeCount > 0;
    clearBtn?.classList.toggle('is-hidden', !hasPending);
    confirmBtn?.classList.toggle('is-hidden', !hasPending);
}

export function setSelectionMode(mode) {
    SpeechState.selectionMode = mode;
    SpeechState.pendingPreviewRegion = null;
    SpeechState.isPreviewMode = false;
    SpeechState.isResetState = false;
    pluginCtx?.actions?.setSuppressRegionRender(false);

    const keepModeBtn = document.getElementById('keepModeBtn');
    const excludeModeBtn = document.getElementById('excludeModeBtn');
    const transcriptionText = document.getElementById('transcriptionText');

    keepModeBtn?.classList.toggle('is-active', mode === 'keep');
    excludeModeBtn?.classList.toggle('is-active', mode === 'exclude');

    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];

    if (mode === 'keep') {
        if (transcriptionText) {
            transcriptionText.querySelectorAll('.transcript-token').forEach((token) => {
                token.classList.remove('is-pending-keep', 'is-pending-exclude', 'is-included', 'is-excluded');
            });
        }
        updateTranscriptionHighlight();
    } else {
        const wsRegions = pluginCtx?.AppState?.wsRegions;
        if (wsRegions) {
            wsRegions.getRegions().forEach((r) => {
                if (!r.isHighlight) r.remove();
            });
        }
        if (transcriptionText) {
            transcriptionText.querySelectorAll('.transcript-token').forEach((token) => {
                token.classList.remove('is-pending-exclude', 'is-excluded');
                token.classList.add('is-included');
            });
        }
    }

    updatePendingSelectionsUI();
}

export function clearPendingSelections() {
    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];
    const transcriptionText = document.getElementById('transcriptionText');
    if (transcriptionText) {
        transcriptionText.querySelectorAll('.transcript-token').forEach((token) => {
            token.classList.remove('is-pending-keep', 'is-pending-exclude');
        });
    }
    updatePendingSelectionsUI();
}

export function resetTranscriptionState() {
    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];
    SpeechState.pendingPreviewRegion = null;
    SpeechState.isPreviewMode = false;
    SpeechState.isResetState = true;
    pluginCtx?.actions?.setSuppressRegionRender(false);

    const appState = pluginCtx?.AppState;
    if (appState?.wsRegions) {
        appState.wsRegions.getRegions().forEach((r) => {
            if (!r.isHighlight) r.remove();
        });
    }
    if (appState && appState.currentVideoIndex >= 0 && appState.videoFiles[appState.currentVideoIndex]) {
        appState.videoFiles[appState.currentVideoIndex].segments = [];
    }
    pluginCtx?.actions?.renderAllSegments();

    const transcriptionText = document.getElementById('transcriptionText');
    if (transcriptionText) {
        transcriptionText.querySelectorAll('.transcript-token').forEach((token) => {
            token.classList.remove('is-pending-keep', 'is-pending-exclude');
            if (SpeechState.selectionMode === 'keep') {
                token.classList.remove('is-included');
                token.classList.add('is-excluded');
            } else {
                token.classList.remove('is-excluded');
                token.classList.add('is-included');
            }
        });
    }

    updatePendingSelectionsUI();
}

export function confirmPendingSelections() {
    if (SpeechState.pendingSelections.length === 0 && SpeechState.excludeSelections.length === 0) return;

    if (SpeechState.selectionMode === 'keep' && SpeechState.pendingSelections.length > 0) {
        SpeechState.pendingSelections.forEach((sel) => {
            pluginCtx?.actions?.addRegionAtTime(sel.start, sel.end);
        });
        pluginCtx?.actions?.toast(`已根据文字添加 ${SpeechState.pendingSelections.length} 个保留片段`, 'success');
    }

    if (SpeechState.selectionMode === 'exclude' && SpeechState.excludeSelections.length > 0) {
        const transcriptionText = document.getElementById('transcriptionText');
        if (transcriptionText) {
            const tokens = transcriptionText.querySelectorAll('.transcript-token');
            const excludedIndices = new Set();
            SpeechState.excludeSelections.forEach((sel) => {
                for (let i = sel.startIdx; i <= sel.endIdx; i++) excludedIndices.add(i);
            });

            const regionsToCreate = [];
            let currentRegion = null;

            for (let i = 0; i < tokens.length; i++) {
                if (!excludedIndices.has(i)) {
                    const start = parseFloat(tokens[i].dataset.start);
                    const end = parseFloat(tokens[i].dataset.end);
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
            pluginCtx?.actions?.toast(`已排除 ${SpeechState.excludeSelections.length} 处，生成 ${regionsToCreate.length} 个保留片段`, 'success');
        }
    }

    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];
    updatePendingSelectionsUI();
    updateTranscriptionHighlight();
}

function handleTextSelection() {
    SpeechState.isResetState = false;
    const selection = window.getSelection();
    if (!selection || selection.toString().trim().length === 0) return;

    const range = selection.getRangeAt(0);
    const transcriptionText = document.getElementById('transcriptionText');
    if (!transcriptionText) return;

    const findToken = (node) => {
        let cur = node;
        while (cur && cur !== transcriptionText) {
            if (cur.classList?.contains('transcript-token')) return cur;
            cur = cur.parentNode;
        }
        return null;
    };

    const startSpan = findToken(range.startContainer);
    const endSpan = findToken(range.endContainer);

    if (startSpan && endSpan) {
        const startTime = parseFloat(startSpan.dataset.start);
        const endTime = parseFloat(endSpan.dataset.end);
        const selectedText = selection.toString().trim();

        if (startTime < endTime && selectedText) {
            const startIdx = parseInt(startSpan.dataset.idx, 10);
            const endIdx = parseInt(endSpan.dataset.idx, 10);
            const newSelection = {
                start: Math.min(startTime, endTime),
                end: Math.max(startTime, endTime),
                startIdx: Math.min(startIdx, endIdx),
                endIdx: Math.max(startIdx, endIdx),
                text: selectedText
            };

            const tokens = transcriptionText.querySelectorAll('.transcript-token');
            if (SpeechState.selectionMode === 'exclude') {
                SpeechState.excludeSelections = mergeSelections([...SpeechState.excludeSelections, newSelection]);
                tokens.forEach((token, idx) => {
                    const hit = SpeechState.excludeSelections.some((sel) => idx >= sel.startIdx && idx <= sel.endIdx);
                    if (hit) {
                        token.classList.add('is-pending-exclude');
                        token.classList.remove('is-included');
                    }
                });
            } else {
                SpeechState.pendingSelections = mergeSelections([...SpeechState.pendingSelections, newSelection]);
                tokens.forEach((token, idx) => {
                    const hit = SpeechState.pendingSelections.some((sel) => idx >= sel.startIdx && idx <= sel.endIdx);
                    if (hit) {
                        token.classList.add('is-pending-keep');
                        token.classList.remove('is-excluded');
                    }
                });
            }

            updatePendingSelectionsUI();
        }
    }

    selection.removeAllRanges();
}

export function renderTranscriptionText(result) {
    const emptyEl = document.getElementById('transcriptionEmpty');
    const contentEl = document.getElementById('transcriptionContent');
    const textEl = document.getElementById('transcriptionText');

    emptyEl?.classList.add('is-hidden');
    contentEl?.classList.remove('is-hidden');

    SpeechState.pendingSelections = [];
    SpeechState.excludeSelections = [];
    SpeechState.selectionMode = 'keep';
    document.getElementById('keepModeBtn')?.classList.add('is-active');
    document.getElementById('excludeModeBtn')?.classList.remove('is-active');
    updatePendingSelectionsUI();

    const chunks = getRenderableChunks(result);
    if (!result?.text && chunks.length === 0) {
        if (textEl) textEl.innerHTML = '<span class="muted-note">未识别到语音内容</span>';
        return;
    }

    if (chunks.length > 0 && textEl) {
        textEl.innerHTML = chunks
            .map((chunk, idx) => {
                const text = chunk.text || '';
                if (!text) return '';
                const [start, end] = chunk.timestamp;
                return `<span class="transcript-token" data-start="${start}" data-end="${end}" data-idx="${idx}">${escapeHTML(text)}</span>`;
            })
            .join('');

        textEl.querySelectorAll('.transcript-token').forEach((span) => {
            span.addEventListener('click', () => {
                if (window.getSelection()?.toString().length > 0) return;
                const player = pluginCtx?.actions?.getVideoPlayer();
                if (player) player.currentTime = parseFloat(span.dataset.start);
            });
        });

        textEl.onmouseup = handleTextSelection;
        setTimeout(() => updateTranscriptionHighlight(), 50);
    } else if (result?.text && textEl) {
        textEl.innerHTML = `<span class="transcript-plain">${escapeHTML(result.text)}</span>`;
    }
}
