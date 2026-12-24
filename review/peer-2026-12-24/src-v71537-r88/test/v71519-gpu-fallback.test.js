'use strict';
const assert=require('assert');const fs=require('fs');const os=require('os');const path=require('path');
const g=require('../src/startup-guard');let n=0;const ok=(c,m)=>{assert.ok(c,m);n++;};
const crash={type:'GPU',reason:'crashed',exitCode:5};
// decision matrix: argv x timing x fallback
ok(g.gpuFallbackDecision(crash,['--enable-gpu'],1000,false)==='relaunch-fallback','enable+startup pre-show relaunch');
ok(g.gpuFallbackDecision(crash,['--enable-gpu'],10000,true)==='relaunch-fallback','enable+shown<=30s relaunch');
ok(g.gpuFallbackDecision(crash,['--enable-gpu'],30000,true)==='relaunch-fallback','boundary 30s relaunch');
ok(g.gpuFallbackDecision(crash,['--enable-gpu'],30001,true)==='degrade','stable >30s degrade no interrupt');
ok(g.gpuFallbackDecision(crash,['--enable-gpu'],60000,false)==='relaunch-fallback','never shown = still startup failure');
ok(g.gpuFallbackDecision(crash,[],1000,false)==='degrade','default launch never relaunch');
ok(g.gpuFallbackDecision(crash,['--enable-gpu','--gpu-auto-fallback'],1000,false)==='degrade','already fallback never again');
ok(g.gpuFallbackDecision(crash,['--gpu-auto-fallback'],1000,false)==='degrade','fallback alone degrade');
ok(g.gpuFallbackDecision({type:'GPU',reason:'clean-exit'},['--enable-gpu'],1000,false)==='ignore','clean exit ignore');
ok(g.gpuFallbackDecision({type:'Renderer',reason:'crashed'},['--enable-gpu'],1000,false)==='ignore','renderer ignore');
ok(g.gpuFallbackDecision(null,['--enable-gpu'],1000,false)==='ignore','null ignore');
// software render precedence
ok(g.shouldUseSoftwareRender(['--enable-gpu','--gpu-auto-fallback'])===true,'fallback wins over enable');
ok(g.shouldUseSoftwareRender(['--enable-gpu'])===false,'enable alone hardware');
ok(g.shouldUseSoftwareRender([])===true,'default software');
// buildFallbackArgs
assert.deepStrictEqual(g.buildFallbackArgs(['exe','--enable-gpu','--user-data-dir=C:\\x y','--remote-debugging-port=9222']),
  ['--user-data-dir=C:\\x y','--remote-debugging-port=9222','--gpu-auto-fallback']);n++;
assert.deepStrictEqual(g.buildFallbackArgs(['electron','.','--enable-gpu=1']),['.','--gpu-auto-fallback']);n++;
assert.deepStrictEqual(g.buildFallbackArgs(['exe','--gpu-auto-fallback']),['--gpu-auto-fallback']);n++;
// main wiring: exactly one relaunch, guarded, lock released, prompt
const main=fs.readFileSync(path.join(__dirname,'..','src/main.js'),'utf8');
ok((main.match(/app\.relaunch/g)||[]).length===1,'exactly one relaunch call site');
ok(main.includes('gpuFallbackDecision')&&main.includes('buildFallbackArgs'),'decision+args wired');
ok(main.includes('gpuFallbackStarted'),'once-only guard');
ok(main.includes('app.releaseSingleInstanceLock()'),'single-instance lock released before exit');
ok(main.includes('硬件加速启动失败，已自动切换软件渲染'),'fallback prompt');
ok(main.includes('mainWindowShown = true'),'window shown tracked');
const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
ok(pkg.version==='7.15.19'&&main.includes("APP_VERSION = '7.15.19'"),'version 7.15.19');
ok(pkg.devDependencies.electron==='37.10.3','electron pinned');
// saveTasks: JSDoc + arg ignored behavior (round33 trap)
const storeSrc=fs.readFileSync(path.join(__dirname,'..','src/store.js'),'utf8');
ok(storeSrc.includes('只写 this.tasks；任何入参都会被忽略'),'saveTasks JSDoc');
const {Store}=require('../src/store');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v71519-'));
const st=new Store(dir,dir,{});
st.tasks=[{id:'keep'}];st.saveTasks([{id:'arg-ignored'}]);
const raw=fs.readFileSync(path.join(dir,'tasks.json'),'utf8');
ok(raw.includes('keep')&&!raw.includes('arg-ignored'),'saveTasks ignores arg, writes this.tasks');
const st2=new Store(dir,dir,{});
ok(st2.tasks.length===1&&st2.tasks[0].id==='keep','read back persisted');
fs.rmSync(dir,{recursive:true,force:true});
console.log('v71519-gpu-fallback: '+n+' assertions passed');
