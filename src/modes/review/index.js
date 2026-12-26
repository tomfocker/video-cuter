import { AppState } from '../../core/state.js';
import { events } from '../../core/events.js';
import { downloadBlob, escapeHTML } from '../../core/utils.js';
import { addRegionAtTime } from '../../core/waveform.js';
import { registerMode } from '../../core/workbench-modes.js';
import { icon } from '../../ui/icons.js';
import { showToast } from '../../ui/toast.js';
import {
    REVIEW_STATUS_META,
    REVIEW_TAGS,
    ReviewState,
    timeToFrame,
    getAnnotationsForVideo,
    sortAnnotations,
    createAnnotationRecord,
    clearDraft,
    saveReviewStorage,
    loadReviewStorage
} from './state.js';
import { createReviewOverlayController, renderAnnotatedFrameDataUri } from './canvas-overlay.js';
import { fmtReviewTimecode, buildWechatChecklistText, renderMarkdownReport } from './exporters/markdown-report.js';
import { renderHtmlReport } from './exporters/html-report.js';
import { buildDocxBytes } from './exporters/docx-report.js';

function getCurrentVideo() {
    if (AppState.currentVideoIndex < 0) return null;
    return AppState.videoFiles[AppState.currentVideoIndex] || null;
}

function getCurrentVideoMeta() {
    const video = getCurrentVideo();
    const player = document.getElementById('videoPlayer');
    const duration = video?.duration || (Number.isFinite(player?.duration) ? player.duration : 0);
    const width = video?.width || player?.videoWidth || 0;
    const height = video?.height || player?.videoHeight || 0;
    return {
        name: video?.name || '未命名视频',
        width,
        height,
        fps: ReviewState.fps,
        duration,
        total_frames: timeToFrame(duration, ReviewState.fps)
    };
}

function sanitizeFilenameStem(name) {
    return String(name || 'video')
        .replace(/\.[^.]+$/, '')
        .replace(/[\\/:*?"<>|]+/g, '_')
        .trim() || 'video';
}

async function seekVideoTo(player, targetTime) {
    const duration = Number.isFinite(player.duration) ? player.duration : targetTime;
    const clamped = Math.max(0, Math.min(duration, Number(targetTime) || 0));
    if (Math.abs((player.currentTime || 0) - clamped) < 0.015 && player.readyState >= 2) {
        return;
    }
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            player.removeEventListener('seeked', onSeeked);
            resolve();
        }, 1200);
        const onSeeked = () => {
            clearTimeout(timer);
            resolve();
        };
        player.addEventListener('seeked', onSeeked, { once: true });
        player.currentTime = clamped;
    });
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function ensureAnnotationFrames(annotations) {
    const player = document.getElementById('videoPlayer');
    if (!player || !player.videoWidth) {
        return annotations.map((a) => ({ annotation_id: a.id, image_data_uri: a.frame_data_uri || '' }));
    }

    const wasPaused = player.paused;
    const prevTime = player.currentTime || 0;
    if (!wasPaused) player.pause();

    const extracted = [];
    for (const ann of annotations) {
        if (ann.frame_data_uri) {
            extracted.push({ annotation_id: ann.id, image_data_uri: ann.frame_data_uri });
            continue;
        }
        await seekVideoTo(player, ann.time);
        const uri = renderAnnotatedFrameDataUri(player, ann);
        if (uri) ann.frame_data_uri = uri;
        extracted.push({ annotation_id: ann.id, image_data_uri: uri });
    }

    await seekVideoTo(player, prevTime);
    return extracted;
}

