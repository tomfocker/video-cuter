const STATUS_LABELS = Object.freeze({
    open: '待修改',
    needs_review: '待复核',
    resolved: '已解决'
});

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const pad2 = (n) => String(n).padStart(2, '0');
const pad3 = (n) => String(n).padStart(3, '0');
const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function fmtReviewTimecode(seconds) {
    const totalMs = Math.round(Math.max(0, num(seconds)) * 1000);
    const totalS = Math.floor(totalMs / 1000);
    const totalM = Math.floor(totalS / 60);
    const h = Math.floor(totalM / 60);
    const body = `${pad2(totalM % 60)}:${pad2(totalS % 60)}.${pad3(totalMs % 1000)}`;
    return h > 0 ? `${pad2(h)}:${body}` : body;
}

export function fmtLocalDateTime(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    if (Number.isNaN(d.getTime())) return String(dateInput || '');
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function isBox(b) {
    return Boolean(b && typeof b === 'object' && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(Number(b[k]))));
}

export function isArrow(a) {
    return Boolean(a && typeof a === 'object' && ['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(Number(a[k]))));
}

export function boxPixels(b, W, H) {
    return {
        x: Math.round(num(b.x) * W),
        y: Math.round(num(b.y) * H),
        w: Math.max(1, Math.round(num(b.w) * W)),
        h: Math.max(1, Math.round(num(b.h) * H))
    };
}

export function computeMoveDelta(box, target, W, H) {
    if (!isBox(box) || !isBox(target) || !(W > 0) || !(H > 0)) return null;
    const a = boxPixels(box, W, H);
    const b = boxPixels(target, W, H);
    return {
        dx_px: Math.round(b.x + b.w / 2 - (a.x + a.w / 2)),
        dy_px: Math.round(b.y + b.h / 2 - (a.y + a.h / 2)),
        scale_x: Math.round((b.w / a.w) * 1000) / 1000
    };
}

function normStatus(s) {
    return Object.prototype.hasOwnProperty.call(STATUS_LABELS, s) ? s : 'open';
}

export function buildWechatChecklistText(meta = {}, annotations = [], { onlyUnresolved = false } = {}) {
    const W = Math.max(0, Math.trunc(num(meta.width)));
    const H = Math.max(0, Math.trunc(num(meta.height)));
    const fps = num(meta.fps, 30) > 0 ? num(meta.fps, 30) : 30;
    const all = Array.isArray(annotations) ? annotations : [];
    const list = onlyUnresolved ? all.filter((a) => normStatus(a.status) !== 'resolved') : all;
    const finalItems = list.length > 0 ? list : all;

    const header = [
        `【视频审片修改意见】${meta.name || '未命名视频'}`,
        `规格：${W}×${H} · ${fps} fps · 时长 ${fmtReviewTimecode(meta.duration)} · 共 ${finalItems.length} 条修改意见：`
    ].join('\n');

    const blocks = finalItems.map((a, idx) => {
        const statusCn = STATUS_LABELS[normStatus(a.status)];
        let tc = fmtReviewTimecode(a.time);
        if (a.end_time != null && num(a.end_time) > num(a.time)) tc += ` → ${fmtReviewTimecode(a.end_time)}`;
        let fr = `第${Math.trunc(num(a.frame))}帧`;
        if (a.end_frame != null && num(a.end_frame) > num(a.frame)) fr += `–${Math.trunc(num(a.end_frame))}帧`;
        const tag = oneLine(a.tag) ? ` [${oneLine(a.tag)}]` : '';

        const lines = [`${idx + 1}. [${tc} · ${fr}]（${statusCn}）${tag} ${oneLine(a.text) || '（无文字备注）'}`];
        if (isBox(a.box)) {
            const p = W > 0 && H > 0 ? boxPixels(a.box, W, H) : null;
            lines.push(
                `   - 标注红框：${p ? `${p.w}×${p.h}px，左上角 (${p.x}, ${p.y})` : `x=${num(a.box.x).toFixed(2)}, y=${num(a.box.y).toFixed(2)}, w=${num(a.box.w).toFixed(2)}, h=${num(a.box.h).toFixed(2)}`}`
            );
        }
        if (isBox(a.target_box)) {
            const d = computeMoveDelta(a.box, a.target_box, W, H);
            if (d) {
                lines.push(`   - 目标移位：水平 ${signed(d.dx_px)}px，垂直 ${signed(d.dy_px)}px，缩放 ${d.scale_x.toFixed(2)}×`);
            }
        }
        if (isArrow(a.arrow)) {
            lines.push(`   - 箭头指向：(${num(a.arrow.x1).toFixed(2)}, ${num(a.arrow.y1).toFixed(2)}) → (${num(a.arrow.x2).toFixed(2)}, ${num(a.arrow.y2).toFixed(2)})`);
        }
        if (Array.isArray(a.strokes) && a.strokes.length) {
            lines.push(`   - 画笔标注：共 ${a.strokes.length} 笔（见配套截图）`);
        }
        if (oneLine(a.resolution_note)) {
            lines.push(`   - 处理说明：${oneLine(a.resolution_note)}`);
        }
        return lines.join('\n');
    });

    return `${header}\n\n${blocks.join('\n')}\n\n（具体红框位置可对照配套 HTML 审片报告或 Word 意见单查看。）`;
}

export function renderMarkdownReport(meta = {}, annotations = [], { generatedAt = '' } = {}) {
    const W = Math.max(0, Math.trunc(num(meta.width)));
    const H = Math.max(0, Math.trunc(num(meta.height)));
    const fps = num(meta.fps, 30) > 0 ? num(meta.fps, 30) : 30;
    const list = Array.isArray(annotations) ? annotations : [];
    const counts = { open: 0, needs_review: 0, resolved: 0 };
    list.forEach((a) => { counts[normStatus(a?.status)]++; });

    const lines = [
        `# 视频审片修改意见单 — ${meta.name || '未命名视频'}`,
        '',
        `- **视频文件**：\`${meta.name || '未命名视频'}\``,
        `- **画面规格**：${W}×${H} · ${fps} fps · 时长 \`${fmtReviewTimecode(meta.duration)}\``,
        `- **意见统计**：共 **${list.length}** 条（待修改 ${counts.open} / 待复核 ${counts.needs_review} / 已解决 ${counts.resolved}）`,
        `- **导出时间**：${fmtLocalDateTime(generatedAt)}`,
        '',
        '---',
        ''
    ];

    if (list.length === 0) {
        lines.push('> 暂无审片意见。', '');
        return lines.join('\n');
    }

    list.forEach((a, idx) => {
        const statusCn = STATUS_LABELS[normStatus(a.status)];
        let tc = fmtReviewTimecode(a.time);
        if (a.end_time != null && num(a.end_time) > num(a.time)) tc += ` → ${fmtReviewTimecode(a.end_time)}`;
        let fr = `第 ${Math.trunc(num(a.frame))} 帧`;
        if (a.end_frame != null && num(a.end_frame) > num(a.frame)) fr += `–${Math.trunc(num(a.end_frame))} 帧`;
        const tag = oneLine(a.tag) ? ` · \`${oneLine(a.tag)}\`` : '';

        lines.push(`## #${idx + 1} \`${tc}\`（${fr}）— ${statusCn}${tag}`);
        lines.push('');
        lines.push(String(a.text || '（未填写文字意见）').trim());
        lines.push('');

        const metaNotes = [];
        if (isBox(a.box)) {
            const p = W > 0 && H > 0 ? boxPixels(a.box, W, H) : null;
            metaNotes.push(`红框标注：${p ? `${p.w}×${p.h}px @ (${p.x}, ${p.y})` : '已标注'}`);
        }
        if (isBox(a.target_box)) {
            const d = computeMoveDelta(a.box, a.target_box, W, H);
            metaNotes.push(d ? `目标移位：Δx=${signed(d.dx_px)}px, Δy=${signed(d.dy_px)}px, 缩放 ${d.scale_x.toFixed(2)}×` : '已标注目标框');
        }
        if (isArrow(a.arrow)) metaNotes.push('箭头指向已标注');
        if (Array.isArray(a.strokes) && a.strokes.length) metaNotes.push(`画笔 ${a.strokes.length} 笔`);
        if (metaNotes.length) {
            lines.push(`- **画面标记**：${metaNotes.join('；')}`);
        }
        if (oneLine(a.resolution_note)) {
            lines.push(`- **处理说明**：${oneLine(a.resolution_note)}`);
        }
        if (metaNotes.length || oneLine(a.resolution_note)) lines.push('');
    });

    return lines.join('\n');
}
