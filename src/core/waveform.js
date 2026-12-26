import { AppState, MIN_ZOOM, MAX_ZOOM } from './state.js';
import { events } from './events.js';
import { escapeHTML, formatTime } from './utils.js';
import { icon } from '../ui/icons.js';

const DEFAULT_REGION_COLOR = 'rgba(59, 130, 246, 0.28)';
const HIGHLIGHT_REGION_COLOR = 'rgba(168, 85, 247, 0.24)';

let switchToVideoCallback = null;
let segmentActionHandlers = {};
let wheelListenerBound = false;
let segmentDelegationBound = false;
let suppressRegionRender = false;

export function setSwitchToVideoCallback(cb) {
    switchToVideoCallback = cb;
}

export function setSegmentActionHandlers(handlers = {}) {
    segmentActionHandlers = { ...segmentActionHandlers, ...handlers };
}

export function setSuppressRegionRender(flag) {
    suppressRegionRender = Boolean(flag);
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function computeZoomPxPerSec(zoomFactor) {
    if (!AppState.wavesurfer || zoomFactor <= 1) return 0;
    const duration = AppState.wavesurfer.getDuration?.() || 0;
    const container = typeof document !== 'undefined' ? document.getElementById('waveform') : null;
    const width = container?.clientWidth || 800;
    if (duration <= 0) return zoomFactor * 20;
    const basePxPerSec = width / duration;
    return Math.max(1, Math.round(basePxPerSec * zoomFactor));
}

export function setZoom(zoomFactor) {
    const next = clamp(Number.isFinite(zoomFactor) ? zoomFactor : 1, MIN_ZOOM, MAX_ZOOM);
    AppState.currentZoom = Math.round(next * 10) / 10;
    if (AppState.wavesurfer) {
        AppState.wavesurfer.zoom(computeZoomPxPerSec(AppState.currentZoom));
    }
    events.emit('waveform:zoom', { zoom: AppState.currentZoom });
    return AppState.currentZoom;
}

export function resetZoom() {
    AppState.currentZoom = 1;
    if (AppState.wavesurfer) {
        AppState.wavesurfer.zoom(0);
    }
    events.emit('waveform:zoom', { zoom: AppState.currentZoom });
}

export function checkRegionOverlap(tempRegion) {
    if (!AppState.wsRegions) return false;
    const regions = AppState.wsRegions.getRegions();
    for (const r of regions) {
        if (r.isHighlight || r.id === tempRegion.id) continue;
        if (tempRegion.start < r.end && tempRegion.end > r.start) return true;
    }
    return false;
}

export function saveCurrentSegments() {
    if (AppState.currentVideoIndex === -1 || !AppState.wsRegions) return;
    const currentVideo = AppState.videoFiles[AppState.currentVideoIndex];
    if (!currentVideo) return;

    const regions = AppState.wsRegions.getRegions();
    const segments = regions
        .filter((region) => !region.isHighlight)
        .map((r) => ({
            id: r.id,
            start: r.start,
            end: r.end,
            color: r.options?.color || DEFAULT_REGION_COLOR
        }))
        .sort((a, b) => a.start - b.start);

    currentVideo.segments = segments;
}

function inferRegionUpdateMode(region) {
    const dragStartState = region.dragStartState;
    if (!dragStartState) return 'move';

    const startChanged = Math.abs(region.start - dragStartState.start) > 0.0001;
    const endChanged = Math.abs(region.end - dragStartState.end) > 0.0001;

    if (startChanged && !endChanged) return 'resize-start';
    if (!startChanged && endChanged) return 'resize-end';
    return 'move';
}

function getRegionUpdateMode(region, side) {
    if (side === 'start') return 'resize-start';
    if (side === 'end') return 'resize-end';
    return inferRegionUpdateMode(region);
}

function getSiblingSegments(regionId) {
    if (!AppState.wsRegions) return [];

    return AppState.wsRegions.getRegions()
        .filter((region) => !region.isHighlight && region.id !== regionId)
        .map((region) => ({
            id: region.id,
            start: region.start,
            end: region.end
        }))
        .sort((a, b) => a.start - b.start);
}

function getAdjacentNeighbors(candidate, neighbors, context = {}) {
    const referenceStart = Number.isFinite(context.originalStart) ? context.originalStart : candidate.start;
    const referenceEnd = Number.isFinite(context.originalEnd) ? context.originalEnd : candidate.end;
    let previous = null;
    let next = null;

    for (const seg of neighbors) {
        if (seg.start < referenceStart) {
            previous = seg;
            continue;
        }

        if (seg.start >= referenceEnd && !next) {
            next = seg;
        }
    }

    return { previous, next };
}

function getOriginalBounds(context, fallback) {
    const hasOriginalStart = Number.isFinite(context.originalStart);
    const hasOriginalEnd = Number.isFinite(context.originalEnd);

    if (hasOriginalStart && hasOriginalEnd) {
        return { start: context.originalStart, end: context.originalEnd };
    }

    return fallback;
}

function hasOverlap(candidate, neighbors) {
    return neighbors.some((seg) => candidate.start < seg.end && candidate.end > seg.start);
}

export function snapRegionBounds(candidate, neighbors, context = {}) {
    const minDuration = context.minDuration ?? 0.1;
    const duration = Math.max(minDuration, context.originalDuration ?? (candidate.end - candidate.start));
    const { previous, next } = getAdjacentNeighbors(candidate, neighbors, context);
    const originalBounds = getOriginalBounds(context, candidate);

    if (context.mode === 'resize-start') {
        const minStart = previous ? previous.end : Number.NEGATIVE_INFINITY;
        const maxStart = candidate.end - minDuration;

        if (maxStart < minStart) {
            return originalBounds;
        }

        return {
            start: clamp(candidate.start, minStart, maxStart),
            end: candidate.end
        };
    }

    if (context.mode === 'resize-end') {
        const minEnd = candidate.start + minDuration;
        const maxEnd = next ? next.start : Number.POSITIVE_INFINITY;

        if (maxEnd < minEnd) {
            return originalBounds;
        }

        return {
            start: candidate.start,
            end: clamp(candidate.end, minEnd, maxEnd)
        };
    }

    const minStart = previous ? previous.end : Number.NEGATIVE_INFINITY;
    const maxStart = next ? next.start - duration : Number.POSITIVE_INFINITY;

    if (maxStart < minStart) {
        return originalBounds;
    }

    const start = clamp(candidate.start, minStart, maxStart);
    const end = start + duration;

    return { start, end };
}

export function resolveRegionUpdateBounds(candidate, neighbors, context = {}) {
    const originalBounds = getOriginalBounds(context, candidate);
    const originalDuration = Math.max(
        context.minDuration ?? 0.1,
        context.originalDuration ?? (originalBounds.end - originalBounds.start)
    );
    const candidateDuration = candidate.end - candidate.start;
    const durationPreserved = Math.abs(candidateDuration - originalDuration) <= 0.02;

    const modes = [];
    if (durationPreserved) {
        modes.push('move');
    }
    if (context.mode) {
        modes.push(context.mode);
    }
    modes.push('move', 'resize-start', 'resize-end');

    const tried = new Set();
    for (const mode of modes) {
        if (tried.has(mode)) continue;
        tried.add(mode);

        const resolved = snapRegionBounds(candidate, neighbors, { ...context, mode });
        if (!hasOverlap(resolved, neighbors)) {
            return resolved;
        }
    }

    return originalBounds;
}

function boundsMatch(left, right) {
    return Math.abs(left.start - right.start) < 0.0001 && Math.abs(left.end - right.end) < 0.0001;
}

export function commitResolvedBounds(region, snapped) {
    const currentBounds = { start: region.start, end: region.end };

    if (!boundsMatch(currentBounds, snapped)) {
        region.setOptions(snapped);
        region.start = snapped.start;
        region.end = snapped.end;
    }

    region.lastValidStart = snapped.start;
    region.lastValidEnd = snapped.end;
    region.pendingResolvedBounds = null;
    return snapped;
}

function beginRegionUpdateSession(region, side) {
    if (!region.dragStartState) {
        region.dragStartState = {
            start: region.lastValidStart ?? region.start,
            end: region.lastValidEnd ?? region.end
        };
    }
    region.lastUpdateSide = side;
}

function endRegionUpdateSession(region) {
    region.dragStartState = null;
    region.lastUpdateSide = undefined;
}

function buildSegmentCard(seg, index) {
    const startStr = formatTime(seg.start);
    const endStr = formatTime(seg.end);
    const durStr = formatTime(seg.end - seg.start);
    const isCurrentVideo = seg.videoIndex === AppState.currentVideoIndex;
    const safeVideoName = escapeHTML(seg.videoName);
    const safeSegId = escapeHTML(String(seg.id));
    const idxLabel = String(index + 1).padStart(2, '0');

    return `
        <article class="segment-card ${isCurrentVideo ? 'is-current-source' : ''}" data-video-index="${seg.videoIndex}" data-seg-id="${safeSegId}">
            <div class="segment-card-head">
                <div class="segment-card-meta">
                    <span class="segment-index">${idxLabel}</span>
                    <div class="segment-info">
                        <div class="segment-title-row">
                            <span class="segment-title">片段 ${index + 1}</span>
                            ${isCurrentVideo ? '<span class="badge badge-accent">当前视频</span>' : ''}
                            <span class="segment-source" title="${safeVideoName}">${safeVideoName}</span>
                        </div>
                        <div class="clip-summary mono">${startStr} → ${endStr} <span class="sep">·</span> <span>${durStr}</span></div>
                    </div>
                </div>
                <button type="button" class="btn-icon btn-icon-danger" data-action="remove" data-video-index="${seg.videoIndex}" data-seg-id="${safeSegId}" title="删除片段" aria-label="删除片段">
                    ${icon('trash-2', 'icon icon-sm')}
                </button>
            </div>
            <div class="segment-card-actions">
                <div class="segment-action-group">
                    <button type="button" class="btn btn-xs btn-ghost" data-action="play" data-video-index="${seg.videoIndex}" data-seg-id="${safeSegId}" title="播放预览">
                        ${icon('play', 'icon icon-xs')} 预览
                    </button>
                    <button type="button" class="btn btn-xs btn-ghost" data-action="pause" title="暂停播放">
                        ${icon('pause', 'icon icon-xs')} 暂停
                    </button>
                </div>
                <div class="segment-action-group">
                    <button type="button" class="btn btn-xs btn-subtle-success" data-action="export-audio" data-video-index="${seg.videoIndex}" data-seg-id="${safeSegId}" data-seg-num="${index + 1}" title="仅导出该片段音频">
                        ${icon('music', 'icon icon-xs')} 音频
                    </button>
                    <button type="button" class="btn btn-xs btn-subtle-accent" data-action="export-video" data-video-index="${seg.videoIndex}" data-seg-id="${safeSegId}" data-seg-num="${index + 1}" title="流复制导出该片段视频">
                        ${icon('download', 'icon icon-xs')} 视频
                    </button>
                </div>
            </div>
        </article>
    `;
}

function bindSegmentListDelegation() {
    if (segmentDelegationBound || typeof document === 'undefined') return;
    const container = document.getElementById('segmentsListContainer');
    if (!container || typeof container.addEventListener !== 'function') return;

    segmentDelegationBound = true;
    container.addEventListener('click', (event) => {
        const btn = event.target.closest?.('[data-action]');
        if (!btn) return;

        const action = btn.dataset.action;
        const vIdx = Number(btn.dataset.videoIndex);
        const segId = btn.dataset.segId;
        const segNum = Number(btn.dataset.segNum);

        if (action === 'play') {
            playSegment(vIdx, segId);
        } else if (action === 'pause') {
            pauseSegment();
        } else if (action === 'remove') {
            removeSegment(vIdx, segId);
        } else if (action === 'export-audio' && segmentActionHandlers.exportSingleAudio) {
            segmentActionHandlers.exportSingleAudio(vIdx, segId, segNum);
        } else if (action === 'export-video' && segmentActionHandlers.exportSingleVideo) {
            segmentActionHandlers.exportSingleVideo(vIdx, segId, segNum);
        }
    });
}

export function playSegment(vIdx, segId) {
    const seekAndPlay = () => {
        const seg = AppState.videoFiles[vIdx]?.segments.find((s) => s.id === segId);
        if (!seg) return;
        const videoPlayer = document.getElementById('videoPlayer');
        if (!videoPlayer) return;
        videoPlayer.currentTime = seg.start;
        videoPlayer.play().catch(() => {});
    };

    if (vIdx !== AppState.currentVideoIndex) {
        saveCurrentSegments();
        if (switchToVideoCallback) switchToVideoCallback(vIdx);
        setTimeout(seekAndPlay, 400);
    } else {
        seekAndPlay();
    }
}

export function pauseSegment() {
    const videoPlayer = document.getElementById('videoPlayer');
    videoPlayer?.pause();
}

export function removeSegment(vIdx, segId) {
    if (vIdx === AppState.currentVideoIndex && AppState.wsRegions) {
        const region = AppState.wsRegions.getRegions().find((x) => x.id === segId);
        if (region) region.remove();
        return;
    }

    const segments = AppState.videoFiles[vIdx]?.segments;
    if (!Array.isArray(segments)) return;
    const segIdx = segments.findIndex((s) => s.id === segId);
    if (segIdx !== -1) {
        segments.splice(segIdx, 1);
        renderAllSegments();
    }
}

export function renderAllSegments() {
    saveCurrentSegments();
    AppState.allSegments = [];

    AppState.videoFiles.forEach((v, vIdx) => {
        const videoSegments = [...(v.segments || [])]
            .sort((a, b) => a.start - b.start)
            .map((seg) => ({
                ...seg,
                videoIndex: vIdx,
                videoName: v.name,
                videoFile: v.file,
                videoObjectURL: v.objectURL
            }));
        AppState.allSegments = AppState.allSegments.concat(videoSegments);
    });

    AppState.allSegments.sort((a, b) => (
        a.videoIndex !== b.videoIndex ? a.videoIndex - b.videoIndex : a.start - b.start
    ));

    const segmentsList = document.getElementById('segmentsListContainer');
    const totalDurationDisplay = document.getElementById('totalDurationDisplay');
    const totalDurationValue = document.getElementById('totalDurationValue');
    const segmentsCountBadge = document.getElementById('segmentsCountBadge');
    const clearAllSegmentsBtn = document.getElementById('clearAllSegmentsBtn');
    const smartMergeVideoBtn = document.getElementById('smartMergeVideoBtn');
    const batchAudioBtn = document.getElementById('batchAudioBtn');
    const mergeAudioBtn = document.getElementById('mergeAudioBtn');
    const smartBatchVideoBtn = document.getElementById('smartBatchVideoBtn');

    const hasRegions = AppState.allSegments.length > 0;
    const hasMultiple = AppState.allSegments.length > 1;

    if (batchAudioBtn) batchAudioBtn.disabled = !hasRegions;
    if (smartBatchVideoBtn) smartBatchVideoBtn.disabled = !hasRegions;
    if (mergeAudioBtn) mergeAudioBtn.disabled = !hasMultiple;
    if (smartMergeVideoBtn) smartMergeVideoBtn.disabled = !hasMultiple;
    if (clearAllSegmentsBtn) clearAllSegmentsBtn.disabled = !hasRegions;

    if (hasRegions) {
        const totalDur = AppState.allSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
        if (totalDurationValue) totalDurationValue.textContent = formatTime(totalDur);
        if (totalDurationDisplay) totalDurationDisplay.classList.remove('is-hidden');
    } else if (totalDurationDisplay) {
        totalDurationDisplay.classList.add('is-hidden');
    }

    if (segmentsCountBadge) {
        segmentsCountBadge.textContent = String(AppState.allSegments.length);
    }

    bindSegmentListDelegation();

    if (segmentsList) {
        if (!hasRegions) {
            segmentsList.innerHTML = `
                <div class="empty-inline">
                    <div class="empty-inline-icon">${icon('layers', 'icon icon-lg')}</div>
                    <p class="empty-inline-title">暂无剪辑片段</p>
                    <p class="empty-inline-desc">在底部波形图上拖拽框选，或使用 <kbd>I</kbd> / <kbd>O</kbd> 标记入出点。</p>
                </div>
            `;
        } else {
            segmentsList.innerHTML = AppState.allSegments
                .map((seg, index) => buildSegmentCard(seg, index))
                .join('');
        }
    }

    events.emit('segments:changed', { segments: AppState.allSegments });
}

export function highlightRegionAtTime(start, end) {
    if (!AppState.wsRegions || !AppState.wavesurfer) return;
    clearHighlightRegion();
    const duration = AppState.wavesurfer.getDuration();
    const safeStart = Math.max(0, Math.min(start, Math.max(0, duration - 0.1)));
    const safeEnd = Math.max(safeStart + 0.1, Math.min(end, duration));
    AppState.highlightRegion = AppState.wsRegions.addRegion({
        start: safeStart,
        end: safeEnd,
        color: HIGHLIGHT_REGION_COLOR,
        drag: false,
        resize: false,
        isHighlight: true
    });
}

export function clearHighlightRegion() {
    if (AppState.highlightRegion) {
        AppState.highlightRegion.remove();
        AppState.highlightRegion = null;
    }
}

export function addRegionAtTime(start, end, color = DEFAULT_REGION_COLOR) {
    if (!AppState.wsRegions || !AppState.wavesurfer) return null;
    const duration = AppState.wavesurfer.getDuration();
    const safeStart = Math.max(0, Math.min(start, Math.max(0, duration - 0.1)));
    const safeEnd = Math.max(safeStart + 0.1, Math.min(end, duration));

    if (checkRegionOverlap({ start: safeStart, end: safeEnd, id: `temp_${Date.now()}` })) {
        return null;
    }

    const region = AppState.wsRegions.addRegion({
        start: safeStart,
        end: safeEnd,
        color,
        drag: true,
        resize: true
    });
    region.lastValidStart = region.start;
    region.lastValidEnd = region.end;

    const videoPlayer = document.getElementById('videoPlayer');
    if (videoPlayer) {
        videoPlayer.currentTime = safeStart;
    }
    renderAllSegments();
    return region;
}

export function initWaveSurfer(url, savedSegments = []) {
    if (AppState.wavesurfer) {
        AppState.wavesurfer.destroy();
        AppState.wavesurfer = null;
        AppState.wsRegions = null;
    }

    AppState.currentZoom = 1;
    const waveformLoading = document.getElementById('waveformLoading');
    const waveformProgressText = document.getElementById('waveformProgressText');
    if (waveformLoading) waveformLoading.classList.remove('is-hidden');
    if (waveformProgressText) waveformProgressText.textContent = '正在解析音频波形...';

    const WaveSurfer = window.WaveSurfer;
    const RegionsPlugin = window.RegionsPlugin;
    const TimelinePlugin = window.TimelinePlugin;
    const HoverPlugin = window.HoverPlugin;

    AppState.wavesurfer = WaveSurfer.create({
        container: '#waveform',
        waveColor: '#475569',
        progressColor: '#3b82f6',
        url,
        media: document.getElementById('videoPlayer'),
        height: 112,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        cursorColor: '#f43f5e',
        cursorWidth: 2,
        plugins: [
            TimelinePlugin.create({
                container: '#timeline',
                height: 20,
                style: {
                    color: '#64748b',
                    fontSize: '10px',
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace"
                }
            }),
            HoverPlugin.create({
                lineColor: 'rgba(248, 250, 252, 0.55)',
                lineWidth: 1,
                labelBackground: '#0b0d10',
                labelColor: '#f2f4f8',
                labelSize: '10px'
            })
        ]
    });

    AppState.wsRegions = AppState.wavesurfer.registerPlugin(RegionsPlugin.create());
    AppState.wsRegions.enableDragSelection({ color: DEFAULT_REGION_COLOR });

    AppState.wavesurfer.on('loading', (percent) => {
        if (waveformLoading) waveformLoading.classList.remove('is-hidden');
        if (waveformProgressText) waveformProgressText.textContent = `生成音频波形 ${percent}%`;
    });

    AppState.wavesurfer.on('decode', (duration) => {
        if (waveformLoading) waveformLoading.classList.add('is-hidden');
        if (savedSegments.length > 0) {
            savedSegments.forEach((seg) => {
                const region = AppState.wsRegions.addRegion({
                    start: seg.start,
                    end: seg.end,
                    color: seg.color || DEFAULT_REGION_COLOR,
                    drag: true,
                    resize: true
                });
                region.isRestoring = true;
                region.lastValidStart = seg.start;
                region.lastValidEnd = seg.end;
            });
        }
        renderAllSegments();
        events.emit('waveform:decoded', {
            duration: duration || AppState.wavesurfer?.getDuration?.() || 0,
            videoIndex: AppState.currentVideoIndex
        });
    });

    AppState.wavesurfer.on('error', (err) => {
        if (waveformLoading) waveformLoading.classList.add('is-hidden');
        events.emit('ffmpeg:log', {
            message: `[波形解析] ${err?.message || err}`,
            level: 'error'
        });
    });

    AppState.wsRegions.on('region-created', (region) => {
        if (region.isHighlight) return;
        region.lastValidStart = region.start;
        region.lastValidEnd = region.end;

        events.emit('region:created', { region, isRestoring: Boolean(region.isRestoring) });
        if (!suppressRegionRender) {
            renderAllSegments();
            if (window.saveCurrentWorkspace) window.saveCurrentWorkspace();
        }
    });

    AppState.wsRegions.on('region-update', (region, side) => {
        beginRegionUpdateSession(region, side);
        events.emit('region:updating', { region, side });
    });

    AppState.wsRegions.on('region-updated', (region, side) => {
        const snapped = resolveRegionUpdateBounds(
            { start: region.start, end: region.end },
            getSiblingSegments(region.id),
            {
                mode: getRegionUpdateMode(region, side ?? region.lastUpdateSide),
                minDuration: 0.1,
                originalDuration: region.dragStartState
                    ? (region.dragStartState.end - region.dragStartState.start)
                    : (region.end - region.start),
                originalStart: region.dragStartState?.start,
                originalEnd: region.dragStartState?.end
            }
        );

        commitResolvedBounds(region, snapped);
        endRegionUpdateSession(region);

        events.emit('region:updated', { region, bounds: snapped });
        if (!suppressRegionRender) {
            renderAllSegments();
            if (window.saveCurrentWorkspace) window.saveCurrentWorkspace();
        }
    });

    AppState.wsRegions.on('region-removed', (region) => {
        if (region && region.isHighlight) return;
        renderAllSegments();
        events.emit('region:removed', { region });
        if (window.saveCurrentWorkspace) window.saveCurrentWorkspace();
    });

    AppState.wsRegions.on('region-clicked', (region, e) => {
        e.stopPropagation();
        const videoPlayer = document.getElementById('videoPlayer');
        if (videoPlayer) {
            videoPlayer.currentTime = region.start;
        }
    });

    const waveformEl = document.getElementById('waveform');
    if (waveformEl && !wheelListenerBound) {
        wheelListenerBound = true;
        waveformEl.addEventListener('wheel', (e) => {
            if (e.ctrlKey && AppState.wavesurfer) {
                e.preventDefault();
                const factor = e.deltaY > 0 ? 0.85 : 1.18;
                setZoom(AppState.currentZoom * factor);
            }
        }, { passive: false });
    }
}
