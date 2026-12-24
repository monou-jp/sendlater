// 画面とつながる動き（預かる・送る・順番・ログイン切れ）を、test/browser.js の小さなブラウザで確かめる
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeBrowser, respond, offline, deferred, tick, fakeIndexedDB } = require('./browser.js');

async function ready(config, opts) { const b = makeBrowser(config, opts); await tick(20); return b; }

test('つながっていれば、そのまま送って消す', async () => {
    const b = await ready();
    const f = b.form({ place: '3階 倉庫' });
    assert.equal(await b.api.submit(f), 'ok');
    assert.equal(b.requests.length, 1);
    assert.equal(b.requests[0].options.headers['Idempotency-Key'].length > 0, true);
    assert.equal(b.rows().length, 0);
    assert.equal(f.resets, 1);
    assert.equal(b.message(f), '送信しました。');
});

test('つながらなければ預かり、つながったら同じ番号で送る', async () => {
    const b = await ready();
    b.fetch = offline;
    const f = b.form({ place: '3階 倉庫' });
    assert.equal(await b.api.submit(f), 'wait');
    assert.equal(b.rows().length, 1);
    assert.match(b.message(f), /預かりました/);
    b.fetch = respond(204);
    assert.equal(await b.api.flush(), 1);
    assert.equal(b.rows().length, 0);
    assert.equal(b.requests[0].options.headers['Idempotency-Key'], b.requests[1].options.headers['Idempotency-Key']);
});

// 修正: 最初の送信の応答を待つ間に、別の送信（電波の回復など）が同じ記録をもう一度送っていた
test('送信中の記録を、ほかの送信が重ねて送らない', async () => {
    const b = await ready();
    const d = deferred();
    b.fetch = () => d.p;
    const f = b.form({ place: 'A' });
    const p = b.api.submit(f);
    await tick(20);
    b.online();
    await b.api.flush();
    assert.equal(b.requests.length, 1);
    d.resolve(new Response('', { status: 200 }));
    assert.equal(await p, 'ok');
    assert.equal(b.requests.length, 1);
    assert.equal(b.rows().length, 0);
});

// 修正: 利用側の onSent が例外を出すと、送れた後にふつうの送信が走り、二重に登録されていた
test('onSent などの例外で、ふつうの送信に切り替えない', async () => {
    const b = await ready({ onSent() { throw new Error('利用側の誤り'); } });
    const f = b.form({ place: 'A' });
    assert.equal(await b.api.submit(f), 'ok');
    assert.equal(b.native.length, 0);
    assert.equal(b.requests.length, 1);
});

test('端末に書けないときだけ、押したボタンも含めてふつうに送る', async () => {
    const b = await ready();
    b.idb.failPut = true;
    const f = b.form({ place: 'A' });
    const s = b.button(f, 'action', 'draft');
    b.submitEvent(f, s);
    await tick(30);
    assert.equal(b.requests.length, 0);
    assert.equal(b.native.length, 1);
    assert.equal(b.native[0].submitter, s);
});

// 修正: パスワード欄のあるフォームで、押したボタンの値が落ちたふつうの送信をしていた
test('パスワード欄のあるフォームには手を出さない', async () => {
    const b = await ready();
    const f = b.form({ id: 'u' });
    const pw = b.doc.createElement('input'); pw.type = 'password'; f.appendChild(pw);
    const ev = b.submitEvent(f, null);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(b.native.length, 0);
    assert.throws(() => b.api.submit(f), /パスワード/);
});

test('method が post でないフォームには手を出さない', async () => {
    const b = await ready();
    const f = b.form({ q: 'x' }); f.method = 'get';
    assert.equal(b.submitEvent(f, null).defaultPrevented, false);
});

// 修正: 待ち時間の途中の見直しで、ログイン切れの表示が消えていた
test('ログイン切れの表示は、送れるまで残る', async () => {
    const b = await ready();
    const banner = b.add('p', 'data-sendlater-auth'); banner.hidden = true;
    b.fetch = respond(401);
    const f = b.form({ place: 'A' });
    assert.equal(await b.api.submit(f), 'wait');
    assert.match(b.message(f), /ログインが切れています/);
    await tick(20);
    assert.equal(banner.hidden, false);
    b.window.document.hidden = false;
    b.window.document.dispatchEvent({ type: 'visibilitychange' });   // 待ち時間中なので送らない
    await tick(30);
    assert.equal(b.requests.length, 1);
    assert.equal(banner.hidden, false);
    b.fetch = respond(200);
    await b.api.flush();
    assert.equal(banner.hidden, true);
});

