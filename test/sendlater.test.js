const test = require('node:test'), assert = require('node:assert/strict');
const { judge, backoff } = require('../sendlater.js');
test('応答ごとの扱い', () => { const L = /\/login\b/, t = { 200: 'ok', 204: 'ok', 400: 'reject', 401: 'auth', 403: 'reject', 409: 'reject', 419: 'auth', 422: 'reject', 429: 'retry', 500: 'retry', 503: 'retry' }; for (const k in t) assert.equal(judge(+k, '', L), t[k], k); assert.equal(judge(200, 'https://x/login?next=/', L), 'auth'); assert.equal(judge(200, 'https://x/done', L), 'ok'); });
test('間をあけて送り直す', () => { assert.deepEqual([1, 2, 3, 20].map(backoff), [5, 10, 20, 600]); });
