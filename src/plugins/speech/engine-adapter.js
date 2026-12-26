const engineRegistry = new Map();

export function normalizeBaseUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';

    let normalized = raw.replace(/\/+$/, '');
    normalized = normalized.replace(
        /\/(v1\/health|healthz|api\/health|v1\/audio\/transcriptions|v1\/audio\/speech|v1\/transcriptions|api\/transcriptions)$/i,
        ''
    );
    return normalized;
}

function buildAuthHeaders(apiKey, extra = {}) {
    const headers = { ...extra };
    const cleanKey = String(apiKey || '').trim();
    if (cleanKey) {
        headers['x-opentts-key'] = cleanKey;
        headers.Authorization = `Bearer ${cleanKey}`;
    }
    return headers;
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
    const start = normalizeNumeric(segment.start ?? segment.start_seconds, 0);
    const end = normalizeNumeric(segment.end ?? segment.end_seconds, start);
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
    const normalizedTokens = normalizeSegmentArray(payload.tokens);
    const normalizedLegacyChunks = normalizeSegmentArray(payload.chunks, true);

    const displaySegments = normalizedSubtitleSegments.length > 0
        ? normalizedSubtitleSegments
        : (normalizedSegments.length > 0
            ? normalizedSegments
            : (normalizedTokens.length > 0 ? normalizedTokens : normalizedLegacyChunks));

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

export function normalizeOpenTtsVoiceOption(raw = {}) {
    // 遵循 OpenTTS 豆包避坑规范：voice 必传 style_id 字符串，绝不回退为数字 id
    const styleId = typeof raw.style_id === 'string' && raw.style_id.trim()
        ? raw.style_id.trim()
        : (typeof raw.voice_id === 'string' && raw.voice_id.trim()
            ? raw.voice_id.trim()
            : (typeof raw.id === 'string' ? raw.id.trim() : ''));
    const label = String(raw.name || raw.display_name || raw.title || styleId || '默认音色').trim();
    return {
        value: styleId,
        label,
        isDoubao: Boolean(raw.style_id)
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

export function buildServerHelpState(baseUrl, errorMessage = '', providerId = 'opentts') {
    const normalized = normalizeBaseUrl(baseUrl);
    const isOpenTts = providerId === 'opentts';
    const help = {
        summary: isOpenTts
            ? '已选择 OpenTTS Studio 适配器（默认端口 8765），支持 Qwen3-ASR 带时间戳字幕与本地/豆包 TTS 配音。'
            : '请填写兼容 OpenAI /v1/audio/transcriptions 的外部语音识别服务地址。',
        items: isOpenTts
            ? [
                '本机运行 OpenTTS（端口 8765）时，推荐使用同源代理 /api/opentts（运行 scripts/dev.ps1 自动启用）或把前端运行在 5173 端口直连 http://127.0.0.1:8765。',
                '需要带逐句时间戳与 SRT 字幕请选择 Qwen3-ASR 后端；仅提取纯文字可选 SenseVoice。'
            ]
            : [
                '本机部署服务通常填写 http://127.0.0.1:8000 或 http://127.0.0.1:18000。',
                '若通过反向代理与前端同源暴露，也可以直接使用当前页面地址。'
            ]
    };

    if (!normalized) {
        help.summary = isOpenTts
            ? '请先填写 OpenTTS 服务地址（如 /api/opentts 或 http://127.0.0.1:8765），再测试连接。'
            : '请先填写外部语音引擎服务地址，再测试连接。';
        return help;
    }

    if (normalized.startsWith('/') || isSameOriginBaseUrl(normalized)) {
        help.summary = isOpenTts
            ? '当前使用同源代理地址连接 OpenTTS（零 CORS 跨域限制）。'
            : '当前使用同源代理地址。';
        help.items = isOpenTts
            ? [
                '运行 .\scripts\dev.ps1（或 node scripts/dev-server.mjs --opentts http://127.0.0.1:8765）即可开启 /api/opentts 同源反代。',
                '请确认本机 OpenTTS Studio 已在 8765 端口启动。'
            ]
            : [
                '请确保当前站点的反向代理已转发 /healthz 与 /v1/audio/transcriptions。',
                '本机独立调试外部语音服务时，请改填 http://127.0.0.1:8000 或 http://127.0.0.1:18000。'
            ];
    } else if (isLikelyDockerServiceHost(normalized)) {
        help.summary = '当前地址像 Docker 内部服务名，宿主机浏览器通常无法直接访问。';
        help.items = [
            '请填写宿主机可访问的端口映射地址（如 http://127.0.0.1:8765 或 http://127.0.0.1:8000）。',
            '若部署在局域网或服务器，请填写对应 IP/域名并确认已开启 CORS。'
        ];
    }

    if (errorMessage) {
        const detail = String(errorMessage);
        if (/HTTP 401/i.test(detail)) {
            help.items.unshift('服务开启了 API Key 校验，请在下方填入对应的 OpenTTS API Key。');
        } else if (/HTTP 404/i.test(detail)) {
            help.items.unshift('目标地址可访问但未找到健康检查路由，请确认填写的是服务根地址。');
        } else if (/HTTP 502/i.test(detail)) {
            help.items.unshift('本地代理已收到请求，但上游 OpenTTS 服务未启动（请先启动 8765 端口服务）。');
        } else if (/HTTP 503/i.test(detail)) {
            help.items.unshift('服务在线但模型尚未加载就绪，请稍后再试。');
        } else if (/abort|timeout/i.test(detail)) {
            help.items.unshift('请求超时，请检查服务负载或网络连通性。');
        } else if (/fetch failed|failed to fetch|networkerror/i.test(detail.toLowerCase())) {
            help.items.unshift(
                isOpenTts
                    ? '浏览器无法直连该地址：请确认 OpenTTS (8765) 已启动；若为跨域拦截，请改用 /api/opentts 本地代理或将前端运行在 5173 端口。'
                    : '浏览器无法访问该地址，请检查端口、服务状态与 CORS 响应头。'
            );
        }
    }

    return help;
}

async function readErrorDetail(response) {
    let detail = `HTTP ${response.status}`;
    try {
        const payload = await response.json();
        detail = payload.detail || payload.error || detail;
    } catch (error) {}
    return detail;
}

async function defaultTranscribeHttp(audioBlob, { endpoint, apiKey = '', model = 'fun_asr_nano', timeoutMs = 300000 } = {}) {
    const formData = new FormData();
    formData.append('file', audioBlob, 'cut-audio.wav');
    formData.append('model', model);
    formData.append('response_format', 'verbose_json');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(`${normalizeBaseUrl(endpoint)}/v1/audio/transcriptions`, {
            method: 'POST',
            headers: buildAuthHeaders(apiKey),
            body: formData,
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(await readErrorDetail(response));
        }

        return normalizeTranscriptionResult(await response.json());
    } finally {
        clearTimeout(timeoutId);
    }
}

const OPENTTS_STAGE_LABELS = Object.freeze({
    queued: '排队等待 GPU 槽位...',
    preparing: '准备音视频媒体...',
    transcribing: 'Qwen3-ASR 识别中...',
    aligning: 'Qwen3-ForcedAligner 逐字对齐中...',
    finalizing: '生成字幕时间戳...',
    completed: '转写完成'
});

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function registerSpeechEngine(adapter) {
    if (!adapter || !adapter.id || typeof adapter.checkHealth !== 'function' || typeof adapter.transcribe !== 'function') {
        throw new Error('Speech engine adapter requires id, checkHealth(), and transcribe()');
    }
    engineRegistry.set(adapter.id, adapter);
    return adapter;
}

export function getSpeechEngine(id) {
    return engineRegistry.get(id) || engineRegistry.get('opentts') || engineRegistry.get('openai-compatible');
}

export function listSpeechEngines() {
    return [...engineRegistry.values()];
}

registerSpeechEngine({
    id: 'opentts',
    label: 'OpenTTS Studio（本地 8765 · 转写 + 配音）',
    description: '直连或代理接入本机 OpenTTS Studio：支持 Qwen3-ASR 带时间戳字幕导出与本地/豆包 TTS 配音合成。',
    defaultEndpoint: 'http://127.0.0.1:8765',
    capabilities: { transcribe: true, align: true, tts: true, srt: true },

    async checkHealth(baseUrl, { apiKey = '' } = {}) {
        const normalized = normalizeBaseUrl(baseUrl);
        let lastError = null;

        for (const healthPath of ['/v1/health', '/healthz', '/api/health']) {
            try {
                const response = await fetch(buildHealthcheckUrl(normalized, healthPath), {
                    headers: buildAuthHeaders(apiKey)
                });
                if (!response.ok) {
                    const error = new Error(`HTTP ${response.status}`);
                    error.status = response.status;
                    throw error;
                }
                const payload = await response.json();
                return {
                    endpoint: normalized,
                    ready: payload.ready !== false && payload.status !== 'error',
                    info: {
                        model: payload.service || 'OpenTTS Studio',
                        ...payload
                    }
                };
            } catch (error) {
                lastError = error;
                if (error.status === 404) continue;
                break;
            }
        }

        throw lastError || new Error('OpenTTS 服务未响应');
    },

    async listCatalog({ endpoint, apiKey = '' } = {}) {
        const base = normalizeBaseUrl(endpoint);
        const headers = buildAuthHeaders(apiKey);

        const safeGetJson = async (url) => {
            try {
                const res = await fetch(url, { headers });
                if (!res.ok) return null;
                return await res.json();
            } catch (error) {
                return null;
            }
        };

        const [modelsRaw, voicesRaw, doubaoRaw] = await Promise.all([
            safeGetJson(`${base}/v1/tts/models`),
            safeGetJson(`${base}/v1/tts/voices`),
            safeGetJson(`${base}/v1/doubao/voices`)
        ]);

        const models = Array.isArray(modelsRaw)
            ? modelsRaw.map((m) => ({
                id: String(m.id || ''),
                label: String(m.display_name || m.id || ''),
                adapter: String(m.adapter || '')
            })).filter((m) => m.id)
            : [];

        const voices = Array.isArray(voicesRaw)
            ? voicesRaw.map(normalizeOpenTtsVoiceOption).filter((v) => v.value)
            : [];

        const doubaoList = Array.isArray(doubaoRaw)
            ? doubaoRaw
            : (Array.isArray(doubaoRaw?.voices) ? doubaoRaw.voices : (Array.isArray(doubaoRaw?.data) ? doubaoRaw.data : []));
        const doubaoVoices = doubaoList
            .map(normalizeOpenTtsVoiceOption)
            .filter((v) => v.value);

        return { models, voices, doubaoVoices };
    },

    async transcribe(audioBlob, {
        endpoint,
        apiKey = '',
        backend = 'qwen3',
        language = 'zh',
        onProgress = null,
        pollIntervalMs = 800,
        timeoutMs = 600000,
        signal = null
    } = {}) {
        const base = normalizeBaseUrl(endpoint);
        const headers = buildAuthHeaders(apiKey);

        // SenseVoice 快捷单次模式（无逐句时间戳，快速返回纯文本）
        if (backend === 'sensevoice') {
            onProgress?.(40, 'SenseVoice 快速识别中...');
            const formData = new FormData();
            formData.append('file', audioBlob, 'cut-audio.wav');
            formData.append('language', language || 'zh');
            const res = await fetch(`${base}/v1/audio/transcriptions`, {
                method: 'POST',
                headers,
                body: formData,
                signal
            });
            if (!res.ok) throw new Error(await readErrorDetail(res));
            const payload = await res.json();
            onProgress?.(100, '识别完成');
            return normalizeTranscriptionResult({
                ...payload,
                segments: [],
                srt: ''
            });
        }

        // Qwen3-ASR + ForcedAligner 标准带时间戳与 SRT 任务流
        onProgress?.(20, '正在上传音频至 OpenTTS...');
        const uploadForm = new FormData();
        uploadForm.append('file', audioBlob, 'cut-audio.wav');
        const uploadRes = await fetch(`${base}/v1/transcriptions/uploads`, {
            method: 'POST',
            headers,
            body: uploadForm,
            signal
        });
        if (!uploadRes.ok) {
            throw new Error(await readErrorDetail(uploadRes));
        }
        const uploaded = await uploadRes.json();

        onProgress?.(30, '正在创建 Qwen3-ASR 字幕对齐任务...');
        const createRes = await fetch(`${base}/v1/transcriptions`, {
            method: 'POST',
            headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                input_id: uploaded.id,
                source_file_name: uploaded.file_name || 'cut-audio.wav',
                backend: 'qwen3',
                output_format: 'srt',
                language: language || 'zh'
            }),
            signal
        });
        if (!createRes.ok) {
            throw new Error(await readErrorDetail(createRes));
        }
        let job = await createRes.json();

        const startedAt = Date.now();
        while (job.status === 'queued' || job.status === 'running') {
            if (signal?.aborted) {
                fetch(`${base}/v1/transcriptions/${encodeURIComponent(job.id)}/cancel`, {
                    method: 'POST',
                    headers
                }).catch(() => {});
                throw new Error('已取消语音转写任务');
            }
            if (Date.now() - startedAt > timeoutMs) {
                throw new Error('OpenTTS 转写任务超时');
            }

            const pct = Math.max(32, Math.min(95, Number(job.progress_percent) || 35));
            const stageLabel = OPENTTS_STAGE_LABELS[job.stage] || `识别处理中 (${pct}%)...`;
            onProgress?.(pct, stageLabel);

            await sleep(pollIntervalMs);
            const pollRes = await fetch(`${base}/v1/transcriptions/${encodeURIComponent(job.id)}`, {
                headers,
                signal
            });
            if (!pollRes.ok) {
                throw new Error(await readErrorDetail(pollRes));
            }
            job = await pollRes.json();
        }

        if (job.status === 'failed') {
            throw new Error(job.error || 'OpenTTS 转写任务失败');
        }
        if (job.status === 'cancelled') {
            throw new Error('OpenTTS 转写任务已取消');
        }

        let srtText = '';
        try {
            const srtRes = await fetch(`${base}/v1/transcriptions/${encodeURIComponent(job.id)}/export.srt`, {
                headers,
                signal
            });
            if (srtRes.ok) {
                srtText = await srtRes.text();
            }
        } catch (error) {}

        onProgress?.(100, '字幕转写完成');
        return normalizeTranscriptionResult({
            text: job.text || '',
            model: job.model || 'qwen3-asr',
            segments: job.segments || [],
            tokens: job.tokens || [],
            srt: srtText
        });
    },

    async synthesize({
        endpoint,
        apiKey = '',
        model,
        input,
        voice = '',
        speed = 1.0,
        responseFormat = 'wav',
        signal = null
    } = {}) {
        const base = normalizeBaseUrl(endpoint);
        const body = {
            model,
            input: String(input || '').trim(),
            response_format: responseFormat,
            speed: Number(speed) || 1.0
        };
        if (voice && String(voice).trim()) {
            // 严格传递字符串 voice / style_id
            body.voice = String(voice).trim();
        }

        const res = await fetch(`${base}/v1/audio/speech?raw_audio=true`, {
            method: 'POST',
            headers: buildAuthHeaders(apiKey, {
                'Content-Type': 'application/json',
                Accept: 'audio/*'
            }),
            body: JSON.stringify(body),
            signal
        });

        if (!res.ok) {
            throw new Error(await readErrorDetail(res));
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
            const meta = await res.json();
            const audioUrl = meta.audio_url?.startsWith('http')
                ? meta.audio_url
                : `${base}${meta.audio_url || ''}`;
            const audioRes = await fetch(audioUrl, { headers: buildAuthHeaders(apiKey), signal });
            if (!audioRes.ok) throw new Error(`拉取合成音频失败: HTTP ${audioRes.status}`);
            const blob = await audioRes.blob();
            return {
                blob,
                model: meta.model || model,
                format: responseFormat
            };
        }

        const blob = await res.blob();
        return {
            blob,
            model: res.headers.get('X-OpenTTS-Model') || model,
            format: responseFormat
        };
    }
});

registerSpeechEngine({
    id: 'openai-compatible',
    label: 'OpenAI / FunASR 兼容 HTTP',
    description: '标准 /healthz 与 /v1/audio/transcriptions 接口，兼容 Whisper / FunASR 等外部服务。',
    defaultEndpoint: 'http://127.0.0.1:8000',
    capabilities: { transcribe: true, srt: true },
    async checkHealth(baseUrl, { locationLike, apiKey = '' } = {}) {
        const candidates = getServerHealthcheckCandidates(baseUrl, locationLike);
        let lastError = null;

        for (const candidate of candidates) {
            try {
                const response = await fetch(buildHealthcheckUrl(candidate, '/healthz'), {
                    headers: buildAuthHeaders(apiKey)
                });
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
