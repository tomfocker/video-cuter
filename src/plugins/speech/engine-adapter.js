const engineRegistry = new Map();

export function normalizeBaseUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';

    let normalized = raw.replace(/\/+$/, '');
    normalized = normalized.replace(/\/(healthz|api\/health|v1\/audio\/transcriptions|api\/transcriptions)$/i, '');
    return normalized;
}

function isLocalBrowserHost(locationLike = typeof window !== 'undefined' ? window.location : null) {
    const hostname = String(locationLike?.hostname || '').trim().toLowerCase();
    return hostname === '127.0.0.1' || hostname === 'localhost';
}

function isSameOriginBaseUrl(baseUrl, locationLike = typeof window !== 'undefined' ? window.location : null) {
    const normalized = normalizeBaseUrl(baseUrl);
    const currentOrigin = normalizeBaseUrl(locationLike?.origin || '');
    return Boolean(normalized && currentOrigin && normalized === currentOrigin);
}

function isLikelyDockerServiceHost(baseUrl) {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized || normalized.startsWith('/')) return false;

    try {
        const parsed = new URL(normalized);
        const host = parsed.hostname;
        if (!host || host === 'localhost') return false;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
        if (host.includes('.')) return false;
        return true;
    } catch (error) {
        return false;
    }
}

function normalizeNumeric(value, fallback = 0) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
}

function normalizeTimestampChunk(chunk, index) {
    if (!chunk || !Array.isArray(chunk.timestamp) || chunk.timestamp.length < 2) {
        return null;
    }
    const start = normalizeNumeric(chunk.timestamp[0], 0);
    const end = normalizeNumeric(chunk.timestamp[1], start);
    const text = String(chunk.text || '').trim();
    if (!text) return null;
    return { id: chunk.id ?? index, start, end: end >= start ? end : start, text };
}

function normalizeSegment(segment, index) {
    if (!segment) return null;
    const start = normalizeNumeric(segment.start, 0);
    const end = normalizeNumeric(segment.end, start);
    const text = String(segment.text || '').trim();
    if (!text) return null;
    return { id: segment.id ?? index, start, end: end >= start ? end : start, text };
}

function normalizeSegmentArray(segments, fallbackToChunks = false) {
    if (!Array.isArray(segments)) return [];
    return segments
        .map((segment, index) => (
            fallbackToChunks ? normalizeTimestampChunk(segment, index) : normalizeSegment(segment, index)
        ))
        .filter(Boolean);
}

function segmentToChunk(segment) {
    return {
        id: segment.id,
        text: segment.text,
        timestamp: [segment.start, segment.end]
    };
}

export function normalizeTranscriptionResult(payload = {}) {
    const normalizedSegments = normalizeSegmentArray(payload.segments);
    const normalizedSubtitleSegments = normalizeSegmentArray(
        payload.subtitle_segments || payload.subtitleSegments
    );
    const normalizedLegacyChunks = normalizeSegmentArray(payload.chunks, true);

    const displaySegments = normalizedSubtitleSegments.length > 0
        ? normalizedSubtitleSegments
        : (normalizedSegments.length > 0 ? normalizedSegments : normalizedLegacyChunks);

    const text = String(payload.text || '') || displaySegments.map((segment) => segment.text).join('');

    return {
        ...payload,
        text,
        segments: normalizedSegments.length > 0 ? normalizedSegments : displaySegments,
        subtitleSegments: displaySegments,
        displayChunks: displaySegments.map(segmentToChunk),
        chunks: displaySegments.map(segmentToChunk),
        srt: typeof payload.srt === 'string' ? payload.srt : ''
    };
}

export function buildHealthcheckUrl(baseUrl, path = '/healthz') {
    return `${normalizeBaseUrl(baseUrl)}${path}`;
}

export function getServerHealthcheckCandidates(baseUrl, locationLike = typeof window !== 'undefined' ? window.location : null) {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) return [];

    const candidates = [normalized];
    const shouldUseLocalFallbacks =
        isLocalBrowserHost(locationLike) &&
        (normalized.startsWith('/') || isSameOriginBaseUrl(normalized, locationLike));

    if (shouldUseLocalFallbacks) {
        for (const fallback of ['http://127.0.0.1:18000', 'http://127.0.0.1:8000']) {
            if (!candidates.includes(fallback)) {
                candidates.push(fallback);
            }
        }
    }

    return candidates;
}

