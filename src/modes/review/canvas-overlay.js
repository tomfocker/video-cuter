import { ReviewState, cloneBox, cloneArrow, cloneStrokes, timeToFrame } from './state.js';

export function hitTestBoxHandles(box, pt, prefix) {
    if (!box) return null;
    const x1 = box.x;
    const y1 = box.y;
    const x2 = box.x + box.w;
    const y2 = box.y + box.h;
    const corners = [
        ['nw', x1, y1, x2, y2],
        ['ne', x2, y1, x1, y2],
        ['sw', x1, y2, x2, y1],
        ['se', x2, y2, x1, y1]
    ];
    for (const [corner, cx, cy, ax, ay] of corners) {
        if (Math.hypot(pt.x - cx, pt.y - cy) < 0.028) {
            return { kind: `${prefix}-corner`, corner, ax, ay };
        }
    }
    if (pt.x >= x1 && pt.x <= x2 && pt.y >= y1 && pt.y <= y2) {
        return { kind: `${prefix}-move`, dx: pt.x - x1, dy: pt.y - y1, w: box.w, h: box.h };
    }
    return null;
}

function traceRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
}

function drawLabelPill(ctx, text, x, y, bg, canvasW, canvasH, dpr) {
    ctx.save();
    ctx.font = `600 ${11 * dpr}px 'JetBrains Mono', ui-monospace, monospace`;
    const padX = 5.5 * dpr;
    const tw = ctx.measureText(text).width + padX * 2;
    const th = 18 * dpr;
    const px = Math.min(Math.max(2 * dpr, x), Math.max(2 * dpr, canvasW - tw - 2 * dpr));
    const py = y < 2 * dpr ? Math.min(canvasH - th - 2 * dpr, y + th + 6 * dpr) : y;

    ctx.fillStyle = bg;
    traceRoundedRect(ctx, px, py, tw, th, 4 * dpr);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1 * dpr;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, px + padX, py + 12.5 * dpr);
    ctx.restore();
}

function drawBoxShape(ctx, box, width, height, dpr, { stroke, fill, label, dashed = false, showHandles = false }) {
    if (!box) return;
    const x = box.x * width;
    const y = box.y * height;
    const bw = box.w * width;
    const bh = box.h * height;

    ctx.save();
    if (dashed) ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2.2 * dpr;
    traceRoundedRect(ctx, x, y, bw, bh, 4 * dpr);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    if (showHandles) {
        const hs = 4.5 * dpr;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.6 * dpr;
        for (const [cx, cy] of [
            [x, y],
            [x + bw, y],
            [x, y + bh],
            [x + bw, y + bh]
        ]) {
            ctx.beginPath();
            ctx.rect(cx - hs, cy - hs, hs * 2, hs * 2);
            ctx.fill();
            ctx.stroke();
        }
    }

    if (label) {
        drawLabelPill(ctx, label, x, y - 21 * dpr, stroke, width, height, dpr);
    }
    ctx.restore();
}

function drawArrowShape(ctx, arrow, width, height, dpr, { stroke = '#facc15', label = '' } = {}) {
    if (!arrow) return;
    const x1 = arrow.x1 * width;
    const y1 = arrow.y1 * height;
    const x2 = arrow.x2 * width;
    const y2 = arrow.y2 * height;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist < 4 * dpr) return;

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.min(dist * 0.52, 15 * dpr);
    const spread = Math.PI / 6.2;
    const sx = x2 - headLen * 0.65 * Math.cos(angle);
    const sy = y2 - headLen * 0.65 * Math.sin(angle);

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = 5.2 * dpr;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(sx, sy);
    ctx.stroke();

    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2.8 * dpr;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(sx, sy);
    ctx.stroke();

    ctx.fillStyle = stroke;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - spread), y2 - headLen * Math.sin(angle - spread));
    ctx.lineTo(x2 - headLen * Math.cos(angle + spread), y2 - headLen * Math.sin(angle + spread));
    ctx.closePath();
    ctx.fill();

    if (label) {
        drawLabelPill(ctx, label, x1 - 16 * dpr, y1 - 24 * dpr, stroke, width, height, dpr);
    }
    ctx.restore();
}

