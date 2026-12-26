/**
 * 全中文单文件离线 HTML 审片报告生成器（零外部依赖、全量内嵌带红框关键帧截图、打印/微信分享友好）。
 * 适配自同工作区已验证的 video-annotator html_report.mjs。
 */
import { fmtReviewTimecode, fmtLocalDateTime, isBox, isArrow, boxPixels, computeMoveDelta } from './markdown-report.js';

const STATUS_LABELS = Object.freeze({
    open: '待修改',
    needs_review: '待复核',
    resolved: '已解决'
});

const DATA_URI_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f2 = (v) => num(v).toFixed(2);
const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function escapeHtml(value, { apos = '&#39;' } = {}) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, apos);
}

export function safeImageDataUri(value) {
    const s = typeof value === 'string' ? value.trim() : '';
    return s && DATA_URI_RE.test(s) ? s : '';
}

function jsonForScript(value) {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function normStatus(s) {
    return Object.prototype.hasOwnProperty.call(STATUS_LABELS, s) ? s : 'open';
}

function fmtFps(fps) {
    const f = num(fps, 30);
    return Number.isInteger(f) ? String(f) : String(Number(f.toPrecision(5)));
}

function normMeta(raw = {}) {
    const path = String(raw.path || '');
    return {
        path,
        name: String(raw.name || path.split(/[\\/]/).pop() || '未命名视频'),
        width: Math.max(0, Math.trunc(num(raw.width))),
        height: Math.max(0, Math.trunc(num(raw.height))),
        fps: num(raw.fps, 30) > 0 ? num(raw.fps, 30) : 30,
        duration: Math.max(0, num(raw.duration)),
        total_frames: Math.max(0, Math.trunc(num(raw.total_frames)))
    };
}

function promptBlock(a, meta) {
    const statusCn = STATUS_LABELS[normStatus(a.status)];
    const W = meta.width;
    const H = meta.height;
    let tc = fmtReviewTimecode(a.time);
    if (a.end_time != null && num(a.end_time) > num(a.time)) tc += ` → ${fmtReviewTimecode(a.end_time)}`;
    let fr = `第${Math.trunc(num(a.frame))}帧`;
    if (a.end_frame != null && num(a.end_frame) > num(a.frame)) fr += `–${Math.trunc(num(a.end_frame))}帧`;
    const tag = oneLine(a.tag) ? ` [${oneLine(a.tag)}]` : '';

    const lines = [`{n}. [${tc} · ${fr}]（${statusCn}）${tag} ${oneLine(a.text) || '（无文字备注）'}`];
    if (isBox(a.box)) {
        const p = W > 0 && H > 0 ? boxPixels(a.box, W, H) : null;
        lines.push(`   - 标注红框：${p ? `${p.w}×${p.h}px，左上角 (${p.x}, ${p.y})` : `x=${f2(a.box.x)}, y=${f2(a.box.y)}, w=${f2(a.box.w)}, h=${f2(a.box.h)}`}`);
    }
    if (isBox(a.target_box)) {
        const d = computeMoveDelta(a.box, a.target_box, W, H);
        if (d) lines.push(`   - 目标移位：水平 ${signed(d.dx_px)}px，垂直 ${signed(d.dy_px)}px，缩放 ${d.scale_x.toFixed(2)}×`);
    }
    if (isArrow(a.arrow)) {
        lines.push(`   - 箭头指向：(${f2(a.arrow.x1)}, ${f2(a.arrow.y1)}) → (${f2(a.arrow.x2)}, ${f2(a.arrow.y2)})`);
    }
    if (Array.isArray(a.strokes) && a.strokes.length) {
        lines.push(`   - 画笔标注：共 ${a.strokes.length} 笔（见对应截图）`);
    }
    if (oneLine(a.resolution_note)) {
        lines.push(`   - 处理说明：${oneLine(a.resolution_note)}`);
    }
    return lines.join('\n');
}

function markupBadges(a, meta) {
    const out = [];
    if (isBox(a.box)) {
        const p = meta.width > 0 && meta.height > 0 ? boxPixels(a.box, meta.width, meta.height) : null;
        out.push(`<span class="va-badge">红框${p ? ` ${p.w}×${p.h}px` : ''}</span>`);
    }
    if (isBox(a.target_box)) {
        const d = computeMoveDelta(a.box, a.target_box, meta.width, meta.height);
        out.push(`<span class="va-badge">${d ? `移位 ${signed(d.dx_px)}, ${signed(d.dy_px)}px` : '目标框'}</span>`);
    }
    if (isArrow(a.arrow)) out.push('<span class="va-badge">箭头标注</span>');
    if (Array.isArray(a.strokes) && a.strokes.length) out.push(`<span class="va-badge">画笔 ×${a.strokes.length}</span>`);
    return out.join('');
}

function renderCard(a, i, meta, frame) {
    const status = normStatus(a.status);
    const n = i + 1;
    let tc = fmtReviewTimecode(a.time);
    if (a.end_time != null && num(a.end_time) > num(a.time)) tc += ` → ${fmtReviewTimecode(a.end_time)}`;
    let fr = `第 ${Math.trunc(num(a.frame))} 帧`;
    if (a.end_frame != null && num(a.end_frame) > num(a.frame)) fr += `–${Math.trunc(num(a.end_frame))} 帧`;

    const imgSrc = safeImageDataUri(frame?.image_data_uri || a.frame_data_uri);
    const mainImg = imgSrc
        ? `<figure class="va-fig"><img class="va-zoom" loading="lazy" src="${imgSrc}" alt="${escapeHtml(`#${n} ${tc} (${fr})`)}" title="点击放大查看原图"></figure>`
        : `<div class="va-noframe"><span>${escapeHtml(fr)}</span><small>未嵌入该帧截图</small></div>`;

    const tag = oneLine(a.tag) ? `<span class="va-tag">${escapeHtml(oneLine(a.tag))}</span>` : '';
    const text = String(a.text ?? '').trim();
    const note = String(a.resolution_note ?? '').trim();

    return `
<article class="va-card" data-status="${status}" id="note-${n}">
  <div class="va-media">${mainImg}</div>
  <div class="va-body">
    <header class="va-card-head">
      <div class="va-card-meta">
        <span class="va-num">#${n}</span>
        <span class="va-tc">${escapeHtml(tc)}</span>
        <span class="va-sep" aria-hidden="true">·</span>
        <span class="va-frame">${escapeHtml(fr)}</span>
        ${tag}
      </div>
      <span class="va-status s-${status}"><i class="va-sdot" aria-hidden="true"></i>${STATUS_LABELS[status]}</span>
    </header>
    <div class="va-badges">${markupBadges(a, meta)}</div>
    <p class="va-text">${text ? escapeHtml(text) : '<em class="va-muted">（未填写文字意见）</em>'}</p>
    ${note ? `<div class="va-resolution"><span class="va-res-label">处理说明</span><p>${escapeHtml(note)}</p></div>` : ''}
    <footer class="va-card-foot">
      <button type="button" class="va-btn va-btn-ghost" data-copy-index="${i}">复制该条意见</button>
      <span class="va-zoom-tip">点击左侧画面可放大</span>
    </footer>
  </div>
</article>`;
}

const REPORT_CSS = `
:root{
  --bg:#f8fafc;--card:#ffffff;--surface:#f1f5f9;--media-bg:#0f172a;--line:#e2e8f0;--line-strong:#cbd5e1;
  --ink:#0f172a;--muted:#475569;--subtle:#64748b;
  --btn-bg:#1d4ed8;--btn-ink:#ffffff;--btn-hover:#1e40af;--btn-badge:rgba(255,255,255,.22);
  --open:#dc2626;--review:#d97706;--done:#16a34a;--done-bg:#f0fdf4;--done-line:#86efac;
  --zinc:#94a3b8;--roi-outline:rgba(239,68,68,.55);
  --font-sans:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",system-ui,-apple-system,sans-serif;
  --font-mono:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;
  color-scheme:light;
}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 var(--font-sans);-webkit-font-smoothing:antialiased}
.va-wrap{max-width:1160px;margin:0 auto;padding:28px 22px 56px}
.va-header{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px 24px;margin-bottom:16px}
.va-topbar{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.va-title-group{min-width:0;flex:1}
.va-eyebrow{font-size:12px;font-weight:600;color:var(--btn-bg);margin-bottom:4px;letter-spacing:.02em}
.va-header h1{margin:0;font-size:21px;font-weight:700;line-height:1.3;color:var(--ink);word-break:break-all}
.va-meta{margin:10px 0 0;font:12.5px/1.6 var(--font-mono);color:var(--muted);display:flex;flex-wrap:wrap;align-items:center;gap:0}
.va-meta-sep{color:var(--line-strong);margin:0 8px;user-select:none}
.va-head-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.va-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 20px;padding:12px 16px;background:var(--card);border:1px solid var(--line);border-radius:10px;margin-bottom:18px;position:sticky;top:10px;z-index:20;box-shadow:0 2px 10px rgba(15,23,42,.04)}
.va-summary{display:flex;flex-wrap:wrap;align-items:center;gap:16px;font-size:13px;color:var(--muted)}
.va-summary-item{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.va-summary-item b{font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums}
.va-dot{width:7px;height:7px;border-radius:50%;flex:none}
.va-dot-total{background:var(--zinc)}.va-dot-open{background:var(--open)}.va-dot-review{background:var(--review)}.va-dot-done{background:var(--done)}
.va-filters{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.va-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--muted);border-radius:7px;padding:5px 11px;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;transition:all .14s}
.va-btn:hover{color:var(--ink);background:var(--surface)}
.va-btn[aria-pressed="true"]{color:var(--btn-bg);background:#eff6ff;border-color:#bfdbfe;font-weight:600}
.va-btn small{color:var(--subtle);margin-left:4px;font-weight:500}
.va-btn-primary{background:var(--btn-bg);border-color:var(--btn-bg);color:var(--btn-ink);padding:8px 14px;font-size:13px;font-weight:600;border-radius:8px;display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.va-btn-primary:hover{background:var(--btn-hover);border-color:var(--btn-hover);color:#fff}
.va-btn-primary:disabled{opacity:.45;cursor:not-allowed}
.va-btn-primary small{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:18px;padding:0 6px;margin:0;border-radius:4px;background:var(--btn-badge);color:#fff;font-size:11.5px;font-weight:600}
.va-btn-primary small:empty{display:none}
.va-btn-ghost{padding:5px 11px;font-size:12.5px;border-color:var(--line);background:var(--card);color:var(--muted)}
.va-btn-ghost:hover{color:var(--ink);border-color:var(--line-strong);background:var(--surface)}
.va-list{display:flex;flex-direction:column;gap:16px}
.va-card{display:grid;grid-template-columns:minmax(0,55%) minmax(0,1fr);background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(15,23,42,.03)}
.va-card[hidden]{display:none}
.va-media{background:var(--media-bg);padding:14px;display:flex;align-items:center;justify-content:center;border-right:1px solid var(--line)}
.va-media .va-fig{margin:0;width:100%}
.va-media img{display:block;width:100%;height:auto;max-height:420px;object-fit:contain;border-radius:5px;outline:1px solid var(--roi-outline);outline-offset:-1px}
.va-noframe{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:180px;color:#94a3b8;padding:24px}
.va-noframe span{font:600 18px var(--font-mono);color:#cbd5e1}
.va-body{padding:18px 22px;display:flex;flex-direction:column;gap:12px;min-width:0}
.va-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-bottom:10px;border-bottom:1px solid var(--line)}
.va-card-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.va-num{font-weight:700;font-size:15px;color:var(--btn-bg);font-variant-numeric:tabular-nums}
.va-tc,.va-frame{font:12.5px/1 var(--font-mono);color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}
.va-sep{color:var(--line-strong);font-size:12px}
.va-tag{font:11.5px/1 var(--font-sans);color:var(--muted);background:var(--surface);border:1px solid var(--line);border-radius:4px;padding:3px 7px}
.va-status{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;padding:2px 9px;border-radius:99px;white-space:nowrap}
.va-sdot{width:6px;height:6px;border-radius:50%;flex:none}
.s-open{color:var(--open);background:#fef2f2;border:1px solid #fecaca}.s-open .va-sdot{background:var(--open)}
.s-needs_review{color:var(--review);background:#fffbeb;border:1px solid #fde68a}.s-needs_review .va-sdot{background:var(--review)}
.s-resolved{color:var(--done);background:#f0fdf4;border:1px solid #bbf7d0}.s-resolved .va-sdot{background:var(--done)}
.va-badges{display:flex;flex-wrap:wrap;gap:6px}.va-badges:empty{display:none}
.va-badge{display:inline-flex;align-items:center;gap:5px;font:11.5px/1.2 var(--font-mono);color:var(--muted);background:var(--surface);border:1px solid var(--line);border-radius:5px;padding:3px 8px}
.va-text{margin:0;white-space:pre-wrap;word-break:break-word;font-size:15.5px;line-height:1.7;color:var(--ink);font-weight:500}
.va-resolution{margin:0;padding:9px 12px;border-left:3px solid var(--done-line);background:var(--done-bg);border-radius:0 6px 6px 0}
.va-res-label{display:block;font-size:11.5px;font-weight:600;color:var(--done);margin-bottom:2px}
.va-resolution p{margin:0;white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.5;color:var(--ink)}
.va-muted{color:var(--subtle)}.va-zoom{cursor:zoom-in}
.va-card-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:10px;border-top:1px solid var(--line)}
.va-zoom-tip{font-size:11.5px;color:var(--subtle)}
.va-empty{display:none;text-align:center;color:var(--subtle);padding:48px 24px;border:1px dashed var(--line);border-radius:10px;background:var(--card)}
.va-empty.show{display:block}
.va-lightbox{position:fixed;inset:0;z-index:50;background:rgba(9,9,11,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;cursor:zoom-out}
.va-lightbox[hidden]{display:none}
.va-lightbox img{max-width:96vw;max-height:86vh;border-radius:6px}
.va-lightbox p{color:#e2e8f0;font:13px/1.4 var(--font-mono);margin:12px 0 0}
.va-lb-close{position:absolute;top:14px;right:18px;font-size:22px;line-height:1;background:none;border:0;color:#f8fafc;cursor:pointer;padding:6px}
.va-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(16px);opacity:0;background:#0f172a;color:#fff;border-radius:8px;padding:9px 16px;font-size:13px;font-weight:500;transition:opacity .18s,transform .18s;pointer-events:none;z-index:60}
.va-toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
.va-foot{margin-top:28px;padding-top:14px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;color:var(--subtle);font-size:12px}
@media (max-width:780px){.va-wrap{padding:16px 12px 36px}.va-card{grid-template-columns:1fr}.va-media{border-right:0;border-bottom:1px solid var(--line);padding:10px}.va-body{padding:14px}.va-toolbar{position:static}}
@media print{.va-head-actions,.va-filters,.va-card-foot,.va-lightbox,.va-toast{display:none!important}.va-toolbar{position:static;box-shadow:none}.va-card[hidden]{display:grid!important}body{background:#fff;color:#0f172a}.va-card,.va-header{break-inside:avoid;box-shadow:none}}
`;

const REPORT_JS = `
(function(){'use strict';
var data={};try{data=JSON.parse(document.getElementById('va-report-data').textContent||'{}');}catch(e){}
var items=data.items||[];var filter='all';
var cards=[].slice.call(document.querySelectorAll('.va-card'));
var btns=[].slice.call(document.querySelectorAll('[data-filter]'));
var copyBtn=document.getElementById('va-copy-all');
var printBtn=document.getElementById('va-print-btn');
var empty=document.getElementById('va-empty');
var toast=document.getElementById('va-toast');var tTimer=0;
function showToast(msg){if(!toast)return;toast.textContent=msg;toast.classList.add('show');clearTimeout(tTimer);tTimer=setTimeout(function(){toast.classList.remove('show');},2000);}
function selected(){var s=items.filter(function(it){return filter==='all'?it.status!=='resolved':it.status===filter;});if(!s.length&&filter==='all')s=items.slice();return s;}
function buildPrompt(list){var body=list.map(function(it,i){return it.block.replace(/^\\{n\\}/,String(i+1));}).join('\\n');var h=String(data.header||'');var k=h.lastIndexOf('{count}');if(k>=0)h=h.slice(0,k)+list.length+h.slice(k+7);return [h,body,String(data.footer||'')].join('\\n\\n');}
function applyFilter(f){filter=f;var shown=0;btns.forEach(function(b){b.setAttribute('aria-pressed',b.getAttribute('data-filter')===f?'true':'false');});
cards.forEach(function(c){var on=f==='all'||c.getAttribute('data-status')===f;c.hidden=!on;if(on)shown++;});
if(empty)empty.classList.toggle('show',shown===0);
if(copyBtn){var n=selected().length;copyBtn.disabled=n===0;copyBtn.querySelector('small').textContent=n?String(n):'';}}
function fallbackCopy(text){var ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.top='-1000px';ta.style.opacity='0';document.body.appendChild(ta);ta.select();var ok=false;try{ok=document.execCommand('copy');}catch(e){}ta.remove();return ok;}
function copyText(text,label){var done=function(){showToast(label);};var fail=function(){if(fallbackCopy(text))done();else{showToast('请从弹窗中手动复制');window.prompt('复制以下修改意见：',text);}};
if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(text).then(done,fail);}else{fail();}}
btns.forEach(function(b){b.addEventListener('click',function(){applyFilter(b.getAttribute('data-filter'));});});
if(copyBtn)copyBtn.addEventListener('click',function(){var l=selected();if(!l.length)return;copyText(buildPrompt(l),'已复制 '+l.length+' 条修改意见，可直接粘贴发送');});
if(printBtn)printBtn.addEventListener('click',function(){window.print();});
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-copy-index]');if(!b)return;var idx=Number(b.getAttribute('data-copy-index'));var it=items[idx];if(it)copyText(buildPrompt([it]),'已复制第 #'+(idx+1)+' 条修改意见');});
var lb=document.getElementById('va-lightbox');var lbImg=lb&&lb.querySelector('img');var lbCap=lb&&lb.querySelector('p');
function closeLb(){if(!lb)return;lb.hidden=true;if(lbImg)lbImg.removeAttribute('src');}
document.addEventListener('click',function(e){var t=e.target;if(t&&t.classList&&t.classList.contains('va-zoom')&&lb){lbImg.src=t.src;lbImg.alt=t.alt;lbCap.textContent=t.alt;lb.hidden=false;return;}if(lb&&!lb.hidden&&(t===lb||t===lbImg||(t.classList&&t.classList.contains('va-lb-close'))))closeLb();});
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeLb();});
applyFilter('all');})();
`;

export function renderHtmlReport(meta, annotations, { extractedFrames = [], videoName = '', generatedAt = '' } = {}) {
    const m = normMeta(meta || {});
    if (videoName) m.name = String(videoName);
    const anns = Array.isArray(annotations) ? annotations.filter((a) => a && typeof a === 'object') : [];
    const frameById = new Map();
    for (const f of Array.isArray(extractedFrames) ? extractedFrames : []) {
        if (f && f.annotation_id != null) frameById.set(String(f.annotation_id), f);
    }

    const counts = { open: 0, needs_review: 0, resolved: 0 };
    for (const a of anns) counts[normStatus(a.status)]++;

    const cards = anns.map((a, i) => renderCard(a, i, m, frameById.get(String(a.id))));
    const payload = {
        header: `【视频修改意见】${m.name}\n规格：${m.width}×${m.height} · ${fmtFps(m.fps)} fps · 时长 ${fmtReviewTimecode(m.duration)} · 共 {count} 条修改意见：`,
        footer: '（具体红框定位可对照配套的 HTML 审片报告或 Word 意见单查看。）',
        items: anns.map((a) => ({ status: normStatus(a.status), block: promptBlock(a, m) }))
    };

    const res = m.width && m.height ? `${m.width}×${m.height}` : '未知分辨率';
    const metaLine = [
        escapeHtml(res),
        `${escapeHtml(fmtFps(m.fps))} fps`,
        `时长 ${escapeHtml(fmtReviewTimecode(m.duration))}`,
        ...(m.total_frames ? [`共 ${m.total_frames} 帧`] : [])
    ].join('<span class="va-meta-sep" aria-hidden="true">·</span>');

    const filterBtn = (key, label, count) =>
        `<button type="button" class="va-btn" data-filter="${key}" aria-pressed="${key === 'all'}">${label}<small>${count}</small></button>`;

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="Video Cuter Review Mode">
<title>审片修改意见 — ${escapeHtml(m.name)}</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<div class="va-wrap">
  <header class="va-header">
    <div class="va-topbar">
      <div class="va-title-group">
        <div class="va-eyebrow">视频审片修改意见报告</div>
        <h1>${escapeHtml(m.name)}</h1>
      </div>
      <div class="va-head-actions">
        <button type="button" class="va-btn va-btn-ghost" id="va-print-btn" title="打印或另存为 PDF">打印 / 存 PDF</button>
        <button type="button" class="va-btn va-btn-primary" id="va-copy-all" title="复制文字版修改清单，可直接发微信">一键复制修改意见<small></small></button>
      </div>
    </div>
    <p class="va-meta">${metaLine}</p>
  </header>
  <nav class="va-toolbar" aria-label="状态统计与筛选">
    <div class="va-summary">
      <span class="va-summary-item"><i class="va-dot va-dot-total" aria-hidden="true"></i>共 <b>${anns.length}</b> 条</span>
      <span class="va-summary-item"><i class="va-dot va-dot-open" aria-hidden="true"></i>待修改 <b>${counts.open}</b></span>
      <span class="va-summary-item"><i class="va-dot va-dot-review" aria-hidden="true"></i>待复核 <b>${counts.needs_review}</b></span>
      <span class="va-summary-item"><i class="va-dot va-dot-done" aria-hidden="true"></i>已解决 <b>${counts.resolved}</b></span>
    </div>
    <div class="va-filters" role="group" aria-label="按状态筛选">
      ${filterBtn('all', '全部', anns.length)}
      ${filterBtn('open', '待修改', counts.open)}
      ${filterBtn('needs_review', '待复核', counts.needs_review)}
      ${filterBtn('resolved', '已解决', counts.resolved)}
    </div>
  </nav>
  <main class="va-list">${cards.join('')}
    <div class="va-empty${anns.length ? '' : ' show'}" id="va-empty">${anns.length ? '当前筛选下没有匹配的修改意见。' : '暂无批注。'}</div>
  </main>
  <footer class="va-foot">
    <span>导出时间：${escapeHtml(fmtLocalDateTime(generatedAt))} · 单文件离线审片报告（双击即可查看，无需联网）</span>
    <span>Video Cuter · 审片工作台</span>
  </footer>
</div>
<div class="va-lightbox" id="va-lightbox" hidden role="dialog" aria-modal="true" aria-label="图片放大预览"><button type="button" class="va-lb-close" aria-label="关闭">✕</button><img alt=""><p></p></div>
<div class="va-toast" id="va-toast" role="status" aria-live="polite"></div>
<script type="application/json" id="va-report-data">${jsonForScript(payload)}</script>
<script>${REPORT_JS}</script>
</body>
</html>
`;
}
