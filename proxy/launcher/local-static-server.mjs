import { createReadStream, statSync } from 'node:fs';
import { extname, relative, resolve, sep } from 'node:path';

const CONTENT_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

function sendText(res, statusCode, message, headers = {}) {
  const body = `${message}\n`;
  res.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

export function resolveStaticPath(rootDirectory, requestPath, basePath = '/EmbedKit/') {
  if (!basePath.startsWith('/') || !basePath.endsWith('/')) throw new Error('basePath must start and end with /');
  if (!requestPath.startsWith(basePath)) return null;

  let decoded;
  try {
    decoded = decodeURIComponent(requestPath.slice(basePath.length));
  } catch {
    return false;
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return false;

  const relativePath = decoded === '' ? 'index.html' : decoded;
  const root = resolve(rootDirectory);
  const target = resolve(root, relativePath);
  const escaped = relative(root, target);
  if (escaped === '..' || escaped.startsWith(`..${sep}`)) return false;
  return target;
}

export function createStaticHandler({ rootDirectory, basePath = '/EmbedKit/' }) {
  return (req, res) => {
    const method = req.method || 'GET';
    if (!['GET', 'HEAD'].includes(method)) return sendText(res, 405, 'Only GET and HEAD are supported', { Allow: 'GET, HEAD' });

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return sendText(res, 400, 'Malformed request URL');
    }
    if (pathname === '/') {
      res.writeHead(302, { Location: basePath, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (pathname === basePath.slice(0, -1)) {
      res.writeHead(302, { Location: basePath, 'Cache-Control': 'no-store' });
      return res.end();
    }

    const target = resolveStaticPath(rootDirectory, pathname, basePath);
    if (target === null) return sendText(res, 404, 'Not found');
    if (target === false) return sendText(res, 400, 'Invalid path');

    let metadata;
    try {
      metadata = statSync(target);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return sendText(res, 404, 'Not found');
      return sendText(res, 500, 'Unable to read packaged file');
    }
    if (!metadata.isFile()) return sendText(res, 404, 'Not found');

    res.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': metadata.size,
      'Content-Type': CONTENT_TYPES.get(extname(target).toLowerCase()) || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') return res.end();
    const stream = createReadStream(target);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  };
}