function drawStrokesShape(ctx, strokes, width, height, dpr, fallbackColor = '#f97316') {
    if (!Array.isArray(strokes) || strokes.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const s of strokes) {
        if (!s || !Array.isArray(s.points) || s.points.length < 2) continue;
        const lw = Math.max(2, Number(s.width) || 3) * dpr;
        ctx.beginPath();
        ctx.moveTo(s.points[0].x * width, s.points[0].y * height);
        for (let i = 1; i < s.points.length; i++) {
            ctx.lineTo(s.points[i].x * width, s.points[i].y * height);
        }
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.lineWidth = lw + 2 * dpr;
        ctx.stroke();
        ctx.strokeStyle = s.color || fallbackColor;
        ctx.lineWidth = lw;
        ctx.stroke();
    }
    ctx.restore();
}

function formatMoveBadge(srcBox, dstBox, videoW, videoH) {
    if (!dstBox) return '';
    if (!srcBox || !(videoW > 0) || !(videoH > 0)) return '目标位置';
    const dx = Math.round(((dstBox.x + dstBox.w / 2) - (srcBox.x + srcBox.w / 2)) * videoW);
    const dy = Math.round(((dstBox.y + dstBox.h / 2) - (srcBox.y + srcBox.h / 2)) * videoH);
    const sx = dstBox.w / Math.max(0.001, srcBox.w);
    const sy = dstBox.h / Math.max(0.001, srcBox.h);
    const sc = Math.abs(sx - 1) > 0.04 || Math.abs(sy - 1) > 0.04 ? ` · ${((sx + sy) / 2).toFixed(2)}×` : '';
    return `${dx >= 0 ? '+' : ''}${dx}px, ${dy >= 0 ? '+' : ''}${dy}px${sc}`;
}

export function drawAnnotationMarkup(ctx, annotation, width, height, {
    dpr = 1,
    videoW = width,
    videoH = height,
    badgeLabel = '',
    isActive = false,
    showHandles = false
} = {}) {
    if (!annotation) return;
    const boxStroke = isActive ? '#ef4444' : 'rgba(239, 68, 68, 0.88)';
    const boxFill = isActive ? 'rgba(239, 68, 68, 0.16)' : 'rgba(239, 68, 68, 0.10)';

    if (annotation.box) {
        drawBoxShape(ctx, annotation.box, width, height, dpr, {
            stroke: boxStroke,
            fill: boxFill,
            label: badgeLabel || (showHandles ? '红框' : ''),
            showHandles
        });
    }

    if (annotation.target_box) {
        const moveLabel = formatMoveBadge(annotation.box, annotation.target_box, videoW, videoH);
        drawBoxShape(ctx, annotation.target_box, width, height, dpr, {
            stroke: '#22c55e',
            fill: 'rgba(34, 197, 94, 0.14)',
            label: moveLabel,
            dashed: true,
            showHandles
        });
        if (annotation.box) {
            drawArrowShape(
                ctx,
                {
                    x1: annotation.box.x + annotation.box.w / 2,
                    y1: annotation.box.y + annotation.box.h / 2,
                    x2: annotation.target_box.x + annotation.target_box.w / 2,
                    y2: annotation.target_box.y + annotation.target_box.h / 2
                },
                width,
                height,
                dpr,
                { stroke: '#22c55e' }
            );
        }
    }

    if (annotation.arrow) {
        drawArrowShape(ctx, annotation.arrow, width, height, dpr, {
            stroke: '#facc15',
            label: annotation.box ? '' : badgeLabel
        });
    }

    if (Array.isArray(annotation.strokes) && annotation.strokes.length > 0) {
        drawStrokesShape(ctx, annotation.strokes, width, height, dpr);
    }
}

export function renderAnnotatedFrameDataUri(videoPlayer, annotation, { maxWidth = 1280, quality = 0.88 } = {}) {
    if (!videoPlayer || !videoPlayer.videoWidth || !videoPlayer.videoHeight) return '';
    const srcW = videoPlayer.videoWidth;
    const srcH = videoPlayer.videoHeight;
    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    ctx.drawImage(videoPlayer, 0, 0, outW, outH);
    const dpr = Math.max(1, outW / 720);
    drawAnnotationMarkup(ctx, annotation, outW, outH, {
        dpr,
        videoW: srcW,
        videoH: srcH,
        isActive: true,
        showHandles: false
    });

    try {
        return canvas.toDataURL('image/jpeg', quality);
    } catch (error) {
        console.warn('[review] canvas export failed:', error);
        return '';
    }
}

