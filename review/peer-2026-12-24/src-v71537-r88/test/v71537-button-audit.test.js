const fs=require('fs'),assert=require('assert');
const app=fs.readFileSync('src/renderer/app.js','utf8'),html=fs.readFileSync('src/renderer/index.html','utf8'),main=fs.readFileSync('src/main.js','utf8'),pre=fs.readFileSync('src/preload.js','utf8');
// F1/F3 drop binding+drag
assert(app.includes("label.drop[for=\"' + triggerId + '\"]"),'drop sibling bind');
assert(app.includes("addEventListener('drop'"),'drag drop');
// F2 whitelist
for(const h of ['ai.cangyuansuanli.cn','api.manxiaobai.online','ckb.ai5522.com'])assert(main.includes(h),h);
// F4 batch
assert(app.includes('downloadTasksBatch(ids)'),'batch dl');
assert(!app.includes("toast('已批量下载 ' + ids.length"),'no fake batch toast');
// F5 fields
assert(!app.includes("r.count + ' 个文件"),'enh count');
assert(app.includes('r.outputDir || r.path'),'outdir field');
// F6
assert(html.includes('output-dir-path'),'outdir display');
// IPC alignment
const api=new Set([...app.matchAll(/window\.api\.(\w+)/g)].map(m=>m[1]));
const chans=new Set([...pre.matchAll(/invoke\('([^']+)'/g)].map(m=>m[1]));
const handlers=new Set([...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map(m=>m[1]));
for(const c of chans)assert(handlers.has(c),'handler '+c);
console.log('v71537 button-audit ok api='+api.size+' channels='+chans.size);
