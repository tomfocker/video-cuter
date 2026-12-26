import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/module-loader.mjs';
import { createDevServer, resolveSafeStaticPath } from '../scripts/dev-server.mjs';

function createLocalStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem(key) { return store.has(key) ? store.get(key) : null; },
        setItem(key, value) { store.set(key, String(value)); },
        removeItem(key) { store.delete(key); }
    };
}

test('speech plugin prefers configured speechEngine endpoint and defaults provider to opentts', () => {
    const localStorage = createLocalStorage();
    const { SpeechState } = loadModule(
        path.resolve('src/plugins/speech/state.js'),
        {
            localStorage,
            window: {
                __CUT_CONFIG__: {
                    speechEngine: {
                        provider: 'opentts',
                        endpoint: 'http://127.0.0.1:8765/'
                    }
                }
            }
        },
        ['SpeechState']
    );

    assert.equal(SpeechState.provider, 'opentts');
    assert.equal(SpeechState.serverApiUrl, 'http://127.0.0.1:8765');
    assert.equal(SpeechState.openttsBackend, 'qwen3');
});

test('speech plugin migrates legacy /api/asr localStorage setting to current origin', () => {
    const localStorage = createLocalStorage({ serverApiUrl: '/api/asr' });
    const { SpeechState } = loadModule(
        path.resolve('src/plugins/speech/state.js'),
        {
            localStorage,
            window: { location: { origin: 'http://127.0.0.1:18080' } }
        },
        ['SpeechState']
    );

    assert.equal(SpeechState.serverApiUrl, 'http://127.0.0.1:18080');
    assert.equal(localStorage.getItem('serverApiUrl'), 'http://127.0.0.1:18080');
});

test('normalizeTranscriptionResult adapts OpenTTS start_seconds/end_seconds and verbose_json payloads', () => {
    const { normalizeTranscriptionResult } = loadModule(
        path.resolve('src/plugins/speech/engine-adapter.js'),
        { window: {}, fetch() { throw new Error('unused'); }, FormData, AbortController, setTimeout, clearTimeout },
        ['normalizeTranscriptionResult']
    );

    const openTtsResult = normalizeTranscriptionResult({
        text: '大家好欢迎来到课程。',
        segments: [
            { id: 'seg_1', start_seconds: 0.12, end_seconds: 1.45, text: '大家好' },
            { id: 'seg_2', start_seconds: 1.5, end_seconds: 3.2, text: '欢迎来到课程。' }
        ],
        srt: '1\n00:00:00,120 --> 00:00:01,450\n大家好\n'
    });

    assert.equal(openTtsResult.displayChunks.length, 2);
    assert.deepEqual(openTtsResult.displayChunks[0].timestamp, [0.12, 1.45]);
    assert.equal(openTtsResult.displayChunks[1].text, '欢迎来到课程。');
    assert.match(openTtsResult.srt, /00:00:00,120/);
});

test('resolveSrtContent prefers backend srt before local fallback generation', () => {
    const { resolveSrtContent } = loadModule(
        path.resolve('src/plugins/speech/srt.js'),
        { downloadBlob() {}, Blob },
        ['resolveSrtContent']
    );

    const backendSrt = '1\n00:00:00,000 --> 00:00:01,000\n你好\n';
    assert.equal(
        resolveSrtContent({
            srt: backendSrt,
            displayChunks: [{ text: '不该走到这里', timestamp: [0, 1] }]
        }),
        backendSrt
    );
});

test('mergeSelections combines adjacent text selections into one clip region', () => {
    const { mergeSelections } = loadModule(
        path.resolve('src/plugins/speech/transcription.js'),
        {
            SpeechState: {},
            getRenderableChunks() { return []; },
            escapeHTML(v) { return v; },
            document: { getElementById() { return null; }, querySelectorAll() { return []; } },
            window: {},
            setTimeout
        },
        ['mergeSelections']
    );

    const merged = mergeSelections([
        { start: 0.1, end: 0.5, startIdx: 0, endIdx: 1, text: '你好' },
        { start: 0.5, end: 0.9, startIdx: 2, endIdx: 3, text: '世界' },
        { start: 1.2, end: 1.8, startIdx: 5, endIdx: 6, text: '测试' }
    ]);

    assert.equal(merged.length, 2);
    assert.deepEqual(merged[0], { start: 0.1, end: 0.9, startIdx: 0, endIdx: 3, text: '你好世界' });
    assert.deepEqual(merged[1], { start: 1.2, end: 1.8, startIdx: 5, endIdx: 6, text: '测试' });
});

