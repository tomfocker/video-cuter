function normalizeServerApiUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

function resolveCurrentOrigin() {
    const origin = typeof window !== 'undefined' ? window?.location?.origin : '';
    return normalizeServerApiUrl(origin);
}

function readStorage(key) {
    if (typeof localStorage === 'undefined') return '';
    return String(localStorage.getItem(key) || '').trim();
}

function writeStorage(key, value) {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
}

export function migrateLegacyServerApiUrl(url, currentOrigin = '') {
    const normalized = normalizeServerApiUrl(url);
    if (!normalized) return '';

    if (normalized === '/api/asr') {
        return currentOrigin || normalized;
    }

    if (currentOrigin && normalized === `${currentOrigin}/api/asr`) {
        return currentOrigin;
    }

    return normalized;
}

export function resolveDefaultServerApiUrl() {
    const hasWindow = typeof window !== 'undefined';
    const currentOrigin = hasWindow ? resolveCurrentOrigin() : '';
    const configured = hasWindow
        ? (window.__CUT_CONFIG__?.speechEngine?.endpoint ?? window.__CUT_CONFIG__?.serverApiUrl)
        : undefined;

    if (configured !== undefined && configured !== null && String(configured).trim()) {
        return migrateLegacyServerApiUrl(configured, currentOrigin);
    }

    const saved = normalizeServerApiUrl(readStorage('serverApiUrl'));
    if (saved) {
        const migrated = migrateLegacyServerApiUrl(saved, currentOrigin);
        if (migrated && migrated !== saved) {
            writeStorage('serverApiUrl', migrated);
        }
        return migrated;
    }

    return '';
}

function resolveDefaultProvider() {
    const configured = typeof window !== 'undefined'
        ? window.__CUT_CONFIG__?.speechEngine?.provider
        : undefined;
    if (configured && String(configured).trim()) {
        return String(configured).trim();
    }
    return readStorage('speechEngineProvider') || 'opentts';
}

export const SpeechState = {
    provider: resolveDefaultProvider(),
    serverApiUrl: resolveDefaultServerApiUrl(),
    apiKey: readStorage('speechApiKey'),
    openttsBackend: readStorage('openttsAsrBackend') || 'qwen3',
    serverReady: false,
    serverInfo: null,
    activeSubTab: 'asr', // 'asr' | 'tts'
    ttsCatalog: {
        models: [],
        voices: [],
        doubaoVoices: []
    },
    ttsResult: null,
    pendingSelections: [],
    excludeSelections: [],
    transcriptionResult: null,
    transcriptionResults: {},
    currentSelectionRange: null,
    selectionMode: 'keep',
    bilingualSrtContent: null,
    pendingPreviewRegion: null,
    isPreviewMode: false,
    isResetState: false,
    deletionMap: new Set(),
    llmConfig: {
        apiUrl: readStorage('llmApiUrl') || 'https://api.openai.com/v1',
        apiKey: readStorage('llmApiKey') || '',
        model: readStorage('llmModel') || 'gpt-4o-mini',
        targetLang: readStorage('llmTargetLang') || '中文'
    }
};
