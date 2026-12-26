#!/usr/bin/env node
/**
 * 零依赖本地开发静态服务器 + 可选 OpenTTS 同源反向代理。
 * - 默认监听 http://127.0.0.1:5173（天然匹配 OpenTTS Studio 8765 默认 CORS 白名单）
 * - 传入 --opentts http://127.0.0.1:8765 时，将 /api/opentts/* 同源透明代理至本机 OpenTTS，彻底绕过跨域限制。
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const MIME_TYPES = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.wasm': 'application/wasm',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4',
    '.ico': 'image/x-icon'
});

export function resolveSafeStaticPath(rootDir, urlPathname) {
    const cleanPath = decodeURIComponent(String(urlPathname || '/').split('?')[0]);
    const relPath = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const resolvedRoot = path.resolve(rootDir);
    const fullPath = path.resolve(resolvedRoot, relPath);
    if (!fullPath.startsWith(resolvedRoot + path.sep) && fullPath !== resolvedRoot) {
        return null;
    }
    return fullPath;
}

export function createDevServer({
    rootDir = DEFAULT_ROOT,
    openTtsUpstream = 'http://127.0.0.1:8765',
    proxyPrefix = '/api/opentts'
} = {}) {
    const cleanPrefix = proxyPrefix.replace(/\/+$/, '');
    const upstreamBase = openTtsUpstream ? new URL(openTtsUpstream.replace(/\/+$/, '')) : null;

    return http.createServer((req, res) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

        // 1. Optional same-origin reverse proxy to local OpenTTS Studio
        if (upstreamBase && (reqUrl.pathname === cleanPrefix || reqUrl.pathname.startsWith(`${cleanPrefix}/`))) {
            const strippedPath = reqUrl.pathname.slice(cleanPrefix.length) || '/';
            const targetUrl = new URL(`${strippedPath}${reqUrl.search}`, upstreamBase);
            const transport = targetUrl.protocol === 'https:' ? https : http;

            const proxyHeaders = { ...req.headers, host: targetUrl.host };
            delete proxyHeaders.origin;
            delete proxyHeaders.referer;

            const proxyReq = transport.request(
                targetUrl,
                {
                    method: req.method,
                    headers: proxyHeaders
                },
                (proxyRes) => {
                    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
                    proxyRes.pipe(res);
                }
            );

            proxyReq.on('error', (err) => {
                if (!res.headersSent) {
                    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                }
                res.end(JSON.stringify({
                    detail: `无法连接上游 OpenTTS (${upstreamBase.origin}): ${err.message}`
                }));
            });

            req.pipe(proxyReq);
            return;
        }

        // 2. Pure static file serving
        const filePath = resolveSafeStaticPath(rootDir, reqUrl.pathname);
        if (!filePath) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
        }

        fs.stat(filePath, (err, stats) => {
            if (err || !stats.isFile()) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not Found');
                return;
            }
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, {
                'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                'Cache-Control': 'no-cache'
            });
            fs.createReadStream(filePath).pipe(res);
        });
    });
}

function parseArgs(argv) {
    const opts = {
        port: 5173,
        host: '127.0.0.1',
        openTtsUpstream: 'http://127.0.0.1:8765'
    };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--port' && argv[i + 1]) opts.port = Number(argv[++i]) || 5173;
        else if (argv[i] === '--host' && argv[i + 1]) opts.host = argv[++i];
        else if (argv[i] === '--opentts' && argv[i + 1]) opts.openTtsUpstream = argv[++i];
        else if (argv[i] === '--no-opentts') opts.openTtsUpstream = '';
    }
    return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
    const { port, host, openTtsUpstream } = parseArgs(process.argv.slice(2));
    const server = createDevServer({ rootDir: DEFAULT_ROOT, openTtsUpstream });
    server.listen(port, host, () => {
        console.log(`[video-cuter] Pure Workbench:  http://${host}:${port}/`);
        console.log(`[video-cuter] With OpenTTS:    http://${host}:${port}/?plugins=speech`);
        if (openTtsUpstream) {
            console.log(`[video-cuter] OpenTTS Proxy:   /api/opentts/* -> ${openTtsUpstream}`);
        }
    });
}
