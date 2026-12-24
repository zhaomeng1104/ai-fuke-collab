#!/usr/bin/env node
// 发布门禁：GitHub 发布清单经验落地。任一失败 exit 1，不许打包交付。
const fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..');let fail=0;
const ok=(n,c,d='')=>{console.log((c?'PASS ':'FAIL ')+n+(d?' '+d:''));if(!c)fail++};
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
ok('version present',/^\d+\.\d+\.\d+$/.test(pkg.version),pkg.version);
for(const f of ['src/main.js','src/renderer/app.js','RELEASE_CHECKLIST.md','e2e/selfcheck.mjs'])
  ok('exists '+f,fs.existsSync(path.join(root,f)));
// 版本串一致：renderer/main 中出现的 7.15.x 必须等于 package version（历史注释除外需人工分诊）
let bad=[];
for(const f of ['src/main.js','src/renderer/app.js']){
  const s=fs.readFileSync(path.join(root,f),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
  for(const m of s.matchAll(/7\.15\.(\d+)/g)) if('7.15.'+m[1]!==pkg.version) bad.push(f+':'+m[0]);
}
ok('version strings match package',bad.length===0,bad.slice(0,5).join(','));
// 密钥扫描（源码）
let secrets=[];
for(const f of ['src/main.js','src/renderer/app.js','package.json']){
  const s=fs.readFileSync(path.join(root,f),'utf8');
  if(/sk-[A-Za-z0-9]{20,}/.test(s)) secrets.push(f);
}
ok('no secret literals',secrets.length===0,secrets.join(','));
const tests=fs.readdirSync(path.join(root,'test')).filter(f=>f.endsWith('.test.js'));
ok('tests present',tests.length>50,tests.length+' tests');
console.log(fail?`GATE FAIL ${fail}`:'GATE PASS');process.exit(fail?1:0);
