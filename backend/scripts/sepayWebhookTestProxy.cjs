'use strict';

const http = require('node:http');

const LISTEN_HOST = '127.0.0.1';
const LISTEN_PORT = 18787;
const UPSTREAM_HOST = '127.0.0.1';
const UPSTREAM_PORT = 13000;
const WEBHOOK_PATH = '/api/webhooks/sepay';
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const UPSTREAM_TIMEOUT_MS = 12_000;

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, `http://${LISTEN_HOST}`).pathname;
  } catch {
    sendJson(res, 400, { success: false });
    req.resume();
    return;
  }

  if (pathname !== WEBHOOK_PATH) {
    sendJson(res, 404, { success: false });
    req.resume();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { success: false }, { allow: 'POST' });
    req.resume();
    return;
  }

  const declaredLength = req.headers['content-length'];
  if (declaredLength !== undefined) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      sendJson(res, 400, { success: false });
      req.resume();
      return;
    }
    if (parsedLength > MAX_REQUEST_BYTES) {
      sendJson(res, 413, { success: false });
      req.destroy();
      return;
    }
  }

  const chunks = [];
  let receivedBytes = 0;
  let requestFinished = false;

  req.on('data', (chunk) => {
    if (requestFinished) return;
    receivedBytes += chunk.length;
    if (receivedBytes > MAX_REQUEST_BYTES) {
      requestFinished = true;
      sendJson(res, 413, { success: false });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('aborted', () => {
    requestFinished = true;
  });

  req.on('error', () => {
    requestFinished = true;
    if (!res.headersSent) sendJson(res, 400, { success: false });
  });

  req.on('end', () => {
    if (requestFinished || res.writableEnded) return;
    requestFinished = true;

    // Keep the exact incoming bytes: the backend verifies HMAC over raw body.
    const rawBody = Buffer.concat(chunks, receivedBytes);
    const headers = {
      'content-length': String(rawBody.length),
      connection: 'close',
    };

    for (const name of ['content-type', 'accept', 'x-sepay-signature', 'x-sepay-timestamp']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }

    let completed = false;
    const upstream = http.request({
      host: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      method: 'POST',
      path: WEBHOOK_PATH,
      headers,
      timeout: UPSTREAM_TIMEOUT_MS,
    }, (upstreamRes) => {
      const responseChunks = [];
      let responseBytes = 0;

      upstreamRes.on('data', (chunk) => {
        responseBytes += chunk.length;
        if (responseBytes > MAX_RESPONSE_BYTES) {
          completed = true;
          upstream.destroy();
          if (!res.headersSent) sendJson(res, 502, { success: false });
          return;
        }
        responseChunks.push(chunk);
      });

      upstreamRes.on('end', () => {
        if (completed || res.writableEnded) return;
        completed = true;
        const responseBody = Buffer.concat(responseChunks, responseBytes);
        const responseHeaders = {
          'content-length': responseBody.length,
          'cache-control': 'no-store',
        };
        const contentType = upstreamRes.headers['content-type'];
        if (typeof contentType === 'string') responseHeaders['content-type'] = contentType;
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        res.end(responseBody);
      });
    });

    upstream.on('timeout', () => {
      if (completed) return;
      completed = true;
      upstream.destroy();
      if (!res.headersSent) sendJson(res, 504, { success: false });
    });

    upstream.on('error', () => {
      if (completed) return;
      completed = true;
      if (!res.headersSent) sendJson(res, 502, { success: false });
    });

    res.on('close', () => {
      if (!res.writableEnded && !completed) upstream.destroy();
    });

    upstream.end(rawBody);
  });
});

server.headersTimeout = 10_000;
server.requestTimeout = REQUEST_TIMEOUT_MS;
server.timeout = REQUEST_TIMEOUT_MS;

server.on('error', (error) => {
  // Log only a safe error code; never log request headers or bodies.
  process.stderr.write(`SePay proxy could not start (${error.code || 'UNKNOWN'}).\n`);
  process.exitCode = 1;
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  process.stdout.write(`SePay Test webhook proxy listening on http://${LISTEN_HOST}:${LISTEN_PORT}\n`);
});
