/**
 * 纯浏览器零依赖 Word (.docx) 审片修改意见文档生成器（无 Node/zlib/Buffer 依赖）。
 * 适配自同工作区已验证的 video-annotator docx_exporter.mjs：
 * 使用标准 IEEE CRC32 + ZIP (STORE) 打包 OpenXML，兼容 Microsoft Word 与 WPS，全量嵌入高清带红框关键帧截图。
 */
import { fmtReviewTimecode, fmtLocalDateTime } from './markdown-report.js';

const STATUS_CN = Object.freeze({
    open: '待修改',
    needs_review: '待复核',
    resolved: '已解决'
});

const STATUS_COLOR = Object.freeze({
    open: 'DC2626',
    needs_review: 'D97706',
    resolved: '16A34A'
});

const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
    const year = Math.max(1980, d.getFullYear());
    const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const date = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { time, date };
}

function concatUint8Arrays(chunks) {
    const total = chunks.reduce((sum, arr) => sum + arr.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const arr of chunks) {
        out.set(arr, offset);
        offset += arr.length;
    }
    return out;
}

function decodeBase64ToBytes(base64) {
    const clean = String(base64 || '').replace(/\s+/g, '');
    if (typeof atob === 'function') {
        const binary = atob(clean);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }
    return Uint8Array.from(Buffer.from(clean, 'base64'));
}

export function buildZipBytes(entries) {
    const { time, date } = dosDateTime();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBytes = textEncoder.encode(String(entry.name || '').replace(/\\/g, '/'));
        const rawBytes = entry.data instanceof Uint8Array
            ? entry.data
            : textEncoder.encode(String(entry.data ?? ''));
        const crc = crc32(rawBytes);

        // Method 0 (STORE): 100% standard ZIP/OOXML, zero external zlib dependency, instant in browsers
        const lfh = new Uint8Array(30);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, 0, true);
        lv.setUint16(10, time, true);
        lv.setUint16(12, date, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, rawBytes.length, true);
        lv.setUint32(22, rawBytes.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);

        localParts.push(lfh, nameBytes, rawBytes);

        const cdh = new Uint8Array(46);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, rawBytes.length, true);
        cv.setUint32(24, rawBytes.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);

        centralParts.push(cdh, nameBytes);
        offset += lfh.length + nameBytes.length + rawBytes.length;
    }

    const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return concatUint8Arrays([...localParts, ...centralParts, eocd]);
}

