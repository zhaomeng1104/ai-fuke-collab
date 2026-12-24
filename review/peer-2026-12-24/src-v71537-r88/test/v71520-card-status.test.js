'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { isCardComplete } = require('../src/auto-reconcile');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
// platform executing 79%: running / waiting+remote -> no download even if path preset
ok(isCardComplete({ status: 'running', outputPath: '/x.mp4', outputExists: true, hasRemoteTask: true }) === false, 'running 79% no download');
ok(isCardComplete({ status: 'waiting', outputPath: '/x.mp4', outputExists: true, hasRemoteTask: true }) === false, 'waiting+remote (platform pending) no download');
ok(isCardComplete({ status: 'failed', outputPath: '/x.mp4', outputExists: true, hasRemoteTask: true }) === false, 'failed+remote no download');
// completed + landed + verified -> download
ok(isCardComplete({ status: 'done', outputPath: '/x.mp4', outputExists: true, hasRemoteTask: true }) === true, 'done+exists download');
ok(isCardComplete({ status: 'done', outputPath: '/x.mp4', outputExists: true }) === true, 'done local download');
// unknown status/existence -> never report complete
ok(isCardComplete({ status: 'done', outputPath: '/x.mp4' }) === false, 'outputExists unknown no download');
ok(isCardComplete({ status: 'done', outputPath: '/x.mp4', outputExists: false }) === false, 'file missing no download');
ok(isCardComplete({ outputPath: '/x.mp4', outputExists: true, hasRemoteTask: true }) === false, 'status unknown+remote no download');
ok(isCardComplete(null) === false, 'null no download');
ok(isCardComplete({ status: 'done', outputExists: true }) === false, 'no path no download');
// local adopted final: waiting, no remote, file verified -> download (Dec19 case kept)
ok(isCardComplete({ status: 'waiting', outputPath: '/x.mp4', outputExists: true, hasRemoteTask: false }) === true, 'local adopted final download');
// renderer both card sites use same predicate, old loose predicate gone
const r = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app.js'), 'utf8');
ok((r.match(/outputExists === true && t\.status !== 'running'/g) || []).length === 2, 'both card sites strict predicate');
ok(!r.includes("var hasOutput = !!(t.outputPath && t.outputExists !== false)"), 'loose predicate removed');
console.log('v71520-card-status: ' + n + ' assertions passed');
