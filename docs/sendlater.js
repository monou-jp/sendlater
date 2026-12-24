/*!
 * SendLater v1.1.0 - 電波が切れても入力を預かり、つながったら送るライブラリ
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
    var VERSION = '1.1.0';
    function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    function extend(to, from) { for (var k in from) if (has(from, k) && from[k] != null) to[k] = from[k]; return to; }
    // '{ttl}時間' のような文の {名前} を値で埋める
    function fmt(s, v) { return String(s).replace(/\{(\w+)\}/g, function (m, k) { return has(v, k) ? v[k] : m; }); }

    var DEFAULTS = {
        user: '',                 // 共有端末では利用者IDを渡し、人ごとに分ける
        ttl: 72,                  // 送れないまま預かっておく時間（時間）
        timeout: 20,              // 1回の送信を待つ秒数
        interval: 30,             // つながっているとき、何秒おきに送り直すか
        tokenUrl: '',             // CSRF トークンを取り直す URL（本文がトークンそのもの）
        tokenField: '_csrf',
        login: /\/login\b/,       // 送信先がこの URL に転送されたら、ログイン切れとみなす
        persist: false,           // 預かったとき、ブラウザに「消さないで」と頼む（navigator.storage.persist）
        saved: '電波が届かないため、この端末に預かりました。つながったら自動で送ります。',
        sent: '送信しました。', failed: '受け付けられませんでした。内容を確認してください。', auth: 'ログインが切れています。ログインし直すと送信します。',
        waiting: '送信待ち', expired: '預かり期限（{ttl}時間）を過ぎました', rejected: 'サーバの応答: {status}',
        retryButton: 'もう一度送る', removeButton: '消す', confirmRemove: '「{label}」を送らずに消しますか？',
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

    var cfg = extend(extend({}, DEFAULTS), window.SENDLATER_CONFIG || {}), DB = 'sendlater', dbp = null, running = null, bypass = null, asked = false;
    function uid() { return window.crypto.randomUUID ? window.crypto.randomUUID() : Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
    function log(e) { if (window.console) window.console.error('SendLater:', e); }
    // 送信中の印。この時刻までは、ほかの処理やタブが同じものを送らない（画面が閉じても、過ぎれば送り直せる）
    function lease() { return Date.now() + (cfg.timeout + 5) * 1000; }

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
    function find(id) { return mine().then(function (l) { return l.filter(function (x) { return x.id === id; })[0]; }); }
    // 預かったときに一度だけ、ブラウザが容量不足で勝手に消さないよう頼む
    function keep() {
        var s = window.navigator.storage;
        if (!cfg.persist || asked || !s || !s.persist) return;
        asked = true;
        Promise.resolve(s.persisted ? s.persisted() : false).then(function (p) { return p || s.persist(); }).catch(log);
    }

    // ---------- 1件を送る
    function body(x) {
        var f = x.multipart ? new window.FormData() : new window.URLSearchParams();
        x.fields.forEach(function (p) { if (p[1] instanceof window.Blob) f.append(p[0], p[1], p[2]); else f.append(p[0], p[1]); });
        return f;
    }
    function send(x) {
        var c = new window.AbortController(), t = setTimeout(function () { c.abort(); }, cfg.timeout * 1000), pre = Promise.resolve();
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
    // 送れなかった1件に、次に送る時刻と、ログイン切れかどうかを書く
    function later(x, r) { x.lease = 0; x.tries++; x.next = Date.now() + backoff(x.tries) * 1000; x.auth = r.result === 'auth'; return put(x); }
    function refuse(x, r) { x.lease = 0; x.auth = false; x.state = 'reject'; x.reason = fmt(cfg.rejected, { status: r.status }); }

    // 複数のタブが同時に送らないようにする
    function alone(fn) {
        if (window.navigator.locks) return window.navigator.locks.request('sendlater', { ifAvailable: true }, function (l) { return l ? fn() : null; });
        return fn();
    }
    // wait: ほかの送信が進んでいるとき、終わるのを待ってから送る
    function flush(force, wait) {
        if (running) return wait ? running.then(function () { return flush(force, true); }) : Promise.resolve(0);
        var n = 0;
        running = Promise.resolve(alone(function () {
            return mine().then(function (list) {
                // 古いものから順に送る。1件つまずいたら、順番が入れ替わらないようそこで止める
                return list.reduce(function (p, x) {
                    return p.then(function (go) {
                        if (!go || x.state === 'reject') return go;
                        if (Date.now() - (x.since || x.at) > cfg.ttl * 36e5) { x.state = 'reject'; x.auth = false; x.reason = fmt(cfg.expired, { ttl: cfg.ttl }); return put(x).then(function () { fire('failed', x); return true; }); }
                        if (x.lease > Date.now()) return false;                 // 別の処理が送っている最中
                        if (!force && x.next > Date.now()) return false;
                        x.lease = lease();
                        return put(x).then(function () { return send(x); }).then(function (r) {
                            if (r.result === 'ok') { n++; return del(x.id).then(function () { fire('sent', x, r); return true; }); }
                            if (r.result === 'reject') { refuse(x, r); return put(x).then(function () { fire('failed', x, r); return true; }); }
                            return later(x, r).then(function () { return false; });
                        });
                    });
                }, Promise.resolve(true));
            });
        })).catch(log).then(function () { running = null; return paint().catch(log); }).then(function () { return n; });
        return running;
    }

    function fire(what, x, r) {
        var d = { id: x.id, label: x.label, status: r && r.status, reason: x.reason || '', form: x.form }, h = cfg['on' + what.charAt(0).toUpperCase() + what.slice(1)];
        try { if (h) h(d); } catch (e) { log(e); }                 // 利用側の処理の誤りで、送信の流れを止めない
        document.dispatchEvent(new window.CustomEvent('sendlater:' + what, { detail: d }));
    }
    function say(form, text, state) {
        var n = form && form.querySelector('[data-sendlater-message]') || document.querySelector('[data-sendlater-message]');
        if (n) { n.textContent = text; n.setAttribute('data-state', state); n.setAttribute('role', 'status'); }
    }

    // ---------- 画面の表示。<span data-sendlater-count></span> と <ul data-sendlater-list></ul>
    function when(t) {
        var d = new Date(t), now = new Date(), hm = d.getHours() + ':' + ('0' + d.getMinutes()).slice(-2);
        return d.toDateString() === now.toDateString() ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
    }
    function paint() {
        return mine().then(function (l) {
            var auth = l.some(function (x) { return x.auth && x.state !== 'reject'; });
            each('[data-sendlater-count]', function (n) { n.textContent = l.length; n.setAttribute('data-empty', String(!l.length)); });
            each('[data-sendlater-show]', function (n) { n.hidden = !l.length; });
            each('[data-sendlater-auth]', function (n) { n.hidden = !auth; if (auth && !n.textContent.trim()) n.textContent = cfg.auth; });
            each('[data-sendlater-list]', function (u) {
                u.textContent = '';
                l.forEach(function (x) {
                    var li = document.createElement('li'), s = document.createElement('span');
                    s.textContent = when(x.at) + ' ' + x.label + '（' + (x.state === 'reject' ? x.reason : cfg.waiting) + '）'; li.appendChild(s); li.setAttribute('data-state', x.state);
                    if (x.state === 'reject') li.appendChild(btn(cfg.retryButton, function () { retry(x.id); }));
                    li.appendChild(btn(cfg.removeButton, function () { if (window.confirm(fmt(cfg.confirmRemove, { label: x.label }))) remove(x.id); }));
                    u.appendChild(li);
                });
            });
            document.dispatchEvent(new window.CustomEvent('sendlater:change', { detail: { count: l.length, auth: auth } }));
            return l;
        });
    }
    function btn(t, f) { var b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.addEventListener('click', f); return b; }
    function each(s, f) { Array.prototype.forEach.call(document.querySelectorAll(s), f); }
    // 止まった1件を、期限を数え直して送り直す
    function retry(id) {
        return find(id).then(function (x) {
            if (!x) return 0;
            x.state = 'wait'; x.reason = ''; x.next = 0; x.lease = 0; x.since = Date.now();
            return put(x).then(function () { return flush(true, true); });
        });
    }
    function remove(id) { return del(id).then(paint); }

    // ---------- フォームの送信を受け取る
    var seq = 0;
    function take(form, submitter) {
        var fields = [], fd = new window.FormData(form), multi = /multipart/i.test(form.enctype);
        if (form.querySelector('input[type=password]')) throw new Error('SendLater: パスワード欄のあるフォームには使えません');
        fd.forEach(function (v, k) { if (v instanceof window.File) { if (multi && (v.name || v.size)) fields.push([k, v, v.name]); else if (!multi) fields.push([k, v.name]); } else fields.push([k, v]); });
        if (submitter && submitter.name) fields.push([submitter.name, submitter.value]);
        var name = form.getAttribute('data-sendlater-label'), m = name && name.replace(/\{([^}]+)\}/g, function (_, k) { var v = fd.get(k); return v == null ? '' : v instanceof window.File ? v.name : v; });
        return { id: uid(), n: ++seq, at: Date.now(), next: 0, tries: 0, lease: 0, state: 'wait', user: String(cfg.user), url: (submitter && submitter.getAttribute('formaction') && submitter.formAction) || form.action, multipart: multi, fields: fields, label: (m || document.title).trim(), form: form.getAttribute('data-sendlater') || form.id || '' };
    }
    function submit(form, submitter) {
        var x = take(form, submitter);
        x.lease = lease();                                      // 送り終わるまで、ほかの処理に送らせない
        form.setAttribute('aria-busy', 'true');
        // 先に端末へ書いてから送る。送信の途中で画面が閉じても、なくならない
        return put(x).then(function () {
            return route(x).then(function (r) { return done(form, x, r); }, function (e) { form.removeAttribute('aria-busy'); log(e); paint().catch(log); return 'wait'; });
        }, function (e) {
            // 端末に書けないとき（容量不足・プライベートモードなど）は、預からずにふつうの送信に任せる
            form.removeAttribute('aria-busy'); log(e); native(form, submitter); return 'native';
        });
    }
    function route(x) {
        return mine().then(function (l) {
            if (!l.some(function (y) { return y.id !== x.id && y.state === 'wait'; })) return first(x);
            // 先に預かったものがあれば、順番を守ってその後ろに並べる
            x.lease = 0;
            return put(x).then(function () { return flush(true, true); }).then(function () { return find(x.id); }).then(function (y) {
                if (!y) return 'ok';
                if (y.state === 'reject') return del(y.id).then(function () { return 'reject'; });   // 画面に入力が残っているので、直して送り直せる
                return y.auth ? 'auth' : 'wait';
            });
        });
    }
    function first(x) {
        return send(x).then(function (r) {
            if (r.result === 'ok') return del(x.id).then(function () { fire('sent', x, r); return 'ok'; });
            if (r.result === 'reject') { refuse(x, r); return del(x.id).then(function () { fire('failed', x, r); return 'reject'; }); }   // 画面に入力が残っているので、直して送り直せる
            return later(x, r).then(function () { return r.result; });
        });
    }
    function done(form, x, r) {
        var reset = !form.hasAttribute('data-sendlater-keep'), to = form.getAttribute('data-sendlater-next');
        form.removeAttribute('aria-busy'); paint().catch(log);
        if (r === 'ok') { say(form, cfg.sent, 'sent'); if (reset) form.reset(); if (to) window.location.assign(to); return 'ok'; }
        if (r === 'reject') { say(form, cfg.failed, 'failed'); return 'reject'; }
        say(form, r === 'auth' ? cfg.auth : cfg.saved, 'saved'); fire('saved', x); keep(); if (reset) form.reset();
        return 'wait';
    }
    // SendLater を通さず、ブラウザのふつうの送信をする（押したボタンの名前と値も送る）
    function native(form, submitter) {
        bypass = form;
        try {
            if (form.requestSubmit) form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
            else window.HTMLFormElement.prototype.submit.call(form);
        } catch (e) { log(e); window.HTMLFormElement.prototype.submit.call(form); } finally { bypass = null; }
    }
    document.addEventListener('submit', function (e) {
        var f = e.target;
        if (f === bypass || !f.hasAttribute || !f.hasAttribute('data-sendlater') || e.defaultPrevented) return;
        if (f.getAttribute('aria-busy') === 'true') { e.preventDefault(); return; }
        if (f.method !== 'post') { log(['method="post" のフォームで使ってください', f]); return; }
        if (f.querySelector('input[type=password]')) { log(['パスワード欄のあるフォームには使えません', f]); return; }
        e.preventDefault();
        try { submit(f, e.submitter); } catch (err) { f.removeAttribute('aria-busy'); log(err); native(f, e.submitter); }
    });
    window.addEventListener('online', function () { flush(true); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(false); });
    // 開いた時点（ログインし直した直後など）は、待ち時間を待たずに送る
    function start() { paint().catch(log); flush(true); setInterval(function () { if (!document.hidden) flush(false); }, cfg.interval * 1000); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

    extend(api, {
        config: cfg, list: mine, submit: submit, retry: retry, remove: remove,
        flush: function () { return flush(true, true); },
        clear: function (user) { return all().then(function (l) { return Promise.all(l.filter(function (x) { return user == null || x.user === String(user); }).map(function (x) { return del(x.id); })); }).then(paint); }
    });
    return api;
});