export function createReviewOverlayController({ videoPlayer, stageElement, getAnnotations, onDraftChange }) {
    const canvas = document.createElement('canvas');
    canvas.id = 'reviewOverlayCanvas';
    canvas.className = 'review-overlay-canvas is-hidden';
    stageElement.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    let enabled = false;
    let dragSession = null;
    let hoverPt = null;
    let resizeObserver = null;

    function getVideoRenderRect() {
        const stageRect = stageElement.getBoundingClientRect();
        const playerRect = videoPlayer.getBoundingClientRect();
        if (!playerRect.width || !playerRect.height) return null;

        const vw = videoPlayer.videoWidth || playerRect.width;
        const vh = videoPlayer.videoHeight || playerRect.height;
        const videoAspect = vw / Math.max(1, vh);
        const boxAspect = playerRect.width / Math.max(1, playerRect.height);

        let renderW = playerRect.width;
        let renderH = playerRect.height;
        let offsetX = 0;
        let offsetY = 0;

        if (videoAspect > boxAspect) {
            renderH = playerRect.width / videoAspect;
            offsetY = (playerRect.height - renderH) / 2;
        } else {
            renderW = playerRect.height * videoAspect;
            offsetX = (playerRect.width - renderW) / 2;
        }

        return {
            left: playerRect.left - stageRect.left + offsetX,
            top: playerRect.top - stageRect.top + offsetY,
            width: renderW,
            height: renderH
        };
    }

    function syncBounds() {
        if (!enabled) return;
        const rect = getVideoRenderRect();
        if (!rect || rect.width < 10 || rect.height < 10) return;

        const dpr = window.devicePixelRatio || 1;
        canvas.style.left = `${rect.left}px`;
        canvas.style.top = `${rect.top}px`;
        canvas.style.width = `${rect.width}px`;
        canvas.style.height = `${rect.height}px`;

        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round(rect.height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }
        render();
    }

    function isAnnotationVisibleAtFrame(ann, frameIndex) {
        const startF = typeof ann.frame === 'number' ? ann.frame : timeToFrame(ann.time, ReviewState.fps);
        if (ann.end_time != null && ann.end_time > ann.time) {
            const endF = typeof ann.end_frame === 'number' ? ann.end_frame : timeToFrame(ann.end_time, ReviewState.fps);
            return frameIndex >= startF && frameIndex <= endF;
        }
        return Math.abs(frameIndex - startF) <= 1;
    }

    function drawGrid(dpr) {
        const mode = ReviewState.gridMode;
        const hasDraftBox = Boolean(ReviewState.draft.box || ReviewState.draft.target_box);
        const show = mode === 'fine' || mode === 'thirds' || (mode === 'auto' && (Boolean(dragSession) || hasDraftBox));
        if (!show) return;

        const w = canvas.width;
        const h = canvas.height;
        const vw = videoPlayer.videoWidth || Math.round(w / dpr) || 1280;
        const vh = videoPlayer.videoHeight || Math.round(h / dpr) || 720;

        ctx.save();
        if (mode === 'fine' || mode === 'auto') {
            ctx.lineWidth = 1 * dpr;
            for (let i = 1; i < 12; i++) {
                if (i % 4 === 0 || i === 6) continue;
                const x = Math.round((w * i) / 12) + 0.5;
                const y = Math.round((h * i) / 12) + 0.5;
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, h);
                ctx.moveTo(0, y);
                ctx.lineTo(w, y);
                ctx.stroke();
            }
        }

        ctx.lineWidth = 1.2 * dpr;
        for (const frac of [1 / 3, 2 / 3]) {
            const x = Math.round(w * frac) + 0.5;
            const y = Math.round(h * frac) + 0.5;
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.45)';
        ctx.beginPath();
        ctx.moveTo(Math.round(w * 0.5) + 0.5, 0);
        ctx.lineTo(Math.round(w * 0.5) + 0.5, h);
        ctx.moveTo(0, Math.round(h * 0.5) + 0.5);
        ctx.lineTo(w, Math.round(h * 0.5) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);

        if (hoverPt && (ReviewState.drawTool === 'box' || ReviewState.drawTool === 'move')) {
            const activeBox = ReviewState.drawTool === 'move' ? ReviewState.draft.target_box : ReviewState.draft.box;
            const hud = activeBox && activeBox.w > 0.004
                ? `x:${Math.round(activeBox.x * vw)} y:${Math.round(activeBox.y * vh)} · ${Math.round(activeBox.w * vw)}×${Math.round(activeBox.h * vh)}px`
                : `x:${Math.round(hoverPt.x * vw)} y:${Math.round(hoverPt.y * vh)}px`;
            drawLabelPill(ctx, hud, hoverPt.x * w + 10 * dpr, hoverPt.y * h + 10 * dpr, 'rgba(11, 13, 16, 0.86)', w, h, dpr);
        }
        ctx.restore();
    }

    function render() {
        if (!ctx || !enabled) return;
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        drawGrid(dpr);

        const vw = videoPlayer.videoWidth || Math.round(w / dpr);
        const vh = videoPlayer.videoHeight || Math.round(h / dpr);
        const currentFrame = timeToFrame(videoPlayer.currentTime || 0, ReviewState.fps);
        const annotations = getAnnotations();

        annotations.forEach((ann, idx) => {
            if (!ann || ann.id === ReviewState.editingId) return;
            if (!isAnnotationVisibleAtFrame(ann, currentFrame)) return;
            drawAnnotationMarkup(ctx, ann, w, h, {
                dpr,
                videoW: vw,
                videoH: vh,
                badgeLabel: `#${idx + 1}`,
                isActive: ann.id === ReviewState.activeAnnotationId,
                showHandles: false
            });
        });

        drawAnnotationMarkup(ctx, ReviewState.draft, w, h, {
            dpr,
            videoW: vw,
            videoH: vh,
            badgeLabel: ReviewState.editingId ? '编辑中' : '新标注',
            isActive: true,
            showHandles: true
        });
    }

    function relPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
            y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)))
        };
    }

    function onPointerDown(event) {
        if (!enabled || ReviewState.drawTool === 'select' || event.button !== 0) return;
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        if (!videoPlayer.paused) videoPlayer.pause();

        const pt = relPoint(event);
        hoverPt = pt;

        const targetHit = hitTestBoxHandles(ReviewState.draft.target_box, pt, 'target');
        const boxHit = targetHit || hitTestBoxHandles(ReviewState.draft.box, pt, 'box');
        if (boxHit && (ReviewState.drawTool === 'box' || ReviewState.drawTool === 'move')) {
            dragSession = boxHit;
            render();
            return;
        }

        if (ReviewState.drawTool === 'box') {
            ReviewState.draft.box = { x: pt.x, y: pt.y, w: 0.002, h: 0.002 };
            dragSession = { kind: 'new-box', ax: pt.x, ay: pt.y };
        } else if (ReviewState.drawTool === 'move') {
            ReviewState.draft.target_box = { x: pt.x, y: pt.y, w: 0.002, h: 0.002 };
            dragSession = { kind: 'new-target', ax: pt.x, ay: pt.y };
        } else if (ReviewState.drawTool === 'arrow') {
            ReviewState.draft.arrow = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
            dragSession = { kind: 'new-arrow', x1: pt.x, y1: pt.y };
        } else if (ReviewState.drawTool === 'pen') {
            const stroke = { color: ReviewState.penColor, width: 3, points: [pt] };
            ReviewState.draft.strokes = [...ReviewState.draft.strokes, stroke];
            dragSession = { kind: 'pen', stroke };
        }
        render();
    }

    function onPointerMove(event) {
        if (!enabled) return;
        const pt = relPoint(event);
        hoverPt = pt;

        if (!dragSession) {
            if (ReviewState.drawTool === 'box' || ReviewState.drawTool === 'move') {
                const hit = hitTestBoxHandles(ReviewState.draft.target_box, pt, 'target') ||
                    hitTestBoxHandles(ReviewState.draft.box, pt, 'box');
                canvas.style.cursor = hit
                    ? (hit.kind.endsWith('-move') ? 'move' : 'nwse-resize')
                    : 'crosshair';
                render();
            }
            return;
        }

        if (dragSession.kind === 'new-box' || dragSession.kind === 'box-corner') {
            ReviewState.draft.box = {
                x: Math.min(dragSession.ax, pt.x),
                y: Math.min(dragSession.ay, pt.y),
                w: Math.max(0.004, Math.abs(pt.x - dragSession.ax)),
                h: Math.max(0.004, Math.abs(pt.y - dragSession.ay))
            };
        } else if (dragSession.kind === 'new-target' || dragSession.kind === 'target-corner') {
            ReviewState.draft.target_box = {
                x: Math.min(dragSession.ax, pt.x),
                y: Math.min(dragSession.ay, pt.y),
                w: Math.max(0.004, Math.abs(pt.x - dragSession.ax)),
                h: Math.max(0.004, Math.abs(pt.y - dragSession.ay))
            };
        } else if (dragSession.kind === 'box-move') {
            ReviewState.draft.box = {
                x: Math.max(0, Math.min(1 - dragSession.w, pt.x - dragSession.dx)),
                y: Math.max(0, Math.min(1 - dragSession.h, pt.y - dragSession.dy)),
                w: dragSession.w,
                h: dragSession.h
            };
        } else if (dragSession.kind === 'target-move') {
            ReviewState.draft.target_box = {
                x: Math.max(0, Math.min(1 - dragSession.w, pt.x - dragSession.dx)),
                y: Math.max(0, Math.min(1 - dragSession.h, pt.y - dragSession.dy)),
                w: dragSession.w,
                h: dragSession.h
            };
        } else if (dragSession.kind === 'new-arrow') {
            ReviewState.draft.arrow = { x1: dragSession.x1, y1: dragSession.y1, x2: pt.x, y2: pt.y };
        } else if (dragSession.kind === 'pen') {
            const last = dragSession.stroke.points[dragSession.stroke.points.length - 1];
            if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.004) {
                dragSession.stroke.points.push(pt);
            }
        }
        render();
    }

    function onPointerUp(event) {
        if (!dragSession) return;
        try { canvas.releasePointerCapture(event.pointerId); } catch (e) {}

        if (dragSession.kind === 'new-box' && ReviewState.draft.box) {
            if (ReviewState.draft.box.w < 0.01 && ReviewState.draft.box.h < 0.01) {
                ReviewState.draft.box = null;
            }
        }
        if (dragSession.kind === 'new-target' && ReviewState.draft.target_box) {
            if (ReviewState.draft.target_box.w < 0.01 && ReviewState.draft.target_box.h < 0.01) {
                ReviewState.draft.target_box = null;
            }
        }
        if (dragSession.kind === 'new-arrow' && ReviewState.draft.arrow) {
            const a = ReviewState.draft.arrow;
            if (Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 0.015) {
                ReviewState.draft.arrow = null;
            }
        }
        if (dragSession.kind === 'pen' && dragSession.stroke.points.length < 2) {
            ReviewState.draft.strokes = ReviewState.draft.strokes.slice(0, -1);
        }

        dragSession = null;
        render();
        onDraftChange?.();
    }

    function onPointerLeave() {
        hoverPt = null;
        if (!dragSession) render();
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => syncBounds());
        resizeObserver.observe(stageElement);
        resizeObserver.observe(videoPlayer);
    }

    const onVideoEvent = () => {
        if (!enabled) return;
        syncBounds();
        render();
    };
    videoPlayer.addEventListener('loadedmetadata', onVideoEvent);
    videoPlayer.addEventListener('timeupdate', onVideoEvent);
    videoPlayer.addEventListener('seeked', onVideoEvent);

    function setToolCursor() {
        const interactive = enabled && ReviewState.drawTool !== 'select';
        canvas.classList.toggle('is-interactive', interactive);
        canvas.style.cursor = interactive ? 'crosshair' : 'default';
    }

    return {
        setEnabled(flag) {
            enabled = Boolean(flag);
            canvas.classList.toggle('is-hidden', !enabled);
            setToolCursor();
            if (enabled) {
                requestAnimationFrame(() => syncBounds());
            }
        },
        syncTool: setToolCursor,
        syncBounds,
        render,
        getSnapshotDraft() {
            return {
                box: cloneBox(ReviewState.draft.box),
                target_box: cloneBox(ReviewState.draft.target_box),
                arrow: cloneArrow(ReviewState.draft.arrow),
                strokes: cloneStrokes(ReviewState.draft.strokes)
            };
        },
        destroy() {
            resizeObserver?.disconnect();
            videoPlayer.removeEventListener('loadedmetadata', onVideoEvent);
            videoPlayer.removeEventListener('timeupdate', onVideoEvent);
            videoPlayer.removeEventListener('seeked', onVideoEvent);
            canvas.remove();
        }
    };
}
