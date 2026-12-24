'use strict';
/* 可复现 asar 构建：输入=package.json+src/ 全量，工具 @electron/asar。
   用法：node tools/build-asar.js [输出路径]。打印输入文件清单 SHA256 与 asar SHA256。
   工具版本见 node_modules/@electron/asar/package.json，Node 版本打印在日志。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const asar = require('@electron/asar');
const root = path.join(__dirname, '..');
const out = process.argv[2] || path.join(root, 'app.asar');
const stage = fs.mkdtempSync(path.join(require('os').tmpdir(), 'asar-stage-'));
fs.copyFileSync(path.join(root, 'package.json'), path.join(stage, 'package.json'));
fs.cpSync(path.join(root, 'src'), path.join(stage, 'src'), { recursive: true });
function walk(d, acc) {
  for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}
console.log('node ' + process.version);
try { console.log('@electron/asar ' + require('@electron/asar/package.json').version); } catch { console.log('@electron/asar version unknown'); }
for (const f of walk(stage, [])) {
  const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  console.log(h + '  ' + path.relative(stage, f) + '  ' + fs.statSync(f).size);
}
asar.createPackage(stage, out).then(() => {
  const buf = fs.readFileSync(out);
  console.log('asar ' + out + ' bytes=' + buf.length +
    ' sha256=' + crypto.createHash('sha256').update(buf).digest('hex'));
  fs.rmSync(stage, { recursive: true, force: true });
}).catch((e) => { console.error(e); process.exit(1); });
