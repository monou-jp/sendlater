/*!
 * SendLater v1.0.0 - 電波が切れても入力を預かり、つながったら送るライブラリ
 * Copyright (c) 2026 門王 (https://monou.jp)
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 *
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the documentation
 *    and/or other materials provided with the distribution.
 *
 * 3. Neither the name of the copyright holder nor the names of its
 *    contributors may be used to endorse or promote products derived from
 *    this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SendLater = api;
})(typeof window !== 'undefined' ? window : this, function (window) {
    'use strict';

    var document = window && window.document;
    var VERSION = '1.0.0';
    function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    function extend(to, from) { for (var k in from) if (has(from, k) && from[k] != null) to[k] = from[k]; return to; }

    var DEFAULTS = {
        user: '',                 // 共有端末では利用者IDを渡し、人ごとに分ける
        ttl: 72,                  // 送れないまま預かっておく時間（時間）
        timeout: 20,              // 1回の送信を待つ秒数
        interval: 30,             // つながっているとき、何秒おきに送り直すか
        tokenUrl: '',             // CSRF トークンを取り直す URL（本文がトークンそのもの）
        tokenField: '_csrf',
        login: /\/login\b/,       // 送信先がこの URL に転送されたら、ログイン切れとみなす
        saved: '電波が届かないため、この端末に預かりました。つながったら自動で送ります。',
        sent: '送信しました。', failed: '受け付けられませんでした。内容を確認してください。', auth: 'ログインが切れています。ログインし直すと送信します。',
        onSent: null, onSaved: null, onFailed: null
    };
    // 応答から、次にどうするかを決める。ok: 済み / retry: 後で送り直す / auth: ログイン待ち / reject: 人が直す必要がある
    function judge(status, redirectedTo, login) {
        if (redirectedTo && login && login.test(redirectedTo)) return 'auth';
        if (status >= 200 && status < 400) return 'ok';
        if (status === 401 || status === 419) return 'auth';
        if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
        return 'reject';
    }
    function backoff(tries) { return Math.min(600, 5 * Math.pow(2, Math.max(0, tries - 1))); }
    var api = { version: VERSION, judge: judge, backoff: backoff };
    if (!document) return api;

    var cfg = extend(extend({}, DEFAULTS), window.SENDLATER_CONFIG || {}), DB = 'sendlater', dbp = null, busy = false, auth = false;
    function uid() { return window.crypto.randomUUID ? window.crypto.randomUUID() : Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }

    // ---------- 端末の中の預かり所（IndexedDB）
    function db() {
        return dbp || (dbp = new Promise(function (ok, ng) {
            var r = window.indexedDB.open(DB, 1);
            r.onupgradeneeded = function () { r.result.createObjectStore('q', { keyPath: 'id' }); };
            r.onsuccess = function () { ok(r.result); }; r.onerror = function () { dbp = null; ng(r.error); };
        }));
    }
    function tx(mode, fn) {
        return db().then(function (d) {
            return new Promise(function (ok, ng) { var t = d.transaction('q', mode), r = fn(t.objectStore('q')); t.oncomplete = function () { ok(r && r.result); }; t.onerror = t.onabort = function () { ng(t.error); }; });
        });
    }
    function put(x) { return tx('readwrite', function (s) { return s.put(x); }); }
    function del(id) { return tx('readwrite', function (s) { return s.delete(id); }); }
    function all() { return tx('readonly', function (s) { return s.getAll(); }).then(function (l) { return l.sort(function (a, b) { return a.at - b.at || a.n - b.n; }); }); }
    function mine() { return all().then(function (l) { return l.filter(function (x) { return x.user === String(cfg.user); }); }); }

    // ---------- 1件を送る
    function body(x) {
        var f = x.multipart ? new FormData() : new URLSearchParams();
        x.fields.forEach(function (p) { if (p[1] instanceof Blob) f.append(p[0], p[1], p[2]); else f.append(p[0], p[1]); });
        return f;
    }
    function send(x) {
        var c = new AbortController(), t = setTimeout(function () { c.abort(); }, cfg.timeout * 1000), pre = Promise.resolve();
        if (cfg.tokenUrl && x.tries > 0) {                      // 預かっている間に古くなった CSRF トークンを差し替える
            pre = window.fetch(cfg.tokenUrl, { credentials: 'same-origin', cache: 'no-store', signal: c.signal }).then(function (r) {
                if (judge(r.status, r.redirected ? r.url : '', cfg.login) === 'auth') throw { auth: true };
                if (!r.ok) throw new Error('token ' + r.status);
                return r.text();
            }).then(function (v) { x.fields = x.fields.filter(function (p) { return p[0] !== cfg.tokenField; }); x.fields.push([cfg.tokenField, v.trim()]); });
        }
        return pre.then(function () {
            // 同じ内容が2回届いてもサーバで見分けられるよう、毎回同じ番号を付ける
            return window.fetch(x.url, { method: 'POST', body: body(x), credentials: 'same-origin', signal: c.signal, headers: { 'Idempotency-Key': x.id, 'X-Requested-With': 'SendLater' } });
        }).then(function (r) {
            return { result: judge(r.status, r.redirected ? r.url : '', cfg.login), status: r.status, url: r.url, redirected: r.redirected, response: r };
        }, function (e) { return { result: e && e.auth ? 'auth' : 'retry', status: 0, error: e }; }).then(function (r) { clearTimeout(t); return r; });
    }

    // 複数のタブが同時に送らないようにする
    function alone(fn) {
        if (window.navigator.locks) return window.navigator.locks.request('sendlater', { ifAvailable: true }, function (l) { return l ? fn() : null; });
        return fn();
    }
    function flush(force) {
        if (busy) return Promise.resolve(0);
        busy = true; auth = false;
        var n = 0;
        return Promise.resolve(alone(function () {
            return mine().then(function (list) {
                // 古いものから順に送る。1件つまずいたら、順番が入れ替わらないようそこで止める
                return list.reduce(function (p, x) {
                    return p.then(function (go) {
                        if (!go || x.state === 'reject') return go;
                        if (Date.now() - x.at > cfg.ttl * 36e5) { x.state = 'reject'; x.reason = '預かり期限（' + cfg.ttl + '時間）を過ぎました'; return put(x).then(function () { fire('failed', x); return true; }); }
                        if (!force && x.next > Date.now()) return false;
                        return send(x).then(function (r) {
                            if (r.result === 'ok') { n++; return del(x.id).then(function () { fire('sent', x, r); return true; }); }
                            if (r.result === 'reject') { x.state = 'reject'; x.reason = 'サーバの応答: ' + r.status; return put(x).then(function () { fire('failed', x, r); return true; }); }
                            x.tries++; x.next = Date.now() + backoff(x.tries) * 1000;
                            if (r.result === 'auth') auth = true;
                            return put(x).then(function () { return false; });
                        });
                    });
                }, Promise.resolve(true));
            });
        })).then(function () { busy = false; paint(); return n; }, function (e) { busy = false; console.error('SendLater:', e); paint(); return n; });
    }

    function fire(what, x, r) {
        var d = { id: x.id, label: x.label, status: r && r.status, reason: x.reason || '', form: x.form }, h = cfg['on' + what.charAt(0).toUpperCase() + what.slice(1)];
        if (h) h(d);
        document.dispatchEvent(new CustomEvent('sendlater:' + what, { detail: d }));
    }
    function say(form, text, state) {
        var n = form && form.querySelector('[data-sendlater-message]') || document.querySelector('[data-sendlater-message]');
        if (n) { n.textContent = text; n.setAttribute('data-state', state); n.setAttribute('role', 'status'); }
    }

    // ---------- 画面の表示。<span data-sendlater-count></span> と <ul data-sendlater-list></ul>
    function paint() {
        return mine().then(function (l) {
            each('[data-sendlater-count]', function (n) { n.textContent = l.length; n.setAttribute('data-empty', String(!l.length)); });
            each('[data-sendlater-show]', function (n) { n.hidden = !l.length; });
            each('[data-sendlater-auth]', function (n) { n.hidden = !auth; if (auth && !n.textContent.trim()) n.textContent = cfg.auth; });
            each('[data-sendlater-list]', function (u) {
                u.textContent = '';
                l.forEach(function (x) {
                    var li = document.createElement('li'), s = document.createElement('span'), d = new Date(x.at), b;
                    s.textContent = d.getHours() + ':' + ('0' + d.getMinutes()).slice(-2) + ' ' + x.label + (x.state === 'reject' ? '（' + x.reason + '）' : '（送信待ち）'); li.appendChild(s); li.setAttribute('data-state', x.state);
                    if (x.state === 'reject') { b = btn('もう一度送る', function () { x.state = 'wait'; x.at = Math.max(x.at, Date.now() - cfg.ttl * 36e5 + 36e5); x.next = 0; put(x).then(function () { flush(true); }); }); li.appendChild(b); }
                    li.appendChild(btn('消す', function () { if (window.confirm('「' + x.label + '」を送らずに消しますか？')) del(x.id).then(paint); }));
                    u.appendChild(li);
                });
            });
            return l;
        });
    }
    function btn(t, f) { var b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.addEventListener('click', f); return b; }
    function each(s, f) { Array.prototype.forEach.call(document.querySelectorAll(s), f); }

    // ---------- フォームの送信を受け取る
    var seq = 0;
    function take(form, submitter) {
        var fields = [], fd = new FormData(form), multi = /multipart/i.test(form.enctype), pw = form.querySelector('input[type=password]');
        if (pw) throw new Error('SendLater: パスワード欄のあるフォームには使えません');
        fd.forEach(function (v, k) { if (v instanceof File) { if (multi && (v.name || v.size)) fields.push([k, v, v.name]); else if (!multi) fields.push([k, v.name]); } else fields.push([k, v]); });
        if (submitter && submitter.name) fields.push([submitter.name, submitter.value]);
        var name = form.getAttribute('data-sendlater-label'), m = name && name.replace(/\{([^}]+)\}/g, function (_, k) { return fd.get(k) || ''; });
        return { id: uid(), n: ++seq, at: Date.now(), next: 0, tries: 0, state: 'wait', user: String(cfg.user), url: (submitter && submitter.getAttribute('formaction') && submitter.formAction) || form.action, multipart: multi, fields: fields, label: (m || document.title).trim(), form: form.getAttribute('data-sendlater') || form.id || '' };
    }
    function submit(form, submitter) {
        var x = take(form, submitter);
        form.setAttribute('aria-busy', 'true');
        // 先に端末へ書いてから送る。送信の途中で画面が閉じても、なくならない
        return put(x).then(function () { return mine(); }).then(function (l) {
            var ahead = l.some(function (y) { return y.id !== x.id && y.state === 'wait'; });
            return ahead ? flush(true).then(function () { return mine().then(function (r) { r = r.filter(function (y) { return y.id === x.id; })[0]; return r ? (r.state === 'reject' ? 'reject' : 'wait') : 'ok'; }); }) : first(x, form);
        }).then(function (r) {
            form.removeAttribute('aria-busy'); paint();
            if (r === 'ok') { say(form, cfg.sent, 'sent'); if (!form.hasAttribute('data-sendlater-keep')) form.reset(); }
            else if (r === 'reject') say(form, cfg.failed, 'failed');
            else { say(form, auth ? cfg.auth : cfg.saved, 'saved'); fire('saved', x); if (!form.hasAttribute('data-sendlater-keep')) form.reset(); }
            return r;
        }, function (e) {
            // 端末に書けないとき（容量不足・プライベートモードなど）は、預からずにふつうの送信に任せる
            form.removeAttribute('aria-busy'); console.error('SendLater:', e);
            window.HTMLFormElement.prototype.submit.call(form); return 'native';
        });
    }
    function first(x, form) {
        return send(x).then(function (r) {
            if (r.result === 'ok') return del(x.id).then(function () { auth = false; fire('sent', x, r); var to = form.getAttribute('data-sendlater-next'); if (to) window.location.assign(to); return 'ok'; });
            if (r.result === 'reject') return del(x.id).then(function () { x.reason = 'サーバの応答: ' + r.status; fire('failed', x, r); return 'reject'; });      // 画面に入力が残っているので、直して送り直せる
            auth = r.result === 'auth'; x.tries = 1; x.next = Date.now() + backoff(1) * 1000; return put(x).then(function () { return 'wait'; });
        });
    }
    document.addEventListener('submit', function (e) {
        var f = e.target;
        if (!f.hasAttribute('data-sendlater') || e.defaultPrevented) return;
        if (f.getAttribute('aria-busy') === 'true') { e.preventDefault(); return; }
        if (f.method !== 'post') { console.error('SendLater: method="post" のフォームで使ってください', f); return; }
        e.preventDefault();
        try { submit(f, e.submitter); } catch (err) { console.error(err.message); window.HTMLFormElement.prototype.submit.call(f); }
    });
    window.addEventListener('online', function () { flush(true); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(false); });
    function start() { paint(); flush(false); setInterval(function () { if (!document.hidden) flush(false); }, cfg.interval * 1000); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

    extend(api, { config: cfg, flush: function () { return flush(true); }, list: mine, submit: submit, clear: function (user) { return all().then(function (l) { return Promise.all(l.filter(function (x) { return user == null || x.user === String(user); }).map(function (x) { return del(x.id); })); }).then(paint); } });
    return api;
});
