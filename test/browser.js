// テスト用の小さな「ブラウザ」。外部ライブラリを使わずに、SendLater が使う部分だけをまねる。
// IndexedDB・フォーム・fetch・イベントを Node.js の上で再現し、sendlater.js をそのまま読み込む。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));

// ---------- IndexedDB（保存のたびに複製し、非同期で完了する）
function fakeIndexedDB() {
    const rows = new Map();
    const idb = { rows, failPut: false };
    idb.open = () => {
        const req = {};
        setTimeout(() => {
            req.result = {
                transaction() {
                    const t = {};
                    t.objectStore = () => ({
                        put(x) {
                            const r = {};
                            setTimeout(() => {
                                if (idb.failPut) { t.error = new Error('QuotaExceededError'); return t.onerror && t.onerror(); }
                                rows.set(x.id, structuredClone(x)); r.result = x.id; t.oncomplete && t.oncomplete();
                            });
                            return r;
                        },
                        delete(id) { const r = {}; setTimeout(() => { rows.delete(id); t.oncomplete && t.oncomplete(); }); return r; },
                        getAll() { const r = {}; setTimeout(() => { r.result = [...rows.values()].map(x => structuredClone(x)); t.oncomplete && t.oncomplete(); }); return r; }
                    });
                    return t;
                }
            };
            req.onsuccess && req.onsuccess();
        });
        return req;
    };
    return idb;
}

// ---------- 画面の要素（属性セレクタと「タグ[属性=値]」だけ扱う）
class El {
    constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.doc = doc; this.attrs = {}; this.children = []; this._text = ''; this.hidden = false; this.listeners = {}; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children = []; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    click() { (this.listeners.click || []).forEach(f => f({ target: this })); }
    *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
    querySelectorAll(sel) { return [...this.walk()].filter(e => matches(e, sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function matches(e, sel) {
    const m = /^(\w*)(?:\[([\w-]+)(?:=([\w-]+))?\])?$/.exec(sel);
    if (!m) throw new Error('unsupported selector ' + sel);
    if (m[1] && e.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && !(m[2] in e.attrs || (m[2] === 'type' && e.type))) return false;
    if (m[3] && (e.attrs[m[2]] || e[m[2]]) !== m[3]) return false;
    return true;
}

function makeBrowser(config, opts = {}) {
    const listeners = {};
    const on = (t, f) => (listeners[t] = listeners[t] || []).push(f);
    const emit = ev => { (listeners[ev.type] || []).forEach(f => f(ev)); return ev; };
    const doc = new El('html');
    Object.assign(doc, {
        readyState: 'complete', title: 'テスト', hidden: false,
        createElement: t => new El(t, doc), addEventListener: on, dispatchEvent: emit
    });
    const idb = opts.idb || fakeIndexedDB();
    const b = {
        doc, idb, requests: [], native: [], assigned: [], events: [], persistCalls: 0,
        fetch: () => Promise.resolve(new Response('', { status: 200 }))
    };
    ['sent', 'saved', 'failed', 'change'].forEach(t => on('sendlater:' + t, e => b.events.push([t, e.detail])));
    class CustomEvent { constructor(type, o) { this.type = type; this.detail = o && o.detail; } }
    const win = {
        document: doc, indexedDB: idb, crypto: globalThis.crypto, console: opts.console || { error() {} },
        FormData: class extends FormData {
            constructor(form) { super(); if (form) form.fields.forEach(f => this.append(f.name, f.value)); }
        },
        URLSearchParams, Blob, File, AbortController, CustomEvent,
        navigator: { storage: { persisted: () => Promise.resolve(false), persist: () => { b.persistCalls++; return Promise.resolve(true); } } },
        location: { assign: u => b.assigned.push(u) },
        confirm: () => true,
        HTMLFormElement: { prototype: { submit() { b.native.push({ form: this, submitter: null }); } } },
        addEventListener: on,
        SENDLATER_CONFIG: config || {},
        fetch: (u, o) => { b.requests.push({ url: u, options: o }); return b.fetch(u, o); }
    };
    b.window = win;
    const code = fs.readFileSync(path.join(__dirname, '..', opts.file || 'sendlater.js'), 'utf8');
    const g = ['FormData', 'URLSearchParams', 'Blob', 'File', 'AbortController', 'CustomEvent'].reduce((o, k) => (o[k] = win[k], o), {});
    vm.runInNewContext(code, { window: win, setTimeout, clearTimeout, setInterval: () => 0, console: win.console, ...g });
    b.api = win.SendLater;

    // フォームを作る。fields: { 名前: 値 }
    b.form = (fields, attrs = {}) => {
        const f = new El('form', doc);
        Object.assign(f, { method: 'post', action: 'https://example.test/rounds', enctype: 'application/x-www-form-urlencoded', resets: 0, fields: [] });
        f.reset = () => { f.resets++; };
        f.requestSubmit = s => { const ev = b.submitEvent(f, s); if (!ev.defaultPrevented) b.native.push({ form: f, submitter: s || null }); };
        f.setAttribute('data-sendlater', 'rounds');
        for (const k in attrs) f.setAttribute(k, attrs[k]);
        for (const k in fields) { const i = new El('input', doc); i.name = k; i.value = fields[k]; f.fields.push(i); f.appendChild(i); }
        f.appendChild(new El('p', doc)).setAttribute('data-sendlater-message', '');
        doc.appendChild(f);
        return f;
    };
    b.button = (form, name, value) => { const s = new El('button', doc); Object.assign(s, { name, value, form }); form.appendChild(s); return s; };
    b.submitEvent = (form, submitter) => emit({ type: 'submit', target: form, submitter, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
    b.online = () => emit({ type: 'online' });
    b.rows = () => [...idb.rows.values()].sort((x, y) => x.at - y.at);
    b.message = form => form.querySelector('[data-sendlater-message]').textContent;
    b.add = (tag, attr) => { const e = doc.appendChild(new El(tag, doc)); e.setAttribute(attr, ''); return e; };
    return b;
}

const respond = status => () => Promise.resolve(new Response(null, { status }));
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
function deferred() { let resolve; const p = new Promise(r => { resolve = r; }); return { p, resolve }; }

module.exports = { makeBrowser, respond, offline, deferred, tick, fakeIndexedDB };