function cleanXmlText(v) {
    return String(v ?? '')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function readImageDimensions(bytes, kind) {
    try {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (kind === 'png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
            return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
        }
        if (kind === 'jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
            let i = 2;
            while (i + 9 < bytes.length) {
                if (bytes[i] !== 0xff) {
                    i++;
                    continue;
                }
                while (i < bytes.length && bytes[i] === 0xff) i++;
                if (i >= bytes.length) break;
                const marker = bytes[i++];
                if (marker === 0xd9 || marker === 0xda) break;
                if (i + 1 >= bytes.length) break;
                const segLen = view.getUint16(i, false);
                if (
                    (marker >= 0xc0 && marker <= 0xc3) ||
                    (marker >= 0xc5 && marker <= 0xc7) ||
                    (marker >= 0xc9 && marker <= 0xcb) ||
                    (marker >= 0xcd && marker <= 0xcf)
                ) {
                    if (i + 7 < bytes.length) {
                        const h = view.getUint16(i + 3, false);
                        const w = view.getUint16(i + 5, false);
                        if (w > 0 && h > 0) return { width: w, height: h };
                    }
                }
                if (segLen < 2) break;
                i += segLen;
            }
        }
    } catch (error) {}
    return { width: 1280, height: 720 };
}

function parseDataUriImage(uri) {
    const m = /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(uri || '').trim());
    if (!m) return null;
    const kind = m[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
    const ext = kind === 'png' ? 'png' : 'jpg';
    const bytes = decodeBase64ToBytes(m[2]);
    const dims = readImageDimensions(bytes, kind);
    return { bytes, ext, kind, width: dims.width, height: dims.height };
}

function fitEmu(imgW, imgH, maxW = 5400000, maxH = 3420000) {
    const w = Math.max(1, Number(imgW) || 1280);
    const h = Math.max(1, Number(imgH) || 720);
    const scale = Math.min(maxW / w, maxH / h);
    return {
        cx: Math.max(100000, Math.round(w * scale)),
        cy: Math.max(100000, Math.round(h * scale))
    };
}

function runXml(text, { bold = false, sizeHalfPt = 21, color = '0F172A', font = '微软雅黑' } = {}) {
    const lines = String(text ?? '').split(/\r?\n/);
    const rPr = [
        '<w:rPr>',
        `<w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/>`,
        bold ? '<w:b/>' : '',
        `<w:color w:val="${color}"/>`,
        `<w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/>`,
        '</w:rPr>'
    ].join('');
    return lines
        .map((line, idx) => `${idx > 0 ? '<w:r><w:br/></w:r>' : ''}<w:r>${rPr}<w:t xml:space="preserve">${cleanXmlText(line)}</w:t></w:r>`)
        .join('');
}

function paraXml(innerXml, { align = 'left', spaceBefore = 0, spaceAfter = 80, line = 280 } = {}) {
    const jc = align !== 'left' ? `<w:jc w:val="${align}"/>` : '';
    return `<w:p><w:pPr>${jc}<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}" w:line="${line}" w:lineRule="auto"/></w:pPr>${innerXml}</w:p>`;
}

function drawingXml(relId, docPrId, name, cx, cy) {
    const safeName = cleanXmlText(name);
    return [
        '<w:r><w:drawing>',
        '<wp:inline distT="0" distB="0" distL="0" distR="0">',
        `<wp:extent cx="${cx}" cy="${cy}"/>`,
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>',
        `<wp:docPr id="${docPrId}" name="${safeName}"/>`,
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>',
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">',
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">',
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
        '<pic:nvPicPr>',
        `<pic:cNvPr id="${docPrId}" name="${safeName}"/>`,
        '<pic:cNvPicPr/>',
        '</pic:nvPicPr>',
        '<pic:blipFill>',
        `<a:blip r:embed="${relId}"/>`,
        '<a:stretch><a:fillRect/></a:stretch>',
        '</pic:blipFill>',
        '<pic:spPr>',
        `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`,
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
        '</pic:spPr>',
        '</pic:pic>',
        '</a:graphicData>',
        '</a:graphic>',
        '</wp:inline>',
        '</w:drawing></w:r>'
    ].join('');
}

function summarizeMarkup(a, meta) {
    const parts = [];
    const W = Number(meta?.width) || 0;
    const H = Number(meta?.height) || 0;
    if (a.box && typeof a.box === 'object') {
        if (W > 0 && H > 0) {
            const bw = Math.max(1, Math.round(Number(a.box.w) * W));
            const bh = Math.max(1, Math.round(Number(a.box.h) * H));
            parts.push(`红框标注 ${bw}×${bh}px`);
        } else {
            parts.push('红框标注');
        }
    }
    if (a.target_box && typeof a.target_box === 'object') parts.push('移位目标框');
    if (a.arrow && typeof a.arrow === 'object') parts.push('箭头指向');
    if (Array.isArray(a.strokes) && a.strokes.length) parts.push(`画笔 ${a.strokes.length} 笔`);
    if (a.tag) parts.push(`标签：${String(a.tag).trim()}`);
    return parts.join(' · ');
}

function cellMarginsXml(tb = 110, lr = 160) {
    return `<w:tcMar><w:top w:w="${tb}" w:type="dxa"/><w:left w:w="${lr}" w:type="dxa"/><w:bottom w:w="${tb}" w:type="dxa"/><w:right w:w="${lr}" w:type="dxa"/></w:tcMar>`;
}

export function buildDocxBytes(meta, annotations, extractedFrames = []) {
    const m = meta || {};
    const anns = Array.isArray(annotations) ? annotations : [];
    const frameById = new Map();
    for (const f of Array.isArray(extractedFrames) ? extractedFrames : []) {
        if (f && f.annotation_id != null) frameById.set(String(f.annotation_id), f);
    }

    const counts = { open: 0, needs_review: 0, resolved: 0 };
    for (const a of anns) {
        const st = STATUS_CN[a?.status] ? a.status : 'open';
        counts[st]++;
    }

    const mediaEntries = [];
    const imgRels = [];
    let hasJpg = false;
    let hasPng = false;
    let nextDocPrId = 1;

    const CONTENT_W = 9746;
    const HALF_L = 6900;
    const HALF_R = CONTENT_W - HALF_L;

    const bodyParts = [];

    bodyParts.push(
        paraXml(runXml('视频审片修改意见单', { bold: true, sizeHalfPt: 36, color: '0F172A' }), {
            align: 'center',
            spaceBefore: 40,
            spaceAfter: 120,
            line: 320
        })
    );

    const videoName = String(m.name || '未命名视频');
    const fpsVal = Number(m.fps) > 0 ? Number(m.fps) : 30;
    const fpsStr = Number.isInteger(fpsVal) ? String(fpsVal) : fpsVal.toFixed(2);
    const specStr = `${m.width || 0}×${m.height || 0} · ${fpsStr} fps · 时长 ${fmtReviewTimecode(m.duration)}`;
    const summaryStr = `共 ${anns.length} 条（待修改 ${counts.open} / 待复核 ${counts.needs_review} / 已解决 ${counts.resolved}）`;
    const exportTimeStr = fmtLocalDateTime(new Date());

    const metaRows = [
        ['视频文件', videoName],
        ['画面规格', specStr],
        ['意见统计', summaryStr],
        ['导出时间', exportTimeStr]
    ];

    bodyParts.push([
        '<w:tbl>',
        '<w:tblPr>',
        `<w:tblW w:w="${CONTENT_W}" w:type="dxa"/>`,
        '<w:tblBorders>',
        '<w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
        '<w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
        '<w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>',
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>',
        '</w:tblBorders>',
        '</w:tblPr>',
        `<w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="${CONTENT_W - 1800}"/></w:tblGrid>`,
        ...metaRows.map(([k, v]) =>
            `<w:tr><w:trPr><w:cantSplit/></w:trPr>` +
            `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>${cellMarginsXml(80, 140)}</w:tcPr>` +
            paraXml(runXml(k, { bold: true, sizeHalfPt: 19, color: '334155' }), { spaceAfter: 0, line: 260 }) +
            `</w:tc>` +
            `<w:tc><w:tcPr><w:tcW w:w="${CONTENT_W - 1800}" w:type="dxa"/>${cellMarginsXml(80, 140)}</w:tcPr>` +
            paraXml(runXml(v, { sizeHalfPt: 19, color: '0F172A' }), { spaceAfter: 0, line: 260 }) +
            `</w:tc></w:tr>`
        ),
        '</w:tbl>'
    ].join(''));

    bodyParts.push(paraXml('', { spaceBefore: 0, spaceAfter: 140 }));

    for (let i = 0; i < anns.length; i++) {
        const a = anns[i];
        const n = i + 1;
        const statusKey = STATUS_CN[a.status] ? a.status : 'open';
        const statusLabel = STATUS_CN[statusKey];
        const statusColor = STATUS_COLOR[statusKey];

        let tc = fmtReviewTimecode(a.time);
        if (a.end_time != null && Number(a.end_time) > Number(a.time)) {
            tc += ` → ${fmtReviewTimecode(a.end_time)}`;
        }
        let fr = `第 ${Math.trunc(Number(a.frame) || 0)} 帧`;
        if (a.end_frame != null && Number(a.end_frame) > Number(a.frame)) {
            fr += `–${Math.trunc(Number(a.end_frame))} 帧`;
        }

        const frame = frameById.get(String(a.id));
        const rawUri = frame?.image_data_uri || a.frame_data_uri;
        const parsedImg = rawUri ? parseDataUriImage(rawUri) : null;
        let imgParaXml = '';

        if (parsedImg) {
            const idxStr = String(mediaEntries.length + 1).padStart(3, '0');
            const mediaFile = `img_${idxStr}.${parsedImg.ext}`;
            const relId = `rIdImg${idxStr}`;
            if (parsedImg.ext === 'png') hasPng = true;
            else hasJpg = true;
            mediaEntries.push({ name: `word/media/${mediaFile}`, data: parsedImg.bytes });
            imgRels.push(
                `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaFile}"/>`
            );
            const { cx, cy } = fitEmu(parsedImg.width, parsedImg.height, 5600000, 3550000);
            const docPrId = nextDocPrId++;
            imgParaXml = paraXml(drawingXml(relId, docPrId, `keyframe_${n}.${parsedImg.ext}`, cx, cy), {
                align: 'center',
                spaceBefore: 40,
                spaceAfter: 100,
                line: 240
            });
        }

        const markupLine = summarizeMarkup(a, m);
        const commentText = String(a.text ?? '').trim() || '（未填写文字意见）';
        const resNote = String(a.resolution_note ?? '').trim();

        const detailParas = [];
        if (imgParaXml) detailParas.push(imgParaXml);
        detailParas.push(
            paraXml(
                runXml('修改意见：', { bold: true, sizeHalfPt: 22, color: '1E3A8A' }) +
                runXml(commentText, { bold: false, sizeHalfPt: 22, color: '0F172A' }),
                { spaceBefore: 40, spaceAfter: markupLine || resNote ? 70 : 20, line: 300 }
            )
        );
        if (markupLine) {
            detailParas.push(
                paraXml(runXml(`标注信息：${markupLine}`, { sizeHalfPt: 18, color: '64748B' }), {
                    spaceBefore: 0,
                    spaceAfter: resNote ? 60 : 20,
                    line: 250
                })
            );
        }
        if (resNote) {
            detailParas.push(
                paraXml(
                    runXml('处理说明：', { bold: true, sizeHalfPt: 19, color: '16A34A' }) +
                    runXml(resNote, { sizeHalfPt: 19, color: '166534' }),
                    { spaceBefore: 0, spaceAfter: 20, line: 260 }
                )
            );
        }

        bodyParts.push([
            '<w:tbl>',
            '<w:tblPr>',
            `<w:tblW w:w="${CONTENT_W}" w:type="dxa"/>`,
            '<w:tblBorders>',
            '<w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
            '<w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
            '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
            '<w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>',
            '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>',
            '<w:insideV w:val="none"/>',
            '</w:tblBorders>',
            '</w:tblPr>',
            `<w:tblGrid><w:gridCol w:w="${HALF_L}"/><w:gridCol w:w="${HALF_R}"/></w:tblGrid>`,
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>',
            `<w:tc><w:tcPr><w:tcW w:w="${HALF_L}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="EFF6FF"/>${cellMarginsXml(90, 160)}</w:tcPr>`,
            `<w:p><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/></w:pPr>` +
                runXml(`#${n}   `, { bold: true, sizeHalfPt: 22, color: '1D4ED8' }) +
                runXml(`${tc}  ·  ${fr}`, { bold: true, sizeHalfPt: 20, color: '1E293B' }) +
                '</w:p>',
            '</w:tc>',
            `<w:tc><w:tcPr><w:tcW w:w="${HALF_R}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="EFF6FF"/>${cellMarginsXml(90, 160)}</w:tcPr>`,
            `<w:p><w:pPr><w:keepNext/><w:jc w:val="right"/><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/></w:pPr>` +
                runXml(`● ${statusLabel}`, { bold: true, sizeHalfPt: 19, color: statusColor }) +
                '</w:p>',
            '</w:tc>',
            '</w:tr>',
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>',
            `<w:tc><w:tcPr><w:tcW w:w="${CONTENT_W}" w:type="dxa"/><w:gridSpan w:val="2"/>${cellMarginsXml(120, 160)}</w:tcPr>`,
            ...detailParas,
            '</w:tc>',
            '</w:tr>',
            '</w:tbl>'
        ].join(''));

        bodyParts.push(paraXml('', { spaceBefore: 0, spaceAfter: 120, line: 200 }));
    }

    const documentXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<w:document',
        ' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
        ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
        ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">',
        '<w:body>',
        ...bodyParts,
        '<w:sectPr>',
        '<w:pgSz w:w="11906" w:h="16838"/>',
        '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="708" w:footer="708" w:gutter="0"/>',
        '</w:sectPr>',
        '</w:body>',
        '</w:document>'
    ].join('');

    const stylesXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
        '<w:docDefaults><w:rPrDefault><w:rPr>',
        '<w:rFonts w:ascii="微软雅黑" w:eastAsia="微软雅黑" w:hAnsi="微软雅黑" w:cs="微软雅黑"/>',
        '<w:sz w:val="21"/><w:szCs w:val="21"/>',
        '</w:rPr></w:rPrDefault></w:docDefaults>',
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>',
        '</w:styles>'
    ].join('');

    const contentTypesXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        hasJpg ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : '',
        hasPng ? '<Default Extension="png" ContentType="image/png"/>' : '',
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
        '</Types>'
    ].join('');

    const rootRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
        '</Relationships>'
    ].join('');

    const docRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        ...imgRels,
        '</Relationships>'
    ].join('');

    return buildZipBytes([
        { name: '[Content_Types].xml', data: contentTypesXml },
        { name: '_rels/.rels', data: rootRelsXml },
        { name: 'word/_rels/document.xml.rels', data: docRelsXml },
        { name: 'word/styles.xml', data: stylesXml },
        { name: 'word/document.xml', data: documentXml },
        ...mediaEntries
    ]);
}
