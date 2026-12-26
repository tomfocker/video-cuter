#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const STATIC_ENTRIES = [
    'index.html',
    'config.js',
    'styles',
    'src'
];

export function buildStaticBundle({ rootDir = DEFAULT_ROOT, outDir = path.join(DEFAULT_ROOT, 'dist', 'pages') } = {}) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedOut = path.resolve(outDir);

    fs.rmSync(resolvedOut, { recursive: true, force: true });
    fs.mkdirSync(resolvedOut, { recursive: true });

    for (const entry of STATIC_ENTRIES) {
        const srcPath = path.join(resolvedRoot, entry);
        const destPath = path.join(resolvedOut, entry);
        if (!fs.existsSync(srcPath)) {
            throw new Error(`Missing required frontend asset: ${entry}`);
        }
        fs.cpSync(srcPath, destPath, { recursive: true });
    }

    fs.writeFileSync(path.join(resolvedOut, '.nojekyll'), '', 'utf8');
    return resolvedOut;
}

function parseArgs(argv) {
    let outDir = path.join(DEFAULT_ROOT, 'dist', 'pages');
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out' && argv[i + 1]) {
            outDir = path.resolve(process.cwd(), argv[i + 1]);
            i++;
        }
    }
    return { outDir };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
    const { outDir } = parseArgs(process.argv.slice(2));
    const builtDir = buildStaticBundle({ outDir });
    console.log(`[build-static] Static bundle written to ${builtDir}`);
}