export function buildServerHelpState(baseUrl, errorMessage = '', providerId = 'openai-compatible') {
    const normalized = normalizeBaseUrl(baseUrl);
    const isOpenTts = providerId === 'opentts';
    const help = {
        summary: isOpenTts
            ? 'OpenTTS 外部引擎适配器已预留，填写兼容 HTTP 服务地址即可接入。'
            : '请填写兼容 OpenAI /v1/audio/transcriptions 的外部语音识别服务地址。',
        items: isOpenTts
            ? [
                '支持 /healthz（或 /api/health）健康检查与 /v1/audio/transcriptions 转录协议。',
                '待 OpenTTS 对齐/识别接口就绪后，可直接通过注册新适配器或同构接口无缝接入。'
            ]
            : [
                '本机部署服务通常填写 http://127.0.0.1:8000 或 http://127.0.0.1:18000。',
                '若通过反向代理与前端同源暴露，也可以直接使用当前页面地址。'
            ]
    };

    if (!normalized) {
        help.summary = isOpenTts
            ? '请先填写 OpenTTS 外部引擎服务地址，再测试连接。'
            : '请先填写外部语音引擎服务地址，再测试连接。';
        return help;
    }

    if (normalized.startsWith('/') || isSameOriginBaseUrl(normalized)) {
        help.summary = '当前使用同源代理地址。';
        help.items = [
            '请确保当前站点的反向代理已转发 /healthz 与 /v1/audio/transcriptions。',
            '本机独立调试外部语音服务时，请改填 http://127.0.0.1:8000 或 http://127.0.0.1:18000。'
        ];
    } else if (isLikelyDockerServiceHost(normalized)) {
        help.summary = '当前地址像 Docker 内部服务名，宿主机浏览器通常无法直接访问。';
        help.items = [
            '请填写宿主机可访问的端口映射地址（如 http://127.0.0.1:8000 或 http://127.0.0.1:18000）。',
            '若部署在局域网或服务器，请填写对应 IP/域名并确认已开启 CORS。'
        ];
    }

    if (errorMessage) {
        const detail = String(errorMessage);
        if (/HTTP 404/i.test(detail)) {
            help.items.unshift('目标地址可访问但未找到健康检查路由，请填写服务根地址。');
        } else if (/HTTP 502/i.test(detail)) {
            help.items.unshift('反向代理上游未连通，请检查后端语音服务是否已启动。');
        } else if (/HTTP 503/i.test(detail)) {
            help.items.unshift('服务在线但模型尚未加载就绪，请稍后再试。');
        } else if (/abort|timeout/i.test(detail)) {
            help.items.unshift('请求超时，请检查服务负载或网络连通性。');
        } else if (/fetch failed|failed to fetch|networkerror/i.test(detail.toLowerCase())) {
            help.items.unshift('浏览器无法访问该地址，请检查端口、服务状态与 CORS 响应头。');
        }
    }

    return help;
}

async function defaultTranscribeHttp(audioBlob, { endpoint, model = 'fun_asr_nano', timeoutMs = 300000 } = {}) {
    const formData = new FormData();
    formData.append('file', audioBlob, 'cut-audio.wav');
    formData.append('model', model);
    formData.append('response_format', 'verbose_json');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(`${normalizeBaseUrl(endpoint)}/v1/audio/transcriptions`, {
            method: 'POST',
            body: formData,
            signal: controller.signal
        });

        if (!response.ok) {
            let detail = `HTTP ${response.status}`;
            try {
                const payload = await response.json();
                detail = payload.detail || payload.error || detail;
            } catch (error) {}
            throw new Error(detail);
        }

        return normalizeTranscriptionResult(await response.json());
    } finally {
        clearTimeout(timeoutId);
    }
}

export function registerSpeechEngine(adapter) {
    if (!adapter || !adapter.id || typeof adapter.checkHealth !== 'function' || typeof adapter.transcribe !== 'function') {
        throw new Error('Speech engine adapter requires id, checkHealth(), and transcribe()');
    }
    engineRegistry.set(adapter.id, adapter);
    return adapter;
}

export function getSpeechEngine(id) {
    return engineRegistry.get(id) || engineRegistry.get('openai-compatible');
}

export function listSpeechEngines() {
    return [...engineRegistry.values()];
}

registerSpeechEngine({
    id: 'openai-compatible',
    label: 'OpenAI / FunASR 兼容 HTTP',
    description: '标准 /healthz 与 /v1/audio/transcriptions 接口，兼容 FunASR / Whisper 等本地或远端服务。',
    defaultEndpoint: 'http://127.0.0.1:8000',
    capabilities: { transcribe: true, srt: true },
    async checkHealth(baseUrl, { locationLike } = {}) {
        const candidates = getServerHealthcheckCandidates(baseUrl, locationLike);
        let lastError = null;

        for (const candidate of candidates) {
            try {
                const response = await fetch(buildHealthcheckUrl(candidate, '/healthz'));
                if (!response.ok) {
                    const error = new Error(`HTTP ${response.status}`);
                    error.status = response.status;
                    throw error;
                }
                const payload = await response.json();
                return {
                    endpoint: candidate,
                    ready: payload.ready !== false,
                    info: payload
                };
            } catch (error) {
                lastError = error;
                const shouldFallback =
                    candidate !== candidates[candidates.length - 1] && [404, 502].includes(error.status);
                if (shouldFallback) continue;
                break;
            }
        }

        throw lastError || new Error('连接失败');
    },
    transcribe: defaultTranscribeHttp
});

registerSpeechEngine({
    id: 'opentts',
    label: 'OpenTTS 引擎（预留对接）',
    description: '面向后续 OpenTTS 语音/字幕对齐服务预留的外部引擎适配器。',
    defaultEndpoint: 'http://127.0.0.1:8000',
    capabilities: { transcribe: true, align: true, tts: true },
    async checkHealth(baseUrl) {
        const normalized = normalizeBaseUrl(baseUrl);
        let lastError = null;

        for (const healthPath of ['/healthz', '/api/health']) {
            try {
                const response = await fetch(buildHealthcheckUrl(normalized, healthPath));
                if (!response.ok) {
                    const error = new Error(`HTTP ${response.status}`);
                    error.status = response.status;
                    throw error;
                }
                const payload = await response.json();
                return {
                    endpoint: normalized,
                    ready: payload.ready !== false && payload.status !== 'error',
                    info: { model: 'opentts', ...payload }
                };
            } catch (error) {
                lastError = error;
                if (error.status === 404) continue;
                break;
            }
        }

        throw lastError || new Error('OpenTTS 服务未响应');
    },
    async transcribe(audioBlob, config = {}) {
        return defaultTranscribeHttp(audioBlob, { model: 'opentts', ...config });
    }
});
