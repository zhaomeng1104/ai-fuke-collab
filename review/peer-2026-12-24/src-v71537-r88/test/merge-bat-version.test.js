'use strict';
// merge.bat 版本号断言：提示的 setup 版本必须等于 package.json 版本，
// 且全文只出现这一个版本号（防复制旧版 merge 漏改，如 v7.15.12 提示 7.15.11）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { buildMergeBat } = require('../tools/make-merge-bat');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
let n = 0;
function ok(cond, msg) { assert.ok(cond, msg); n++; }

const text = buildMergeBat(pkg.version, 25);
ok(text.includes('AI-fuke-' + pkg.version + '-setup.exe'), 'prompt names current setup');
const versions = text.match(/\d+\.\d+\.\d+/g) || [];
ok(versions.length === 1 && versions[0] === pkg.version, 'exactly one version, current');
ok(!/[^\x00-\x7F]/.test(text), 'pure ASCII');
ok(text.split('\r\n').length > 5 && !/(^|[^\r])\n/.test(text), 'CRLF only');
ok(text.includes('app.7z.part000') && text.includes('app.7z.part024'), 'parts 000-024');
ok(!text.includes('part025'), 'no extra part');

// 旧版本输入必须被断言拦下（生成器只认传入版本，调用方从 package.json 读）
assert.throws(() => buildMergeBat('7.15', 25)); n++;
assert.throws(() => buildMergeBat(pkg.version, 0)); n++;

console.log('merge-bat-version: ' + n + ' assertions passed, version=' + pkg.version);
