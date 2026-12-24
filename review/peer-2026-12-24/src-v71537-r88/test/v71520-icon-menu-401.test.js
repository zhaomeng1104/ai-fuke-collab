'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zzai = require('../src/zzai');
const pipeline = require('../src/pipeline');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
const pipe = fs.readFileSync(path.join(__dirname, '..', 'src/pipeline.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

// version
ok(pkg.version === '7.15.20', 'version 7.15.20');
// menu: must setApplicationMenu(null), never autoHideMenuBar
ok(main.includes('Menu.setApplicationMenu(null)'), 'menu removed via setApplicationMenu(null)');
ok(!main.includes('autoHideMenuBar'), 'autoHideMenuBar not used (Alt must not pop English menu)');
// window icon packaged, tray untouched
ok(main.includes("icon: path.join(__dirname, 'assets', 'app-icon.png')"), 'window icon packaged app-icon.png');
ok(main.includes("'tray.png'"), 'tray icon unchanged');
ok(fs.existsSync(path.join(__dirname, '..', 'src/assets/app-icon.png')), 'app-icon.png exists in src/assets');
// 401/403 message retains status code for retry classification regex
const m401 = zzai.uploadErrorMessage(401, 'ref_prod_1.jpg', 'invalid', 'sk-x');
ok(m401.includes('HTTP 401'), '401 message retains status code');
ok(/401|403/.test(m401), 'retry regex can classify 401');
const m403 = zzai.uploadErrorMessage(403, 'a.mp4', 'forbidden', 'sk-x');
ok(m403.includes('HTTP 403'), '403 message retains status code');
// auth error detection + fail-fast, no soft degrade, no misleading wrapper
ok(pipeline.isAuthUploadError({ status: 401, message: 'x' }) === true, 'status401 auth');
ok(pipeline.isAuthUploadError({ status: 403, message: 'x' }) === true, 'status403 auth');
ok(pipeline.isAuthUploadError(new Error('zzai 上传通道拒绝：HTTP 401')) === true, 'message401 auth');
ok(pipeline.isAuthUploadError(new Error('HTTP 500 boom')) === false, '500 not auth');
ok(pipeline.isAuthUploadError(null) === false, 'null not auth');
ok((pipe.match(/if \(isAuthUploadError\(e\)\) throw e;/g) || []).length >= 2, 'both soft-degrade sites fail-fast on auth');
ok(!pipe.includes('读不到原片'), 'misleading wrapper removed');
ok(pipeline.isTransientError(new Error(m401)) === false, '401 never auto-retried');
console.log('v71520-icon-menu-401: ' + n + ' assertions passed');
