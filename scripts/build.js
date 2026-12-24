// sendlater.js から圧縮版 sendlater.min.js を作り、GitHub Pages 用に docs/ へ写す。
// 使い方: npm install のあと npm run build
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { minify } = require('terser');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const write = (f, s) => fs.writeFileSync(path.join(root, f), s);

(async () => {
    const { version } = JSON.parse(read('package.json'));
    const src = read('sendlater.js');
    if (!src.includes(`SendLater v${version} `) || !src.includes(`VERSION = '${version}'`)) {
        throw new Error(`sendlater.js の版の番号が package.json（${version}）と合っていません`);
    }
    const out = await minify(src, { compress: true, mangle: true, format: { comments: false } });
    const min = `/*! SendLater v${version} | (c) 2026 monou-jp (https://monou.jp) | BSD-3-Clause */\n${out.code}\n`;
    write('sendlater.min.js', min);
    write('docs/sendlater.js', src);
    write('docs/sendlater.min.js', min);
    console.log(`sendlater.min.js ${Buffer.byteLength(min)} bytes`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
