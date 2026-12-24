const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'src/renderer/app.js'),'utf8');
const main=fs.readFileSync(path.join(root,'src/main.js'),'utf8');
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
let n=0; const ok=(c,m)=>{assert(c,m);n++;};
// 1 首次打开隐藏取消，已选后可见（与✕同口径）
ok(/cancelBtn\.classList\.toggle\('hidden', !r11\.line\)/.test(app),'cancel hidden toggle');
ok(/closeBtn\.classList\.toggle\('hidden', !r11\.line\)/.test(app),'close hidden toggle');
// 2 启动日志动态版本，无硬编码旧版号
ok(!/slog\('v7\.15\.19/.test(main),'no hardcoded slog version');
ok(main.includes("require('../package.json').version"),'dynamic version');
ok(!/APP_VERSION = '7\.15\.19'/.test(main),'APP_VERSION dynamic');
ok(pkg.version==='7.15.23','version 7.15.23');
console.log('v71523-round62 '+n+' assertions passed');
