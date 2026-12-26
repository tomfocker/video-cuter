import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/module-loader.mjs';
import { buildStaticBundle } from '../scripts/build-static.mjs';

test('core AppState keeps only browser-side video editing fields', () => {
    const { AppState } = loadModule(
        path.resolve('src/core/state.js'),
        {},
        ['AppState']
    );

    assert.equal(Array.isArray(AppState.videoFiles), true);
    assert.equal('ffmpeg' in AppState, true);
    assert.equal('activeMode' in AppState, true);
    assert.equal('serverApiUrl' in AppState, false);
    assert.equal('serverReady' in AppState, false);
    assert.equal('transcriptionResult' in AppState, false);
    assert.equal('transcriptionResults' in AppState, false);
    assert.equal('bilingualSrtContent' in AppState, false);
    assert.equal('llmConfig' in AppState, false);
});

test('index.html has zero hardcoded ASR controls and zero public UI CDNs', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');

    assert.doesNotMatch(html, /cdn\.tailwindcss\.com/);
    assert.doesNotMatch(html, /lucide@latest/);
    assert.doesNotMatch(html, /id="transcribeBtn"/);
    assert.doesNotMatch(html, /id="transcriptionPanel"/);
    assert.doesNotMatch(html, /id="serverSettingsModal"/);
    assert.doesNotMatch(html, /id="downloadSrtBtn"/);
    assert.doesNotMatch(html, /id="llmSettingsModal"/);

    assert.match(html, /styles\/tokens\.css/);
    assert.match(html, /id="modeSwitcher"/);
    assert.match(html, /id="taskDrawer"/);
    assert.match(html, /id="transportPluginSlot"/);
});

test('repository removes duplicated legacy full/ and js/ directories', () => {
    assert.equal(fs.existsSync(path.resolve('full')), false);
    assert.equal(fs.existsSync(path.resolve('js')), false);
    assert.equal(fs.existsSync(path.resolve('src/core/waveform.js')), true);
    assert.equal(fs.existsSync(path.resolve('src/plugins/speech/index.js')), true);
});

test('Caddyfile serves only static files without backend proxy routes', () => {
    const caddyfile = fs.readFileSync(path.resolve('Caddyfile'), 'utf8');

    assert.match(caddyfile, /file_server/);
    assert.doesNotMatch(caddyfile, /reverse_proxy/);
    assert.doesNotMatch(caddyfile, /api\/asr/);
    assert.doesNotMatch(caddyfile, /healthz/);
    assert.doesNotMatch(caddyfile, /v1\/audio\/transcriptions/);
});

test('GitHub Pages workflow builds and publishes only the clean static bundle', () => {
    const workflow = fs.readFileSync(path.resolve('.github/workflows/pages.yml'), 'utf8');
    const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');

    assert.match(workflow, /scripts\/build-static\.mjs/);
    assert.match(workflow, /path:\s*dist\/pages/);
    assert.match(workflow, /actions\/configure-pages@/);
    assert.match(workflow, /actions\/upload-pages-artifact@/);
    assert.match(workflow, /actions\/deploy-pages@/);
    assert.match(readme, /https:\/\/tomfocker\.github\.io\/video-cuter\//);
    assert.match(readme, /GitHub Pages/i);
    assert.match(readme, /Settings\s*>\s*Pages/i);
    assert.match(readme, /GitHub Actions/i);
});

test('buildStaticBundle packages only runtime web assets and excludes tests/docs/Dockerfile', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-cuter-pages-'));
    try {
        buildStaticBundle({ rootDir: process.cwd(), outDir });

        assert.equal(fs.existsSync(path.join(outDir, 'index.html')), true);
        assert.equal(fs.existsSync(path.join(outDir, 'config.js')), true);
        assert.equal(fs.existsSync(path.join(outDir, 'styles', 'tokens.css')), true);
        assert.equal(fs.existsSync(path.join(outDir, 'src', 'bootstrap.js')), true);
        assert.equal(fs.existsSync(path.join(outDir, '.nojekyll')), true);

        assert.equal(fs.existsSync(path.join(outDir, 'tests')), false);
        assert.equal(fs.existsSync(path.join(outDir, 'docs')), false);
        assert.equal(fs.existsSync(path.join(outDir, 'Dockerfile')), false);
        assert.equal(fs.existsSync(path.join(outDir, 'scripts')), false);
    } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
    }
});

test('all relative ES module imports under src/ resolve to real files', () => {
    const srcRoot = path.resolve('src');
    const jsFiles = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) jsFiles.push(full);
        }
    };
    walk(srcRoot);

    const importRegex = /(?:from\s+|import\s*\()\s*['"](\.\.?\/[^'"]+)['"]/g;
    const broken = [];

    for (const file of jsFiles) {
        const content = fs.readFileSync(file, 'utf8');
        for (const match of content.matchAll(importRegex)) {
            const target = path.resolve(path.dirname(file), match[1]);
            if (!fs.existsSync(target)) {
                broken.push(`${path.relative(process.cwd(), file)} -> ${match[1]}`);
            }
        }
    }

    assert.deepEqual(broken, []);
});
