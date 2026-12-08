import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpBoundary } from './http.js';

function captureJson(boundary, status, value) {
  let result;
  const res = { writeHead: (responseStatus, headers) => { result = { status: responseStatus, headers }; }, end: body => { result.body = JSON.parse(body); } };
  boundary.jsonResponse(res, status, value);
  return result;
}

test('preserves an explicitly recoverable structured server error', () => {
  const boundary = createHttpBoundary({ allowedOrigins: [], maxRequestBytes: 1024 });
  const response = captureJson(boundary, 504, { error: 'execution limit reached', code: 'AI_CLI_TIMEOUT', recoverable: true });
  assert.equal(response.status, 504);
  assert.deepEqual(response.body, { error: 'execution limit reached', code: 'AI_CLI_TIMEOUT', recoverable: true, message: 'execution limit reached', details: null });
});

test('keeps unspecified internal errors non-recoverable', () => {
  const boundary = createHttpBoundary({ allowedOrigins: [], maxRequestBytes: 1024 });
  assert.equal(captureJson(boundary, 500, { error: 'unexpected failure' }).body.recoverable, false);
});

test('declares UTF-8 for JSON responses containing non-ASCII text', () => {
  const boundary = createHttpBoundary({ allowedOrigins: [], maxRequestBytes: 1024 });
  const response = captureJson(boundary, 200, { message: '工程扫描完成' });
  assert.equal(response.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.deepEqual(response.body, { message: '工程扫描完成' });
});