test('ログイン画面への転送は、ログイン切れとして待つ', async () => {
    const b = await ready();
    b.fetch = () => Promise.resolve({ status: 200, redirected: true, url: 'https://example.test/login?next=/rounds' });
    assert.equal(await b.api.submit(b.form({ place: 'A' })), 'wait');
    assert.equal(b.rows()[0].auth, true);
});

// 修正: 先に預かった分があるときは、送れても data-sendlater-next に移らなかった
test('先に預かった分があれば順番に送り、送れたら次の画面に移る', async () => {
    const b = await ready();
    b.fetch = offline;
    await b.api.submit(b.form({ place: '1件目' }));
    b.fetch = respond(200);
    const f = b.form({ place: '2件目' }, { 'data-sendlater-next': '/done' });
    assert.equal(await b.api.submit(f), 'ok');
    assert.deepEqual(b.requests.slice(1).map(r => r.options.body.get('place')), ['1件目', '2件目']);
    assert.deepEqual(b.assigned, ['/done']);
});

// 修正: 先に預かった分があるとき、断られた記録が一覧と入力欄の両方に残り、二重に直すことになっていた
test('先に預かった分があっても、断られたら入力欄に残して一覧からは外す', async () => {
    const b = await ready();
    b.fetch = offline;
    await b.api.submit(b.form({ place: '1件目' }));
    b.fetch = (u, o) => respond(o.body.get('place') === '2件目' ? 422 : 200)();
    const f = b.form({ place: '2件目' });
    assert.equal(await b.api.submit(f), 'reject');
    assert.equal(b.rows().length, 0);
    assert.equal(f.resets, 0);
    assert.equal(b.message(f), '受け付けられませんでした。内容を確認してください。');
});

// 修正: 別の送信の途中で押すと、電波があっても「預かりました」になり、次の見直しまで送られなかった
test('別の送信の途中で押しても、終わるのを待って送る', async () => {
    const b = await ready();
    b.fetch = offline;
    await b.api.submit(b.form({ place: '1件目' }));
    const d = deferred();
    b.fetch = () => d.p;
    const running = b.api.flush();
    await tick(20);
    b.fetch = respond(200);
    const p = b.api.submit(b.form({ place: '2件目' }));
    await tick(20);
    d.resolve(new Response('', { status: 200 }));
    await running;
    assert.equal(await p, 'ok');
    assert.equal(b.rows().length, 0);
});

test('1件つまずいたら、後ろは送らずに待つ', async () => {
    const b = await ready();
    b.fetch = offline;
    await b.api.submit(b.form({ place: '1件目' }));
    await b.api.submit(b.form({ place: '2件目' }));
    const n = b.requests.length;
    b.fetch = respond(503);
    await b.api.flush();
    assert.equal(b.requests.length, n + 1);
    assert.equal(b.rows().length, 2);
});

test('断られた記録は止め、理由を一覧に出し、後ろは送る', async () => {
    const b = await ready();
    const list = b.add('ul', 'data-sendlater-list');
    b.fetch = offline;
    await b.api.submit(b.form({ place: '1件目' }));
    await b.api.submit(b.form({ place: '2件目' }));
    b.fetch = (u, o) => respond(o.body.get('place') === '1件目' ? 422 : 200)();
    assert.equal(await b.api.flush(), 1);
    assert.equal(b.rows().length, 1);
    assert.equal(b.rows()[0].state, 'reject');
    assert.match(list.textContent, /テスト（サーバの応答: 422）/);
    assert.ok(b.events.some(([t, d]) => t === 'failed' && d.status === 422));
});

test('期限を過ぎたら止め、もう一度送ると期限を数え直す', async () => {
    const b = await ready({ ttl: 1 });
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A' }));
    const x = b.rows()[0]; x.at -= 2 * 36e5; b.idb.rows.set(x.id, x);
    await b.api.flush();
    assert.equal(b.rows()[0].state, 'reject');
    assert.match(b.rows()[0].reason, /預かり期限（1時間）/);
    b.fetch = respond(200);
    assert.equal(await b.api.retry(x.id), 1);
    assert.equal(b.rows().length, 0);
});

