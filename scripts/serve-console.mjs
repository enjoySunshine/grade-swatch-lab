#!/usr/bin/env node
/*
 * grade-swatch-lab · 调色台本地静态服务器（无第三方依赖）
 *
 *   node scripts/serve-console.mjs          # 默认 127.0.0.1:4173
 *   PORT=8080 node scripts/serve-console.mjs
 *
 * 以仓库根目录为根，打开 http://127.0.0.1:4173/ 即调色台。
 * 也可以用任意静态服务器（python3 -m http.server），根目录选 /workspace。
 */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '0.0.0.0';

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.cjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.ico': 'image/x-icon',
	'.ttf': 'font/ttf',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.map': 'application/json; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.md': 'text/markdown; charset=utf-8'
};

function safeResolve(urlPath) {
	const decoded = decodeURIComponent(urlPath.split('?')[0]);
	const resolved = path.normalize(path.join(root, decoded));
	if (!resolved.startsWith(root + path.sep) && resolved !== root) {
		return null;
	}
	return resolved;
}

const server = http.createServer(async (req, res) => {
	try {
		let urlPath = req.url || '/';
		if (urlPath === '/') {
			urlPath = '/index.html';
		}
		let filePath = safeResolve(urlPath);
		if (!filePath) {
			res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
			res.end('403 Forbidden');
			return;
		}
		try {
			const data = await readFile(filePath);
			const ext = path.extname(filePath).toLowerCase();
			res.writeHead(200, {
				'Content-Type': MIME[ext] || 'application/octet-stream',
				'Cache-Control': 'no-store'
			});
			res.end(data);
		} catch (error) {
			if (error.code === 'ENOENT') {
				// SPA 式回退到调色台入口。
				const index = path.join(root, 'index.html');
				const data = await readFile(index);
				res.writeHead(200, { 'Content-Type': MIME['.html'] });
				res.end(data);
			} else {
				throw error;
			}
		}
	} catch (error) {
		res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
		res.end(`500 Internal Server Error: ${error.message}`);
	}
});

server.listen(port, host, () => {
	console.log(`调色台已启动：http://127.0.0.1:${port}/ （根目录 ${root}）`);
	console.log('导出脚本：npm run grade');
});
