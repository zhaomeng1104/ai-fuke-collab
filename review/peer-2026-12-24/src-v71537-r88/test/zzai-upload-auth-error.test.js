'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zzai = require('../src/zzai');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

// 2026-12-22: Cangyuan line uploads refs via zzai; generic 401 made user
// rotate the wrong platform key. Error must name zzai and the right box.
const msg401 = zzai.uploadErrorMessage(401, 'ref_prod_1.jpg', '{"detail":"invalid or disabled API token"}', 'sk-secret-value');
ok(msg401.includes('zzai 上传通道拒绝'), '401 names zzai upload channel');
ok(msg401.includes('不是沧元/漫小白密钥'), '401 says not generation-platform key');
ok(msg401.includes('不是看总余额的系统访问令牌'), '401 distinguishes system token');
ok(msg401.includes('配置上方 zzai 密钥框'), '401 points to correct config box');
ok(!msg401.includes('sk-secret-value'), '401 message never echoes key');
const msg403 = zzai.uploadErrorMessage(403, 'a.mp4', 'forbidden', 'sk-x');
ok(msg403.includes('zzai') && msg403.includes('HTTP 403'), '403 same guidance');
const msg500 = zzai.uploadErrorMessage(500, 'a.jpg', 'boom', 'sk-x');
ok(msg500.startsWith('zzai 上传失败') && !msg500.includes('密钥无效'), '500 does not blame key');

// Window/tray icon must ship inside src/** (package.json files); ../build
// is outside the packaged app, so v7.15.19 window icon fell back to default.
const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
ok(!main.includes("'..', 'build', 'icon.png'"), 'main no longer points outside package for icon');
ok((main.match(/assets', 'app-icon\.png'/g) || []).length === 2, 'window + tray fallback use packaged icon');
const shipped = fs.readFileSync(path.join(__dirname, '..', 'src/assets/app-icon.png'));
const source = fs.readFileSync(path.join(__dirname, '..', 'build/icon.png'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
ok(sha(shipped) === sha(source), 'packaged app-icon.png identical to build/icon.png');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
ok(pkg.build.files.includes('src/**/*'), 'src assets included by package files');

console.log('zzai-upload-auth-error: ' + n + ' assertions passed');
