window.__CUT_CONFIG__ = {
    ffmpegPackageBaseUrls: ['/vendor/ffmpeg/package'],
    ffmpegCoreBaseUrls: ['/vendor/ffmpeg/core'],
    wavesurferBaseUrls: ['/vendor/wavesurfer'],
    plugins: {
        speech: false
    },
    speechEngine: {
        provider: 'openai-compatible',
        endpoint: ''
    },
    ...(window.__CUT_CONFIG__ || {})
};