test('openai-compatible adapter falls back to localhost 18000 when same-origin proxy returns 404', async () => {
    const requestedUrls = [];
    const { getSpeechEngine } = loadModule(
        path.resolve('src/plugins/speech/engine-adapter.js'),
        {
            window: { location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173' } },
            fetch: async (url) => {
                requestedUrls.push(url);
                if (url === '/api/asr/healthz') {
                    return { ok: false, status: 404, async json() { return {}; } };
                }
                if (url === 'http://127.0.0.1:18000/healthz') {
                    return { ok: true, async json() { return { ready: true, model: 'fun_asr_nano' }; } };
                }
                throw new Error(`Unexpected url: ${url}`);
            },
            FormData,
            AbortController,
            setTimeout,
            clearTimeout
        },
        ['getSpeechEngine']
    );

    const adapter = getSpeechEngine('openai-compatible');
    const result = await adapter.checkHealth('/api/asr', {
        locationLike: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173' }
    });

    assert.equal(result.ready, true);
    assert.equal(result.endpoint, 'http://127.0.0.1:18000');
    assert.deepEqual(requestedUrls, [
        '/api/asr/healthz',
        'http://127.0.0.1:18000/healthz'
    ]);
});

test('OpenTTS adapter implements real /v1/health, Qwen3 async SRT job flow, catalog style_id, and /v1/audio/speech synthesis', async () => {
    const requests = [];
    let pollCount = 0;

    const fakeFetch = async (url, init = {}) => {
        requests.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });

        if (url === 'http://127.0.0.1:8765/v1/health') {
            return {
                ok: true,
                async json() { return { status: 'ok', service: 'Open TTS Desktop', port: 8765 }; }
            };
        }
        if (url === 'http://127.0.0.1:8765/v1/tts/models') {
            return {
                ok: true,
                async json() {
                    return [
                        { id: 'voxcpm2', display_name: 'VoxCPM2', adapter: 'voxcpm2' },
                        { id: 'doubao_web', display_name: '豆包 Web', adapter: 'doubao_web' }
                    ];
                }
            };
        }
        if (url === 'http://127.0.0.1:8765/v1/tts/voices') {
            return { ok: true, async json() { return [{ id: 'default', name: '默认音色' }]; } };
        }
        if (url === 'http://127.0.0.1:8765/v1/doubao/voices') {
            return {
                ok: true,
                async json() {
                    return [{ id: 101, style_id: 'zh_female_shuangkuaisisi_moon_bigtts', name: '爽快思思' }];
                }
            };
        }
        if (url === 'http://127.0.0.1:8765/v1/transcriptions/uploads') {
            return { ok: true, async json() { return { id: 'abcdef0123456789abcdef0123456789', file_name: 'cut-audio.wav' }; } };
        }
        if (url === 'http://127.0.0.1:8765/v1/transcriptions') {
            return { ok: true, async json() { return { id: 'job-99', status: 'queued', stage: 'queued', progress_percent: 10 }; } };
        }
        if (url === 'http://127.0.0.1:8765/v1/transcriptions/job-99') {
            pollCount++;
            if (pollCount === 1) {
                return { ok: true, async json() { return { id: 'job-99', status: 'running', stage: 'aligning', progress_percent: 70 }; } };
            }
            return {
                ok: true,
                async json() {
                    return {
                        id: 'job-99',
                        status: 'completed',
                        model: 'Qwen3-ASR-1.7B',
                        text: '第一句测试。第二句完成。',
                        segments: [
                            { id: 's0', start_seconds: 0.2, end_seconds: 1.6, text: '第一句测试。' },
                            { id: 's1', start_seconds: 1.8, end_seconds: 3.1, text: '第二句完成。' }
                        ]
                    };
                }
            };
        }
        if (url === 'http://127.0.0.1:8765/v1/transcriptions/job-99/export.srt') {
            return { ok: true, async text() { return '1\n00:00:00,200 --> 00:00:01,600\n第一句测试。\n'; } };
        }
        if (url === 'http://127.0.0.1:8765/v1/audio/speech?raw_audio=true') {
            return {
                ok: true,
                headers: new Headers({ 'content-type': 'audio/wav', 'x-opentts-model': 'doubao_web' }),
                async blob() { return new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'audio/wav' }); }
            };
        }
        throw new Error(`Unexpected url: ${url}`);
    };

    const { getSpeechEngine } = loadModule(
        path.resolve('src/plugins/speech/engine-adapter.js'),
        { window: {}, fetch: fakeFetch, FormData, AbortController, Blob, setTimeout, clearTimeout },
        ['getSpeechEngine']
    );

    const opentts = getSpeechEngine('opentts');
    const health = await opentts.checkHealth('http://127.0.0.1:8765', { apiKey: 'secret-k' });
    assert.equal(health.ready, true);
    assert.equal(health.info.port, 8765);
    assert.equal(requests[0].headers['x-opentts-key'], 'secret-k');

    const catalog = await opentts.listCatalog({ endpoint: 'http://127.0.0.1:8765', apiKey: 'secret-k' });
    assert.equal(catalog.models.length, 2);
    // 确保豆包音色严格提取 style_id 字符串而非数字 id 101
    assert.equal(catalog.doubaoVoices[0].value, 'zh_female_shuangkuaisisi_moon_bigtts');

    const progressEvents = [];
    const transcript = await opentts.transcribe(new Blob(['wav'], { type: 'audio/wav' }), {
        endpoint: 'http://127.0.0.1:8765',
        apiKey: 'secret-k',
        backend: 'qwen3',
        pollIntervalMs: 5,
        onProgress: (pct, label) => progressEvents.push({ pct, label })
    });
    assert.equal(transcript.displayChunks.length, 2);
    assert.deepEqual(transcript.displayChunks[0].timestamp, [0.2, 1.6]);
    assert.match(transcript.srt, /第一句测试/);
    assert.ok(progressEvents.some((e) => e.pct >= 70));

    const synth = await opentts.synthesize({
        endpoint: 'http://127.0.0.1:8765',
        apiKey: 'secret-k',
        model: 'doubao_web',
        voice: 'zh_female_shuangkuaisisi_moon_bigtts',
        input: '测试配音合成',
        speed: 1.1
    });
    assert.equal(synth.model, 'doubao_web');
    assert.equal(synth.blob.size, 4);
    const synthReq = requests.find((r) => r.url.includes('/v1/audio/speech'));
    assert.equal(JSON.parse(synthReq.body).voice, 'zh_female_shuangkuaisisi_moon_bigtts');
});

