import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { loadModule } from './helpers/module-loader.mjs';
import { renderMarkdownReport, buildWechatChecklistText } from '../src/modes/review/exporters/markdown-report.js';
import { renderHtmlReport } from '../src/modes/review/exporters/html-report.js';
import { buildDocxBytes } from '../src/modes/review/exporters/docx-report.js';

// 1x1 valid red PNG as base64 Data URI
const TINY_PNG_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const SAMPLE_META = {
    name: '课程样片_v2.mp4',
    width: 1920,
    height: 1080,
    fps: 30,
    duration: 12.5,
    total_frames: 375
};

const SAMPLE_ANNOTATIONS = [
    {
        id: 'ann-1',
        time: 2.5,
        frame: 75,
        end_time: 4.0,
        end_frame: 120,
        status: 'open',
        tag: '字幕',
        text: '左下角标题太靠边，向右上方微调并加粗。',
        resolution_note: '',
        box: { x: 0.1, y: 0.7, w: 0.25, h: 0.15 },
        target_box: { x: 0.15, y: 0.6, w: 0.25, h: 0.15 },
        arrow: { x1: 0.4, y1: 0.5, x2: 0.22, y2: 0.75 },
        strokes: [{ color: '#f97316', width: 3, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }],
        frame_data_uri: TINY_PNG_DATA_URI
    },
    {
        id: 'ann-2',
        time: 8.0,
        frame: 240,
        status: 'resolved',
        tag: '画面',
        text: '此处转场黑帧已修复 <script>alert(1)</script>',
        resolution_note: '已抽掉多余黑帧',
        box: null,
        target_box: null,
        arrow: null,
        strokes: [],
        frame_data_uri: TINY_PNG_DATA_URI
    }
];

test('review state normalizes annotations and strips heavy base64 images when saving storage', () => {
    const store = new Map();
    const storage = {
        getItem(k) { return store.has(k) ? store.get(k) : null; },
        setItem(k, v) { store.set(k, String(v)); }
    };

    const { ReviewState, createAnnotationRecord, saveReviewStorage, loadReviewStorage } = loadModule(
        path.resolve('src/modes/review/state.js'),
        { localStorage: storage, console },
        ['ReviewState', 'createAnnotationRecord', 'saveReviewStorage', 'loadReviewStorage']
    );

    const rec = createAnnotationRecord({
        time: 3.0,
        end_time: 5.0,
        status: 'unknown-status',
        text: '核对画面',
        box: { x: -0.2, y: 0.1, w: 0.4, h: 0.3 },
        frame_data_uri: TINY_PNG_DATA_URI
    }, 30);

    assert.equal(rec.status, 'open');
    assert.equal(rec.frame, 90);
    assert.equal(rec.end_frame, 150);
    assert.equal(rec.box.x, 0);

    ReviewState.annotationsByVideo['demo.mp4'] = [rec];
    saveReviewStorage(storage);

    const persistedRaw = [...store.values()][0];
    assert.equal(persistedRaw.includes('data:image/png'), false);

    ReviewState.annotationsByVideo = {};
    loadReviewStorage(storage);
    assert.equal(ReviewState.annotationsByVideo['demo.mp4'].length, 1);
    assert.equal(ReviewState.annotationsByVideo['demo.mp4'][0].text, '核对画面');
});

test('markdown report and WeChat checklist include pixel coordinates, move deltas, and status summary', () => {
    const md = renderMarkdownReport(SAMPLE_META, SAMPLE_ANNOTATIONS, { generatedAt: '2026-12-26T23:20:00' });
    assert.match(md, /课程样片_v2\.mp4/);
    assert.match(md, /1920×1080/);
    assert.match(md, /共 \*\*2\*\* 条（待修改 1 \/ 待复核 0 \/ 已解决 1）/);
    assert.match(md, /480×162px @ \(192, 756\)/);
    assert.match(md, /Δx=\+96px, Δy=-108px/);
    assert.match(md, /已抽掉多余黑帧/);

    const wechat = buildWechatChecklistText(SAMPLE_META, SAMPLE_ANNOTATIONS, { onlyUnresolved: true });
    assert.match(wechat, /共 1 条修改意见/);
    assert.match(wechat, /左下角标题太靠边/);
    assert.match(wechat, /水平 \+96px，垂直 -108px/);
    assert.doesNotMatch(wechat, /已抽掉多余黑帧/);
});

test('HTML review report embeds annotated frames safely and escapes XSS payloads', () => {
    const html = renderHtmlReport(SAMPLE_META, SAMPLE_ANNOTATIONS, {
        extractedFrames: [
            { annotation_id: 'ann-1', image_data_uri: TINY_PNG_DATA_URI },
            { annotation_id: 'ann-2', image_data_uri: TINY_PNG_DATA_URI }
        ],
        generatedAt: '2026-12-26T23:20:00'
    });

    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /视频审片修改意见报告/);
    assert.match(html, /data:image\/png;base64,iVBORw0KGgo/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /一键复制修改意见/);
});

test('browser-native DOCX exporter produces a valid OOXML ZIP package with embedded screenshots', () => {
    const bytes = buildDocxBytes(SAMPLE_META, SAMPLE_ANNOTATIONS, [
        { annotation_id: 'ann-1', image_data_uri: TINY_PNG_DATA_URI },
        { annotation_id: 'ann-2', image_data_uri: TINY_PNG_DATA_URI }
    ]);

    assert.ok(bytes instanceof Uint8Array);
    // ZIP local file header magic PK\x03\x04
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    assert.equal(bytes[2], 0x03);
    assert.equal(bytes[3], 0x04);

    // Use Python stdlib zipfile to strictly validate ZIP/CRC integrity and inspect OOXML contents
    const tmpFile = path.join(os.tmpdir(), `video-cuter-review-${Date.now()}.docx`);
    fs.writeFileSync(tmpFile, bytes);
    try {
        const resultJson = execFileSync(
            'python',
            [
                '-c',
                `import zipfile, json, sys
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    doc = zf.read('word/document.xml').decode('utf-8')
    rels = zf.read('word/_rels/document.xml.rels').decode('utf-8')
    ct = zf.read('[Content_Types].xml').decode('utf-8')
    print(json.dumps({
        'bad': bad,
        'names': zf.namelist(),
        'hasTitle': '视频审片修改意见单' in doc,
        'hasComment': '左下角标题太靠边' in doc,
        'hasEmbed': 'r:embed="rIdImg001"' in doc,
        'hasCantSplit': '<w:cantSplit/>' in doc,
        'hasRel': 'Target="media/img_001.png"' in rels,
        'hasPngCt': 'Extension="png"' in ct
    }))`,
                tmpFile
            ],
            { encoding: 'utf8' }
        );
        const inspected = JSON.parse(resultJson);
        assert.equal(inspected.bad, null);
        assert.ok(inspected.names.includes('word/document.xml'));
        assert.ok(inspected.names.includes('word/media/img_001.png'));
        assert.ok(inspected.names.includes('word/media/img_002.png'));
        assert.equal(inspected.hasTitle, true);
        assert.equal(inspected.hasComment, true);
        assert.equal(inspected.hasEmbed, true);
        assert.equal(inspected.hasCantSplit, true);
        assert.equal(inspected.hasRel, true);
        assert.equal(inspected.hasPngCt, true);
    } finally {
        fs.rmSync(tmpFile, { force: true });
    }
});