export function mountReviewMode({ getTranscriptAtTime } = {}) {
    loadReviewStorage();

    const stageToolbarHost = document.getElementById('stageModeToolbar');
    const stageElement = document.querySelector('.video-stage');
    const videoPlayer = document.getElementById('videoPlayer');
    const timelineTrackHost = document.getElementById('reviewTimelineTrack');
    const inspectorHost = document.getElementById('reviewInspectorHost');

    if (!stageElement || !videoPlayer || !inspectorHost) {
        return null;
    }

    let isActive = false;

    // 1. 构建审片工具条（挂载在视频舞台与播控条之间，仅审片模式可见）
    if (stageToolbarHost) {
        stageToolbarHost.innerHTML = `
            <div id="reviewToolbar" class="review-toolbar is-hidden" role="toolbar" aria-label="审片画笔与帧控制工具条">
                <div class="review-tool-group">
                    <button type="button" class="review-tool-btn is-active" data-review-tool="box" title="画红框标注问题区域">
                        ${icon('square', 'icon icon-xs')} <span>红框</span>
                    </button>
                    <button type="button" class="review-tool-btn" data-review-tool="move" title="画绿色目标框标注移位终点">
                        ${icon('move', 'icon icon-xs')} <span>移位</span>
                    </button>
                    <button type="button" class="review-tool-btn" data-review-tool="arrow" title="画黄色箭头指向细节">
                        ${icon('arrow-up-right', 'icon icon-xs')} <span>箭头</span>
                    </button>
                    <button type="button" class="review-tool-btn" data-review-tool="pen" title="自由画笔圈画">
                        ${icon('pen-tool', 'icon icon-xs')} <span>画笔</span>
                    </button>
                    <button type="button" class="review-tool-btn" data-review-tool="select" title="指针浏览（直接操作视频控件）">
                        ${icon('mouse-pointer', 'icon icon-xs')} <span>浏览</span>
                    </button>
                </div>

                <div class="review-tool-group">
                    <button type="button" id="reviewGridBtn" class="btn btn-xs btn-ghost" title="切换对齐参考网格（自动/三分/12格/关闭）">
                        ${icon('grid', 'icon icon-xs')} <span id="reviewGridLabel">网格:自动</span>
                    </button>
                    <button type="button" id="reviewUndoStrokeBtn" class="btn btn-xs btn-ghost" title="撤销最后一笔">
                        ${icon('undo-2', 'icon icon-xs')} <span>撤销</span>
                    </button>
                    <button type="button" id="reviewClearDraftBtn" class="btn btn-xs btn-ghost" title="清空当前画面草稿">
                        ${icon('trash-2', 'icon icon-xs')} <span>清草稿</span>
                    </button>
                </div>

                <div class="review-tool-group">
                    <button type="button" id="reviewPrevFrameBtn" class="btn btn-xs btn-ghost" title="上一帧 (-1帧)">
                        ${icon('step-back', 'icon icon-xs')} <span>-1帧</span>
                    </button>
                    <span id="reviewFrameReadout" class="badge badge-muted mono">第 0 帧</span>
                    <button type="button" id="reviewNextFrameBtn" class="btn btn-xs btn-ghost" title="下一帧 (+1帧)">
                        <span>+1帧</span> ${icon('step-forward', 'icon icon-xs')}
                    </button>
                    <select id="reviewFpsSelect" class="rate-select mono" title="帧率参考 (FPS)" aria-label="帧率">
                        <option value="24">24fps</option>
                        <option value="25">25fps</option>
                        <option value="30" selected>30fps</option>
                        <option value="60">60fps</option>
                    </select>
                </div>
            </div>
        `;
    }

    // 2. 构建右侧审片检查器面板
    const tagOptionsHtml = `<option value="">标签（可选）</option>` +
        REVIEW_TAGS.map((tag) => `<option value="${escapeHTML(tag)}">${escapeHTML(tag)}</option>`).join('');

    inspectorHost.innerHTML = `
        <div id="reviewInspectorPane" class="review-inspector is-hidden">
            <div class="review-composer">
                <div class="review-composer-head">
                    <span id="reviewComposerTitle" class="section-title">
                        ${icon('message-square', 'icon icon-sm')}
                        <span>新建审片批注</span>
                    </span>
                    <span id="reviewComposerTime" class="badge badge-accent mono">00:00.000 · 第 0 帧</span>
                </div>

                <div id="reviewMarkupSummary" class="review-markup-pills">
                    <span class="muted-note">在左侧画面拖拽画红框、移位框、箭头或画笔（也可直接写纯文字意见）</span>
                </div>

                <textarea id="reviewTextInput" class="review-textarea" rows="3" placeholder="输入具体修改意见，例如：此处字幕字号偏小且与左下角角标重叠，建议上移 36px..."></textarea>

                <div class="review-form-row">
                    <select id="reviewStatusSelect" class="input input-sm" aria-label="批注状态">
                        <option value="open">待修改</option>
                        <option value="needs_review">待复核</option>
                        <option value="resolved">已解决</option>
                    </select>
                    <select id="reviewTagSelect" class="input input-sm" aria-label="分类标签">
                        ${tagOptionsHtml}
                    </select>
                </div>

                <input id="reviewResolutionInput" type="text" class="input input-sm" placeholder="处理说明 / 复核备注（可选）">

                <div class="review-composer-actions">
                    <div class="review-composer-subactions">
                        <button type="button" id="reviewBindRangeBtn" class="btn btn-xs btn-ghost" title="将当前入点/出点或当前播放区间设为批注范围">
                            <span>+ 区间终点</span>
                        </button>
                        <button type="button" id="reviewQuoteTranscriptBtn" class="btn btn-xs btn-ghost" title="引用当前时间点的识别台词（开启语音插件后可用）">
                            ${icon('quote', 'icon icon-xs')} <span>引台词</span>
                        </button>
                    </div>
                    <div class="review-composer-submit">
                        <button type="button" id="reviewCancelEditBtn" class="btn btn-xs btn-ghost is-hidden">取消编辑</button>
                        <button type="button" id="reviewSaveBtn" class="btn btn-sm btn-primary">
                            ${icon('check', 'icon icon-sm')} <span id="reviewSaveBtnLabel">保存批注</span>
                        </button>
                    </div>
                </div>
            </div>

            <div class="review-filter-bar">
                <div class="review-filter-pills" role="group" aria-label="按状态筛选批注">
                    <button type="button" class="review-filter-btn is-active" data-review-filter="all">全部 <span id="reviewCountAll">0</span></button>
                    <button type="button" class="review-filter-btn" data-review-filter="open">待修改 <span id="reviewCountOpen">0</span></button>
                    <button type="button" class="review-filter-btn" data-review-filter="needs_review">待复核 <span id="reviewCountReview">0</span></button>
                    <button type="button" class="review-filter-btn" data-review-filter="resolved">已解决 <span id="reviewCountResolved">0</span></button>
                </div>
                <button type="button" id="reviewClearAllBtn" class="btn-link" disabled>清空</button>
            </div>

            <div id="reviewListContainer" class="segments-feed review-list"></div>

            <div class="export-dock">
                <div class="export-primary-grid">
                    <button type="button" id="reviewExportHtmlBtn" class="btn btn-sm btn-primary" disabled>
                        ${icon('file-code', 'icon icon-sm')} <span>导出 HTML</span>
                    </button>
                    <button type="button" id="reviewExportDocxBtn" class="btn btn-sm btn-secondary" disabled>
                        ${icon('file-check', 'icon icon-sm')} <span>导出 Word</span>
                    </button>
                </div>
                <div class="export-audio-row">
                    <button type="button" id="reviewExportMdBtn" class="btn-link" disabled>导出 Markdown (.md)</button>
                    <span>·</span>
                    <button type="button" id="reviewCopyChecklistBtn" class="btn-link" disabled>复制微信修改清单</button>
                </div>
            </div>
        </div>
    `;

    const overlay = createReviewOverlayController({
        videoPlayer,
        stageElement,
        getAnnotations: () => getAnnotationsForVideo(getCurrentVideo()),
        onDraftChange: () => renderDraftSummary()
    });

    function updateFrameReadout() {
        const cur = videoPlayer.currentTime || 0;
        const fr = timeToFrame(cur, ReviewState.fps);
        const frameEl = document.getElementById('reviewFrameReadout');
        const compTimeEl = document.getElementById('reviewComposerTime');
        if (frameEl) frameEl.textContent = `第 ${fr} 帧`;
        if (compTimeEl) {
            let text = `${fmtReviewTimecode(cur)} · 第 ${fr} 帧`;
            if (ReviewState.draft.end_time != null && ReviewState.draft.end_time > cur) {
                text += ` → ${fmtReviewTimecode(ReviewState.draft.end_time)}`;
            }
            compTimeEl.textContent = text;
        }
    }

    function renderDraftSummary() {
        const host = document.getElementById('reviewMarkupSummary');
        if (!host) return;
        const badges = [];
        const vw = videoPlayer.videoWidth || 0;
        const vh = videoPlayer.videoHeight || 0;
        if (ReviewState.draft.box) {
            const bw = vw ? Math.round(ReviewState.draft.box.w * vw) : 0;
            const bh = vh ? Math.round(ReviewState.draft.box.h * vh) : 0;
            badges.push(`<span class="badge badge-danger">红框 ${bw && bh ? `${bw}×${bh}px` : '已画'}</span>`);
        }
        if (ReviewState.draft.target_box) {
            badges.push('<span class="badge badge-success">移位目标框</span>');
        }
        if (ReviewState.draft.arrow) {
            badges.push('<span class="badge badge-muted">黄色箭头</span>');
        }
        if (ReviewState.draft.strokes.length > 0) {
            badges.push(`<span class="badge badge-muted">画笔 ×${ReviewState.draft.strokes.length}</span>`);
        }
        if (ReviewState.draft.end_time != null) {
            badges.push(`<span class="badge badge-accent mono">终点 ${fmtReviewTimecode(ReviewState.draft.end_time)}</span>`);
        }

        host.innerHTML = badges.length > 0
            ? badges.join('')
            : '<span class="muted-note">在左侧画面拖拽画红框、移位框、箭头或画笔（也可直接写纯文字意见）</span>';
    }

    function renderTimelineMarkers() {
        if (!timelineTrackHost) return;
        if (!isActive) {
            timelineTrackHost.classList.add('is-hidden');
            timelineTrackHost.innerHTML = '';
            return;
        }
        const video = getCurrentVideo();
        const duration = video?.duration || (Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : 0);
        const list = getAnnotationsForVideo(video);

        timelineTrackHost.classList.remove('is-hidden');
        if (!duration || list.length === 0) {
            timelineTrackHost.innerHTML = '<span class="review-track-hint">审片批注时间轴 · 保存批注后在此显示定位标记</span>';
            return;
        }

        timelineTrackHost.innerHTML = list
            .map((ann, idx) => {
                const leftPct = Math.max(0, Math.min(99, (ann.time / duration) * 100));
                const endPct = ann.end_time != null ? Math.min(100, (ann.end_time / duration) * 100) : leftPct;
                const widthPct = Math.max(0.8, endPct - leftPct);
                const statusInfo = REVIEW_STATUS_META[ann.status] || REVIEW_STATUS_META.open;
                const activeCls = ann.id === ReviewState.activeAnnotationId ? 'is-active' : '';
                const tip = `#${idx + 1} ${fmtReviewTimecode(ann.time)} · ${ann.text || '审片批注'}`;
                return `
                    <button
                        type="button"
                        class="review-marker ${activeCls}"
                        data-marker-id="${escapeHTML(ann.id)}"
                        style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;--marker-color:${statusInfo.color}"
                        title="${escapeHTML(tip)}"
                    ><span>#${idx + 1}</span></button>
                `;
            })
            .join('');
    }

    function renderReviewList() {
        const list = getAnnotationsForVideo(getCurrentVideo());
        const counts = { all: list.length, open: 0, needs_review: 0, resolved: 0 };
        list.forEach((a) => {
            if (counts[a.status] !== undefined) counts[a.status]++;
        });

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(val);
        };
        setText('reviewCountAll', counts.all);
        setText('reviewCountOpen', counts.open);
        setText('reviewCountReview', counts.needs_review);
        setText('reviewCountResolved', counts.resolved);

        const hasAny = list.length > 0;
        ['reviewClearAllBtn', 'reviewExportHtmlBtn', 'reviewExportDocxBtn', 'reviewExportMdBtn', 'reviewCopyChecklistBtn']
            .forEach((id) => {
                const btn = document.getElementById(id);
                if (btn) btn.disabled = !hasAny;
            });

        const container = document.getElementById('reviewListContainer');
        if (!container) return;

        const filtered = ReviewState.activeFilter === 'all'
            ? list
            : list.filter((a) => a.status === ReviewState.activeFilter);

        if (filtered.length === 0) {
            container.innerHTML = `
                <div class="empty-inline">
                    <div class="empty-inline-icon">${icon('message-square', 'icon icon-lg')}</div>
                    <p class="empty-inline-title">${hasAny ? '当前筛选下无批注' : '暂无审片批注'}</p>
                    <p class="empty-inline-desc">在视频画面中框出问题位置，输入意见后点击「保存批注」，即可一键导出 HTML / Word / Markdown 审片单。</p>
                </div>
            `;
            renderTimelineMarkers();
            return;
        }

        container.innerHTML = filtered
            .map((ann) => {
                const index = list.findIndex((item) => item.id === ann.id);
                const statusInfo = REVIEW_STATUS_META[ann.status] || REVIEW_STATUS_META.open;
                const tc = ann.end_time != null
                    ? `${fmtReviewTimecode(ann.time)} → ${fmtReviewTimecode(ann.end_time)}`
                    : fmtReviewTimecode(ann.time);
                const activeCls = ann.id === ReviewState.activeAnnotationId ? 'is-active' : '';
                const tags = [];
                if (ann.tag) tags.push(`<span class="badge badge-muted">${escapeHTML(ann.tag)}</span>`);
                if (ann.box) tags.push('<span class="badge badge-danger">红框</span>');
                if (ann.target_box) tags.push('<span class="badge badge-success">移位</span>');
                if (ann.arrow) tags.push('<span class="badge badge-muted">箭头</span>');
                if (ann.strokes?.length) tags.push(`<span class="badge badge-muted">画笔×${ann.strokes.length}</span>`);

                const thumbHtml = ann.frame_data_uri
                    ? `<img class="review-card-thumb" src="${ann.frame_data_uri}" alt="批注 #${index + 1} 关键帧">`
                    : '';

                return `
                    <article class="review-card ${activeCls}" data-ann-id="${escapeHTML(ann.id)}">
                        <div class="review-card-head">
                            <div class="review-card-meta">
                                <span class="segment-index">#${index + 1}</span>
                                <span class="mono review-card-tc">${escapeHTML(tc)}</span>
                                <span class="mono review-card-frame">F${ann.frame}</span>
                            </div>
                            <select class="review-status-select" data-ann-status="${escapeHTML(ann.id)}" style="--st-color:${statusInfo.color}" aria-label="修改状态">
                                <option value="open" ${ann.status === 'open' ? 'selected' : ''}>待修改</option>
                                <option value="needs_review" ${ann.status === 'needs_review' ? 'selected' : ''}>待复核</option>
                                <option value="resolved" ${ann.status === 'resolved' ? 'selected' : ''}>已解决</option>
                            </select>
                        </div>

                        ${thumbHtml}

                        ${tags.length ? `<div class="review-card-tags">${tags.join('')}</div>` : ''}

                        <p class="review-card-text">${escapeHTML(ann.text || '（无文字备注）')}</p>
                        ${ann.resolution_note ? `<div class="review-card-res">处理：${escapeHTML(ann.resolution_note)}</div>` : ''}

                        <div class="review-card-actions">
                            <button type="button" class="btn btn-xs btn-ghost" data-ann-action="jump" data-ann-id="${escapeHTML(ann.id)}">${icon('play', 'icon icon-xs')} 定位</button>
                            <button type="button" class="btn btn-xs btn-ghost" data-ann-action="edit" data-ann-id="${escapeHTML(ann.id)}">${icon('edit', 'icon icon-xs')} 编辑</button>
                            <button type="button" class="btn btn-xs btn-subtle-accent" data-ann-action="to-clip" data-ann-id="${escapeHTML(ann.id)}" title="转为剪辑片段">${icon('scissors', 'icon icon-xs')} 剪辑段</button>
                            <button type="button" class="btn-icon btn-icon-danger" data-ann-action="delete" data-ann-id="${escapeHTML(ann.id)}" title="删除批注">${icon('trash-2', 'icon icon-xs')}</button>
                        </div>
                    </article>
                `;
            })
            .join('');

        renderTimelineMarkers();
    }

    function resetComposerForm() {
        clearDraft();
        const textInput = document.getElementById('reviewTextInput');
        const statusSelect = document.getElementById('reviewStatusSelect');
        const tagSelect = document.getElementById('reviewTagSelect');
        const resInput = document.getElementById('reviewResolutionInput');
        const titleEl = document.getElementById('reviewComposerTitle');
        const saveLabel = document.getElementById('reviewSaveBtnLabel');
        const cancelBtn = document.getElementById('reviewCancelEditBtn');

        if (textInput) textInput.value = '';
        if (statusSelect) statusSelect.value = 'open';
        if (tagSelect) tagSelect.value = '';
        if (resInput) resInput.value = '';
        if (titleEl) titleEl.innerHTML = `${icon('message-square', 'icon icon-sm')}<span>新建审片批注</span>`;
        if (saveLabel) saveLabel.textContent = '保存批注';
        cancelBtn?.classList.add('is-hidden');
        renderDraftSummary();
        updateFrameReadout();
        overlay.render();
    }

    function loadAnnotationIntoComposer(ann) {
        ReviewState.editingId = ann.id;
        ReviewState.activeAnnotationId = ann.id;
        ReviewState.draft = {
            box: ann.box ? { ...ann.box } : null,
            target_box: ann.target_box ? { ...ann.target_box } : null,
            arrow: ann.arrow ? { ...ann.arrow } : null,
            strokes: Array.isArray(ann.strokes) ? ann.strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })) : [],
            end_time: ann.end_time ?? null
        };

        videoPlayer.pause();
        videoPlayer.currentTime = ann.time;

        const textInput = document.getElementById('reviewTextInput');
        const statusSelect = document.getElementById('reviewStatusSelect');
        const tagSelect = document.getElementById('reviewTagSelect');
        const resInput = document.getElementById('reviewResolutionInput');
        const titleEl = document.getElementById('reviewComposerTitle');
        const saveLabel = document.getElementById('reviewSaveBtnLabel');
        const cancelBtn = document.getElementById('reviewCancelEditBtn');

        if (textInput) textInput.value = ann.text || '';
        if (statusSelect) statusSelect.value = ann.status || 'open';
        if (tagSelect) tagSelect.value = ann.tag || '';
        if (resInput) resInput.value = ann.resolution_note || '';
        if (titleEl) titleEl.innerHTML = `${icon('edit', 'icon icon-sm')}<span>编辑批注</span>`;
        if (saveLabel) saveLabel.textContent = '更新批注';
        cancelBtn?.classList.remove('is-hidden');

        renderDraftSummary();
        updateFrameReadout();
        overlay.render();
        renderReviewList();
    }

    function saveAnnotationFromComposer() {
        const video = getCurrentVideo();
        if (!video) {
            showToast('请先导入视频再创建审片批注', 'warning');
            return;
        }

        const text = document.getElementById('reviewTextInput')?.value.trim() || '';
        const status = document.getElementById('reviewStatusSelect')?.value || 'open';
        const tag = document.getElementById('reviewTagSelect')?.value || '';
        const resolution_note = document.getElementById('reviewResolutionInput')?.value.trim() || '';
        const snapshot = overlay.getSnapshotDraft();
        const hasMarkup = Boolean(snapshot.box || snapshot.target_box || snapshot.arrow || snapshot.strokes.length);

        if (!text && !hasMarkup) {
            showToast('请先画红框/箭头/画笔，或输入修改意见文字', 'warning');
            return;
        }

        const list = getAnnotationsForVideo(video);
        const curTime = videoPlayer.currentTime || 0;
        const existingIdx = ReviewState.editingId
            ? list.findIndex((item) => item.id === ReviewState.editingId)
            : -1;

        const base = existingIdx >= 0 ? list[existingIdx] : {};
        const record = createAnnotationRecord({
            ...base,
            time: curTime,
            end_time: ReviewState.draft.end_time,
            status,
            tag,
            text,
            resolution_note,
            ...snapshot
        }, ReviewState.fps);

        record.frame_data_uri = renderAnnotatedFrameDataUri(videoPlayer, record);

        if (existingIdx >= 0) {
            list[existingIdx] = record;
            showToast('审片批注已更新', 'success', 2000);
        } else {
            list.push(record);
            showToast(`已保存第 #${list.length} 条审片批注`, 'success', 2000);
        }

        sortAnnotations(list);
        ReviewState.activeAnnotationId = record.id;
        saveReviewStorage();
        resetComposerForm();
        renderReviewList();
    }

    // 3. 绑定工具条事件
    stageToolbarHost?.addEventListener('click', (event) => {
        const toolBtn = event.target.closest?.('[data-review-tool]');
        if (toolBtn) {
            ReviewState.drawTool = toolBtn.dataset.reviewTool;
            stageToolbarHost.querySelectorAll('[data-review-tool]').forEach((b) => {
                b.classList.toggle('is-active', b === toolBtn);
            });
            overlay.syncTool();
            overlay.render();
        }
    });

    const GRID_ORDER = ['auto', 'thirds', 'fine', 'off'];
    const GRID_NAMES = { auto: '网格:自动', thirds: '网格:三分', fine: '网格:12格', off: '网格:关' };
    document.getElementById('reviewGridBtn')?.addEventListener('click', () => {
        const nextIdx = (GRID_ORDER.indexOf(ReviewState.gridMode) + 1) % GRID_ORDER.length;
        ReviewState.gridMode = GRID_ORDER[nextIdx];
        const label = document.getElementById('reviewGridLabel');
        if (label) label.textContent = GRID_NAMES[ReviewState.gridMode];
        overlay.render();
    });

    document.getElementById('reviewUndoStrokeBtn')?.addEventListener('click', () => {
        if (ReviewState.draft.strokes.length > 0) {
            ReviewState.draft.strokes = ReviewState.draft.strokes.slice(0, -1);
        } else if (ReviewState.draft.arrow) {
            ReviewState.draft.arrow = null;
        } else if (ReviewState.draft.target_box) {
            ReviewState.draft.target_box = null;
        } else if (ReviewState.draft.box) {
            ReviewState.draft.box = null;
        }
        renderDraftSummary();
        overlay.render();
    });

    document.getElementById('reviewClearDraftBtn')?.addEventListener('click', () => {
        ReviewState.draft = { box: null, target_box: null, arrow: null, strokes: [], end_time: null };
        renderDraftSummary();
        updateFrameReadout();
        overlay.render();
    });

    const stepFrame = (delta) => {
        if (!videoPlayer.src) return;
        videoPlayer.pause();
        const step = 1 / Math.max(1, ReviewState.fps);
        const maxDur = Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : Infinity;
        videoPlayer.currentTime = Math.max(0, Math.min(maxDur, (videoPlayer.currentTime || 0) + delta * step));
        updateFrameReadout();
        overlay.render();
    };
    document.getElementById('reviewPrevFrameBtn')?.addEventListener('click', () => stepFrame(-1));
    document.getElementById('reviewNextFrameBtn')?.addEventListener('click', () => stepFrame(1));

    const fpsSelect = document.getElementById('reviewFpsSelect');
    if (fpsSelect) {
        fpsSelect.value = String(ReviewState.fps);
        fpsSelect.addEventListener('change', () => {
            ReviewState.fps = Number(fpsSelect.value) || 30;
            updateFrameReadout();
            saveReviewStorage();
        });
    }

    // 4. 绑定检查器表单、筛选、列表与导出事件
    document.getElementById('reviewSaveBtn')?.addEventListener('click', saveAnnotationFromComposer);
    document.getElementById('reviewCancelEditBtn')?.addEventListener('click', resetComposerForm);

    document.getElementById('reviewBindRangeBtn')?.addEventListener('click', () => {
        const cur = videoPlayer.currentTime || 0;
        const duration = Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : cur + 2;
        if (Number.isFinite(AppState.inPoint) && AppState.inPoint < cur) {
            const start = AppState.inPoint;
            videoPlayer.currentTime = start;
            ReviewState.draft.end_time = cur;
        } else {
            ReviewState.draft.end_time = Math.min(duration, cur + 2);
        }
        renderDraftSummary();
        updateFrameReadout();
        showToast(`已设置区间终点 ${fmtReviewTimecode(ReviewState.draft.end_time)}`, 'info', 2000);
    });

    document.getElementById('reviewQuoteTranscriptBtn')?.addEventListener('click', () => {
        const cur = videoPlayer.currentTime || 0;
        const quote = typeof getTranscriptAtTime === 'function' ? getTranscriptAtTime(cur) : '';
        if (!quote) {
            showToast('当前时间点暂无识别台词（请先启用外部语音插件并完成语音转文字）', 'info', 2800);
            return;
        }
        const input = document.getElementById('reviewTextInput');
        if (input) {
            const prefix = input.value.trim() ? `${input.value.trim()}\n` : '';
            input.value = `${prefix}【台词】「${quote}」— `;
            input.focus();
        }
    });

    document.querySelectorAll('[data-review-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
            ReviewState.activeFilter = btn.dataset.reviewFilter;
            document.querySelectorAll('[data-review-filter]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
            });
            renderReviewList();
        });
    });

    document.getElementById('reviewClearAllBtn')?.addEventListener('click', () => {
        const video = getCurrentVideo();
        if (!video) return;
        ReviewState.annotationsByVideo[video.name] = [];
        ReviewState.activeAnnotationId = null;
        resetComposerForm();
        saveReviewStorage();
        renderReviewList();
        showToast('已清空当前视频的全部审片批注', 'info', 2000);
    });

    document.getElementById('reviewListContainer')?.addEventListener('click', (event) => {
        const actionBtn = event.target.closest?.('[data-ann-action]');
        const card = event.target.closest?.('[data-ann-id]');
        const annId = actionBtn?.dataset.annId || card?.dataset.annId;
        if (!annId) return;

        const list = getAnnotationsForVideo(getCurrentVideo());
        const ann = list.find((item) => item.id === annId);
        if (!ann) return;

        const action = actionBtn?.dataset.annAction;
        if (action === 'edit') {
            loadAnnotationIntoComposer(ann);
            return;
        }
        if (action === 'delete') {
            const idx = list.findIndex((item) => item.id === annId);
            if (idx !== -1) list.splice(idx, 1);
            if (ReviewState.editingId === annId) resetComposerForm();
            saveReviewStorage();
            renderReviewList();
            overlay.render();
            showToast('已删除该条批注', 'info', 1800);
            return;
        }
        if (action === 'to-clip') {
            const duration = Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : ann.time + 2;
            const start = ann.end_time != null ? ann.time : Math.max(0, ann.time - 0.5);
            const end = ann.end_time != null ? ann.end_time : Math.min(duration, ann.time + 1.5);
            const region = addRegionAtTime(start, end);
            if (region) {
                showToast(`已添加到剪辑队列（${fmtReviewTimecode(start)} → ${fmtReviewTimecode(end)}）`, 'success');
            } else {
                showToast('该时间段与已有剪辑片段重叠', 'warning');
            }
            return;
        }

        if (!event.target.closest('select')) {
            ReviewState.activeAnnotationId = ann.id;
            videoPlayer.pause();
            videoPlayer.currentTime = ann.time;
            updateFrameReadout();
            renderReviewList();
            overlay.render();
        }
    });

    document.getElementById('reviewListContainer')?.addEventListener('change', (event) => {
        const sel = event.target.closest?.('[data-ann-status]');
        if (!sel) return;
        const list = getAnnotationsForVideo(getCurrentVideo());
        const ann = list.find((item) => item.id === sel.dataset.annStatus);
        if (!ann) return;
        ann.status = sel.value;
        ann.updated_at = new Date().toISOString();
        saveReviewStorage();
        renderReviewList();
    });

    timelineTrackHost?.addEventListener('click', (event) => {
        const marker = event.target.closest?.('[data-marker-id]');
        if (!marker) return;
        const list = getAnnotationsForVideo(getCurrentVideo());
        const ann = list.find((item) => item.id === marker.dataset.markerId);
        if (!ann) return;
        ReviewState.activeAnnotationId = ann.id;
        videoPlayer.pause();
        videoPlayer.currentTime = ann.time;
        updateFrameReadout();
        renderReviewList();
        overlay.render();
    });

    // 多格式一键导出
    document.getElementById('reviewExportHtmlBtn')?.addEventListener('click', async () => {
        const list = getAnnotationsForVideo(getCurrentVideo());
        if (!list.length) return;
        const meta = getCurrentVideoMeta();
        const frames = await ensureAnnotationFrames(list);
        const html = renderHtmlReport(meta, list, { extractedFrames: frames });
        downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${sanitizeFilenameStem(meta.name)}_审片报告.html`);
        showToast('全中文离线 HTML 审片报告已导出', 'success');
    });

    document.getElementById('reviewExportDocxBtn')?.addEventListener('click', async () => {
        const list = getAnnotationsForVideo(getCurrentVideo());
        if (!list.length) return;
        const meta = getCurrentVideoMeta();
        const frames = await ensureAnnotationFrames(list);
        const bytes = buildDocxBytes(meta, list, frames);
        downloadBlob(
            new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
            `${sanitizeFilenameStem(meta.name)}_审片意见单.docx`
        );
        showToast('带红框截图 Word (.docx) 意见单已导出', 'success');
    });

    document.getElementById('reviewExportMdBtn')?.addEventListener('click', () => {
        const list = getAnnotationsForVideo(getCurrentVideo());
        if (!list.length) return;
        const meta = getCurrentVideoMeta();
        const md = renderMarkdownReport(meta, list);
        downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${sanitizeFilenameStem(meta.name)}_审片意见.md`);
        showToast('Markdown 审片意见已导出', 'success');
    });

    document.getElementById('reviewCopyChecklistBtn')?.addEventListener('click', async () => {
        const list = getAnnotationsForVideo(getCurrentVideo());
        if (!list.length) return;
        const meta = getCurrentVideoMeta();
        const text = buildWechatChecklistText(meta, list);
        try {
            await navigator.clipboard.writeText(text);
            showToast(`已复制 ${list.length} 条审片修改清单，可直接发微信`, 'success');
        } catch (error) {
            showToast('剪贴板复制失败，可改为导出 Markdown', 'warning');
        }
    });

    // 监听视频时间与切换事件
    videoPlayer.addEventListener('timeupdate', () => {
        if (isActive) updateFrameReadout();
    });
    videoPlayer.addEventListener('seeked', () => {
        if (isActive) updateFrameReadout();
    });
    videoPlayer.addEventListener('loadedmetadata', () => {
        if (isActive) {
            updateFrameReadout();
            renderTimelineMarkers();
            overlay.syncBounds();
        }
    });

    events.on('video:switched', () => {
        resetComposerForm();
        if (isActive) {
            renderReviewList();
            overlay.syncBounds();
        }
    });

    events.on('workspace:reset', () => {
        resetComposerForm();
        renderReviewList();
        overlay.setEnabled(false);
    });

    // 5. 注册到全局多模式工作台
    registerMode({
        id: 'review',
        label: '审片标注',
        icon: 'message-square',
        description: '视频画面红框/移位/箭头/画笔审片，一键导出 HTML / Word / Markdown 意见单',
        order: 2,
        onActivate() {
            isActive = true;
            document.getElementById('reviewToolbar')?.classList.remove('is-hidden');
            document.getElementById('reviewInspectorHost')?.classList.remove('is-hidden');
            document.getElementById('reviewInspectorPane')?.classList.remove('is-hidden');
            document.getElementById('clipInspectorShell')?.classList.add('is-hidden');
            const tabLabel = document.getElementById('primaryInspectorTabLabel');
            const tabIcon = document.getElementById('primaryInspectorTabIcon');
            if (tabLabel) tabLabel.textContent = '审片批注';
            if (tabIcon) tabIcon.innerHTML = icon('message-square', 'icon icon-sm');
            // 自动切回主 Tab，确保用户立即看到审片面板
            document.querySelector('#inspectorTabs [data-inspector-tab="segments"]')?.click();
            overlay.setEnabled(true);
            updateFrameReadout();
            renderDraftSummary();
            renderReviewList();
        },
        onDeactivate() {
            isActive = false;
            document.getElementById('reviewToolbar')?.classList.add('is-hidden');
            document.getElementById('reviewInspectorHost')?.classList.add('is-hidden');
            document.getElementById('reviewInspectorPane')?.classList.add('is-hidden');
            document.getElementById('clipInspectorShell')?.classList.remove('is-hidden');
            const tabLabel = document.getElementById('primaryInspectorTabLabel');
            const tabIcon = document.getElementById('primaryInspectorTabIcon');
            if (tabLabel) tabLabel.textContent = '剪辑片段';
            if (tabIcon) tabIcon.innerHTML = icon('layers', 'icon icon-sm');
            overlay.setEnabled(false);
            renderTimelineMarkers();
        }
    });

    return {
        overlay,
        renderReviewList,
        saveAnnotationFromComposer
    };
}
