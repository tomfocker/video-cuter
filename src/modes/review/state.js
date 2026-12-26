export const REVIEW_STATUS_META = Object.freeze({
    open: { label: '待修改', color: '#ef4444' },
    needs_review: { label: '待复核', color: '#f59e0b' },
    resolved: { label: '已解决', color: '#10b981' }
});

export const REVIEW_TAGS = Object.freeze([
    '画面',
    '字幕',
    '音频',
    '节奏',
    '转场',
    '配色',
    '其他'
]);

const STORAGE_KEY = 'videoCuter.reviewAnnotations.v1';

export const ReviewState = {
    fps: 30,
    annotationsByVideo: {},
    activeFilter: 'all',
    activeAnnotationId: null,
    editingId: null,
    drawTool: 'box', // 'select' | 'box' | 'move' | 'arrow' | 'pen'
    gridMode: 'auto', // 'off' | 'auto' | 'thirds' | 'fine'
    penColor: '#f97316',
    draft: {
        box: null,
        target_box: null,
        arrow: null,
        strokes: [],
        end_time: null
    }
};

export function normalizeStatus(status) {
    return Object.prototype.hasOwnProperty.call(REVIEW_STATUS_META, status) ? status : 'open';
}

export function timeToFrame(seconds, fps = ReviewState.fps) {
    const safeSec = Math.max(0, Number(seconds) || 0);
    const safeFps = Number(fps) > 0 ? Number(fps) : 30;
    return Math.round(safeSec * safeFps);
}

export function getVideoKey(video) {
    if (!video) return '';
    return String(video.name || '').trim();
}

export function getAnnotationsForVideo(video) {
    const key = getVideoKey(video);
    if (!key) return [];
    if (!Array.isArray(ReviewState.annotationsByVideo[key])) {
        ReviewState.annotationsByVideo[key] = [];
    }
    return ReviewState.annotationsByVideo[key];
}

export function sortAnnotations(list) {
    return list.sort((a, b) => {
        const dt = (Number(a.time) || 0) - (Number(b.time) || 0);
        if (Math.abs(dt) > 0.0005) return dt;
        return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
}

export function createAnnotationRecord(input = {}, fps = ReviewState.fps) {
    const time = Math.max(0, Number(input.time) || 0);
    const endTimeRaw = input.end_time != null ? Number(input.end_time) : null;
    const end_time = Number.isFinite(endTimeRaw) && endTimeRaw > time + 0.02 ? endTimeRaw : null;

    return {
        id: String(input.id || `ann_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
        time,
        frame: Number.isFinite(Number(input.frame)) ? Math.trunc(Number(input.frame)) : timeToFrame(time, fps),
        end_time,
        end_frame: end_time != null
            ? (Number.isFinite(Number(input.end_frame)) ? Math.trunc(Number(input.end_frame)) : timeToFrame(end_time, fps))
            : null,
        status: normalizeStatus(input.status),
        tag: String(input.tag || '').trim(),
        text: String(input.text || '').trim(),
        resolution_note: String(input.resolution_note || '').trim(),
        box: input.box ? cloneBox(input.box) : null,
        target_box: input.target_box ? cloneBox(input.target_box) : null,
        arrow: input.arrow ? cloneArrow(input.arrow) : null,
        strokes: Array.isArray(input.strokes) ? cloneStrokes(input.strokes) : [],
        frame_data_uri: typeof input.frame_data_uri === 'string' ? input.frame_data_uri : '',
        created_at: input.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
}

export function cloneBox(box) {
    if (!box || typeof box !== 'object') return null;
    const x = Number(box.x);
    const y = Number(box.y);
    const w = Number(box.w);
    const h = Number(box.h);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
    return {
        x: Math.max(0, Math.min(1, x)),
        y: Math.max(0, Math.min(1, y)),
        w: Math.max(0.002, Math.min(1, w)),
        h: Math.max(0.002, Math.min(1, h))
    };
}

export function cloneArrow(arrow) {
    if (!arrow || typeof arrow !== 'object') return null;
    const x1 = Number(arrow.x1);
    const y1 = Number(arrow.y1);
    const x2 = Number(arrow.x2);
    const y2 = Number(arrow.y2);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    return {
        x1: Math.max(0, Math.min(1, x1)),
        y1: Math.max(0, Math.min(1, y1)),
        x2: Math.max(0, Math.min(1, x2)),
        y2: Math.max(0, Math.min(1, y2))
    };
}

export function cloneStrokes(strokes) {
    if (!Array.isArray(strokes)) return [];
    return strokes
        .filter((s) => s && Array.isArray(s.points) && s.points.length >= 2)
        .map((s) => ({
            color: String(s.color || '#f97316'),
            width: Number(s.width) || 3,
            points: s.points.map((pt) => ({
                x: Math.max(0, Math.min(1, Number(pt.x) || 0)),
                y: Math.max(0, Math.min(1, Number(pt.y) || 0))
            }))
        }));
}

export function clearDraft() {
    ReviewState.editingId = null;
    ReviewState.draft = {
        box: null,
        target_box: null,
        arrow: null,
        strokes: [],
        end_time: null
    };
}

export function saveReviewStorage(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
        const serializable = {};
        Object.entries(ReviewState.annotationsByVideo).forEach(([videoName, list]) => {
            if (!Array.isArray(list) || list.length === 0) return;
            // 不把大体积 base64 截图塞进 localStorage，导出或打开时实时抓帧补齐
            serializable[videoName] = list.map(({ frame_data_uri, ...rest }) => rest);
        });
        storage.setItem(STORAGE_KEY, JSON.stringify({
            fps: ReviewState.fps,
            annotationsByVideo: serializable
        }));
    } catch (error) {
        console.warn('[review] failed to persist review annotations:', error);
    }
}

export function loadReviewStorage(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    if (!storage || typeof storage.getItem !== 'function') return;
    try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Number(parsed?.fps) > 0) {
            ReviewState.fps = Number(parsed.fps);
        }
        if (parsed?.annotationsByVideo && typeof parsed.annotationsByVideo === 'object') {
            const restored = {};
            Object.entries(parsed.annotationsByVideo).forEach(([key, list]) => {
                if (Array.isArray(list)) {
                    restored[key] = sortAnnotations(list.map((item) => createAnnotationRecord(item, ReviewState.fps)));
                }
            });
            ReviewState.annotationsByVideo = restored;
        }
    } catch (error) {
        console.warn('[review] failed to restore review annotations:', error);
    }
}