test('findTranscriptTextAtTime locates matching transcript quote for review mode', () => {
    const { findTranscriptTextAtTime } = loadModule(
        path.resolve('src/plugins/speech/index.js'),
        {
            SpeechState: {},
            getSpeechEngine() {},
            listSpeechEngines() { return []; },
            normalizeBaseUrl: (u) => u,
            buildServerHelpState() { return { summary: '', items: [] }; },
            downloadSrt() {},
            downloadBilingualSrt() {},
            getRenderableChunks: (r) => r?.displayChunks || [],
            bindTranscriptionContext() {},
            renderTranscriptionText() {},
            updateTranscriptionHighlight() {},
            setSelectionMode() {},
            clearPendingSelections() {},
            confirmPendingSelections() {},
            resetTranscriptionState() {},
            bindLlmContext() {},
            callLLM() {},
            removeFillerWords() {},
            translateToBilingual() {},
            renderTtsPanelMarkup() { return ''; },
            bindTtsPanelController() { return {}; },
            escapeHTML: (v) => v
        },
        ['findTranscriptTextAtTime']
    );

    const mockResult = {
        displayChunks: [
            { text: '开场介绍', timestamp: [0.5, 2.0] },
            { text: '核心重点讲解', timestamp: [3.0, 5.5] }
        ]
    };
    assert.equal(findTranscriptTextAtTime(mockResult, 4.2), '核心重点讲解');
    assert.equal(findTranscriptTextAtTime(mockResult, 20.0), '');
});

test('dev-server proxies /api/opentts/* transparently and blocks path traversal', async () => {
    assert.equal(resolveSafeStaticPath(process.cwd(), '/../../Windows/win.ini'), null);
    assert.ok(resolveSafeStaticPath(process.cwd(), '/index.html').endsWith('index.html'));

    const mockUpstream = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', path: req.url, key: req.headers['x-opentts-key'] || '' }));
    });
    await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = mockUpstream.address().port;

    const devServer = createDevServer({
        rootDir: process.cwd(),
        openTtsUpstream: `http://127.0.0.1:${upstreamPort}`
    });
    await new Promise((resolve) => devServer.listen(0, '127.0.0.1', resolve));
    const devPort = devServer.address().port;

    try {
        const res = await fetch(`http://127.0.0.1:${devPort}/api/opentts/v1/health`, {
            headers: { 'x-opentts-key': 'test-token' }
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.status, 'ok');
        assert.equal(data.path, '/v1/health');
        assert.equal(data.key, 'test-token');
    } finally {
        devServer.close();
        mockUpstream.close();
    }
});
