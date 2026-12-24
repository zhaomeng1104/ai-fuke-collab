'use strict';
/* 全量测试 runner：逐个 test/*.test.js 子进程跑，输出 results JSON。
   用法: node tools/run-suite.js <rootDir> <outJson> [timeoutSec] */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process'),
  crypto = require('crypto');
const root = path.resolve(process.argv[2] || '.');
const out = process.argv[3] || 'results.json';
const timeoutSec = Number(process.argv[4] || 25);
const files = fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.js')).sort();
const results = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(root, 'test', f)],
    { cwd: root, timeout: timeoutSec * 1000, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const stdout = String(r.stdout || ''), stderr = String(r.stderr || '');
  results.push({ test: f, exitCode: r.status, signal: r.signal || null,
    pass: r.status === 0, ms: Date.now() - t0,
    tail: (stdout + stderr).trim().split('\n').slice(-3).join('\n').slice(0, 500) });
  console.log((r.status === 0 ? 'PASS ' : 'FAIL ') + f);
}
const summary = { root, node: process.version, timeoutSec,
  total: results.length, pass: results.filter((x) => x.pass).length,
  fail: results.filter((x) => !x.pass).length, results };
summary.sha256 = crypto.createHash('sha256')
  .update(JSON.stringify(results.map((x) => [x.test, x.pass, x.exitCode]))).digest('hex');
fs.writeFileSync(out, JSON.stringify(summary, null, 1));
console.log(`total=${summary.total} pass=${summary.pass} fail=${summary.fail} sha256=${summary.sha256}`);
