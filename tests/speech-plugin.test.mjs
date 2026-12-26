import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/module-loader.mjs';

function createLocalStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem(key) { return store.has(key) ? store.get(key) : null; },
        setItem(key, value) { store.set(key, String(value)); },
        removeItem(key) { store.delete(key); }
    };
}

test('speech plugin prefers configured speechEngine endpoint from runtime config', () => {
    const localStorage = createLocalStorage();
    const { SpeechState } = loadModule(
        path.resolve('src/plugins/speech/state.js'),
        {
            localStorage,
            window: {
                __CUT_CONFIG__: {
                    speechEngine: {
                        provider: 'opentts',
                        endpoint: 'http://127.0.0.1:18080/'
                    }
                }
            }
        },
        ['SpeechState']
    );

    assert.equal(SpeechState.provider, 'opentts');
    assert.equal(SpeechState.serverApiUrl, 'http://127.0.0.1:18080');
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

test('normalizeTranscriptionResult adapts verbose_json payload into display chunks', () => {
    const { normalizeTranscriptionResult } = loadModule(
        path.resolve('src/plugins/speech/engine-adapter.js'),
        { window: {}, fetch() { throw new Error('unused'); }, FormData, AbortController, setTimeout, clearTimeout },
        ['normalizeTranscriptionResult']
    );

    const result = normalizeTranscriptionResult({
        text: '你好，世界今天测试字幕下载功能。',
        segments: [
            { id: 0, start: 0, end: 0.1, text: '你' },
            { id: 1, start: 0.06, end: 0.21, text: '好' }
        ],
        subtitle_segments: [
            { id: 0, start: 0, end: 0.285, text: '你好' },
            { id: 1, start: 0.36, end: 3.67, text: '世界今天测试字幕下载功能' }
        ],
        srt: '1\n00:00:00,000 --> 00:00:00,285\n你好\n'
    });

    assert.equal(result.text, '你好，世界今天测试字幕下载功能。');
    assert.equal(result.segments.length, 2);
    assert.equal(result.subtitleSegments.length, 2);
    assert.equal(result.displayChunks.length, 2);
    assert.deepEqual(result.displayChunks[0].timestamp, [0, 0.285]);
    assert.equal(result.displayChunks[1].text, '世界今天测试字幕下载功能');
    assert.equal(result.srt.includes('00:00:00,285'), true);
});

test('resolveSrtContent prefers backend srt before local fallback generation', () => {
    const { resolveSrtContent } = loadModule(
        path.resolve('src/plugins/speech/srt.js'),
        {
            downloadBlob() {},
            Blob
        },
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
            window: { location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:4173' } },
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
        locationLike: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:4173' }
    });

    assert.equal(result.ready, true);
    assert.equal(result.endpoint, 'http://127.0.0.1:18000');
    assert.deepEqual(requestedUrls, [
        '/api/asr/healthz',
        'http://127.0.0.1:18000/healthz'
    ]);
});

test('opentts adapter is registered for future integration and supports /api/health fallback', async () => {
    const requestedUrls = [];
    const { getSpeechEngine, listSpeechEngines, registerSpeechEngine, buildServerHelpState } = loadModule(
        path.resolve('src/plugins/speech/engine-adapter.js'),
        {
            window: {},
            fetch: async (url) => {
                requestedUrls.push(url);
                if (url.endsWith('/healthz')) {
                    return { ok: false, status: 404, async json() { return {}; } };
                }
                return { ok: true, async json() { return { status: 'ok', version: 'opentts-dev' }; } };
            },
            FormData,
            AbortController,
            setTimeout,
            clearTimeout
        },
        ['getSpeechEngine', 'listSpeechEngines', 'registerSpeechEngine', 'buildServerHelpState']
    );

    const ids = listSpeechEngines().map((engine) => engine.id);
    assert.ok(ids.includes('openai-compatible'));
    assert.ok(ids.includes('opentts'));

    const opentts = getSpeechEngine('opentts');
    assert.equal(opentts.capabilities.tts, true);
    assert.equal(opentts.capabilities.align, true);

    const health = await opentts.checkHealth('http://127.0.0.1:8000');
    assert.equal(health.ready, true);
    assert.deepEqual(requestedUrls, [
        'http://127.0.0.1:8000/healthz',
        'http://127.0.0.1:8000/api/health'
    ]);

    const help = buildServerHelpState('', '', 'opentts');
    assert.match(help.summary, /OpenTTS/);

    registerSpeechEngine({
        id: 'custom-engine',
        label: 'Custom',
        async checkHealth() { return { endpoint: 'http://example.local', ready: true, info: {} }; },
        async transcribe() { return { text: '', segments: [], subtitleSegments: [], displayChunks: [], chunks: [], srt: '' }; }
    });
    assert.equal(getSpeechEngine('custom-engine').id, 'custom-engine');
});
