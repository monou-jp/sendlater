// 公開前の点検: 版の番号がそろっているか、docs/ の写しが最新か
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { version } = JSON.parse(read('package.json'));

test('版の番号がすべての場所でそろっている', () => {
    assert.match(read('sendlater.js'), new RegExp(`SendLater v${version} `));
    assert.match(read('sendlater.js'), new RegExp(`VERSION = '${version}'`));
    assert.match(read('sendlater.min.js'), new RegExp(`^/\\*! SendLater v${version} `));
    assert.equal(require('../sendlater.js').version, version);
    assert.match(read('CHANGELOG.md'), new RegExp(`^## \\[${version}\\]`, 'm'));
    for (const f of ['README.md', 'docs/index.html']) {
        const cdn = read(f).match(/sendlater@[\d.]+/g) || [];
        assert.ok(cdn.length > 0, f);
        cdn.forEach(s => assert.equal(s, `sendlater@${version}`, f));
    }
});

test('docs/ の写しが本体と同じ（npm run build で作り直す）', () => {
    assert.equal(read('docs/sendlater.js'), read('sendlater.js'));
    assert.equal(read('docs/sendlater.min.js'), read('sendlater.min.js'));
});
