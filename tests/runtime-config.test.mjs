import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/module-loader.mjs';

test('resolveAssetBaseUrls preserves configured mirrors before defaults and removes duplicates', () => {
    const { resolveAssetBaseUrls } = loadModule(
        path.resolve('src/core/runtime-config.js'),
        {},
        ['resolveAssetBaseUrls']
    );

    assert.deepEqual(
        resolveAssetBaseUrls(
            [
                'https://mirror.example.com/ffmpeg/',
                'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/umd'
            ],
            [
                'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/umd',
                'https://unpkg.com/@ffmpeg/ffmpeg@0.12.15/dist/umd'
            ]
        ),
        [
            'https://mirror.example.com/ffmpeg',
            'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/umd',
            'https://unpkg.com/@ffmpeg/ffmpeg@0.12.15/dist/umd'
        ]
    );
});

test('default config.js keeps speech plugin disabled and avoids broken /vendor requests on Pages', () => {
    const configScript = fs.readFileSync(path.resolve('config.js'), 'utf8');

    assert.match(configScript, /speech:\s*false/);
    assert.doesNotMatch(configScript, /\/vendor\/ffmpeg/);
});

test('docker runtime config prefers same-origin bundled /vendor mirrors before public CDNs', () => {
    const configScript = fs.readFileSync(path.resolve('deploy/config.docker.js'), 'utf8');

    assert.match(configScript, /ffmpegPackageBaseUrls:\s*\[\s*'\/vendor\/ffmpeg\/package'\s*\]/);
    assert.match(configScript, /ffmpegCoreBaseUrls:\s*\[\s*'\/vendor\/ffmpeg\/core'\s*\]/);
    assert.match(configScript, /wavesurferBaseUrls:\s*\[\s*'\/vendor\/wavesurfer'\s*\]/);
});

test('Dockerfile vendors ffmpeg and wavesurfer assets for offline-first stability', () => {
    const dockerfile = fs.readFileSync(path.resolve('Dockerfile'), 'utf8');

    assert.match(dockerfile, /COPY deploy\/config\.docker\.js \/srv\/config\.js/);
    assert.match(dockerfile, /vendor\/ffmpeg\/package\/ffmpeg\.js/);
    assert.match(dockerfile, /vendor\/ffmpeg\/core\/ffmpeg-core\.wasm/);
    assert.match(dockerfile, /vendor\/wavesurfer\/plugins\/regions\.esm\.js/);
});