test('利用者ごとに分け、ほかの人の分は送らない', async () => {
    const idb = fakeIndexedDB();
    const a = await ready({ user: 'a' }, { idb });
    a.fetch = offline;
    await a.api.submit(a.form({ place: 'A' }));
    const b = await ready({ user: 'b' }, { idb });
    assert.equal((await b.api.list()).length, 0);
    await b.api.flush();
    assert.equal(b.requests.length, 0);
    await b.api.clear('a');
    assert.equal(idb.rows.size, 0);
});

test('CSRF トークンを取り直してから送り直す', async () => {
    const b = await ready({ tokenUrl: '/csrf', tokenField: '_token' });
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A', _token: 'old' }));
    b.fetch = u => Promise.resolve(new Response(u === '/csrf' ? ' new \n' : '', { status: 200 }));
    await b.api.flush();
    const last = b.requests[b.requests.length - 1];
    assert.equal(last.options.body.get('_token'), 'new');
    assert.equal(last.options.body.getAll('_token').length, 1);
});

test('添付ファイルも預かり、名前を一覧に使える', async () => {
    const b = await ready();
    b.fetch = offline;
    const f = b.form({ photo: new File(['x'], 'p1.jpg', { type: 'image/jpeg' }) }, { 'data-sendlater-label': '{photo} の写真' });
    f.enctype = 'multipart/form-data';
    await b.api.submit(f);
    assert.equal(b.rows()[0].label, 'p1.jpg の写真');
    b.fetch = respond(200);
    await b.api.flush();
    const got = b.requests[b.requests.length - 1].options.body.get('photo');
    assert.equal(got.name, 'p1.jpg');
});

test('前の日に預けたものは、一覧に日付も出す', async () => {
    const b = await ready();
    const list = b.add('ul', 'data-sendlater-list');
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A' }, { 'data-sendlater-label': '{place}' }));
    const x = b.rows()[0], d = new Date(2026, 0, 5, 9, 7); x.at = d.getTime(); x.since = Date.now(); b.idb.rows.set(x.id, x);
    await b.api.flush(); await tick(20);
    assert.match(list.textContent, /^1\/5 9:07 A（送信待ち）/);
});

// 追加機能: 文言の変更、retry/remove、sendlater:change、persist
test('一覧の文言を設定で変えられる', async () => {
    const b = await ready({ waiting: 'pending', removeButton: 'Delete', retryButton: 'Retry', rejected: 'HTTP {status}' });
    const list = b.add('ul', 'data-sendlater-list');
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A' }));
    await b.api.submit(b.form({ place: 'B' }));
    b.fetch = (u, o) => respond(o.body.get('place') === 'A' ? 400 : 503)();
    await b.api.flush(); await tick(20);
    assert.match(list.textContent, /（HTTP 400）RetryDelete/);
    assert.match(list.textContent, /（pending）Delete/);
});

test('一覧の「消す」と remove() で消せる', async () => {
    const b = await ready();
    const list = b.add('ul', 'data-sendlater-list');
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A' }));
    await b.api.submit(b.form({ place: 'B' }));
    await tick(20);
    list.children[0].children.find(c => c.textContent === '消す').click();
    await tick(30);
    assert.equal(b.rows().length, 1);
    await b.api.remove(b.rows()[0].id);
    assert.equal(b.rows().length, 0);
});

test('件数が変わると sendlater:change で知らせる', async () => {
    const b = await ready();
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'A' }));
    await tick(20);
    const last = b.events.filter(([t]) => t === 'change').pop();
    assert.deepEqual({ ...last[1] }, { count: 1, auth: false });
});

test('persist: true なら、預かったときに一度だけ保存の維持を頼む', async () => {
    const b = await ready({ persist: true });
    b.fetch = respond(200);
    await b.api.submit(b.form({ place: 'A' }));
    assert.equal(b.persistCalls, 0);
    b.fetch = offline;
    await b.api.submit(b.form({ place: 'B' }));
    await b.api.submit(b.form({ place: 'C' }));
    await tick(10);
    assert.equal(b.persistCalls, 1);
    const c = await ready();
    c.fetch = offline;
    await c.api.submit(c.form({ place: 'D' }));
    await tick(10);
    assert.equal(c.persistCalls, 0);
});

test('圧縮版も同じように動く', async () => {
    const b = await ready({}, { file: 'sendlater.min.js' });
    b.fetch = offline;
    assert.equal(await b.api.submit(b.form({ place: 'A' })), 'wait');
    b.fetch = respond(200);
    assert.equal(await b.api.flush(), 1);
    assert.equal(b.api.version, require('../package.json').version);
});
