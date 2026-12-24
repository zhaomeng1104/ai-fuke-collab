/* v7.13 全功能落地自检：mock/合成视频，不花钱 */
const assert=require('assert');const fs=require('fs');const os=require('os');const path=require('path');
const {execFileSync}=require('child_process');
const cy=require('../src/cangyuan'),mx=require('../src/manxiaobai'),media=require('../src/media');
const {orderRefImages}=require('../src/pipeline');
let pass=0,fail=0;async function t(n,f){try{await f();pass++;console.log('ok -',n)}catch(e){fail++;console.log('FAIL -',n,e.message)}}
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
(async()=>{
 await t('场景多图全带顺序',()=>{assert.deepStrictEqual(orderRefImages(['p1','p2'],['r1'],['s1','s2'],9),['p1','p2','r1','s1','s2'])});
 await t('沧元参考音频字段',()=>{const b=cy.buildBody({modelKey:'cangyuan-muse2',prompt:'x',seconds:30,imageUrls:['i'],videoUrls:['v'],audioUrls:['a']});assert.deepStrictEqual(b.reference_audios,['a'])});
 await t('漫小白参考音频media',()=>{const b=mx.buildBody({modelKey:'manxiaobai-mini',prompt:'x',seconds:15,imageUrls:['i'],videoUrls:['v'],audioUrls:['a']});assert.ok(b.media.some(m=>m.role==='reference_audio'&&m.url==='a'))});
 await t('框架多条/真拆解静态',()=>{const m=read('src/main.js');assert.ok(m.includes('copyIdx < frameTotal'));assert.ok(m.includes('decomposeTemplate'));assert.ok(m.includes('frameDecompNote'))});
 await t('反推真分镜静态',()=>{const m=read('src/main.js');assert.ok(m.includes('describeFrame(base1'));assert.ok(!m.includes('钩子（开头 3 秒抓人）'))});
 await t('管理搜索导出批量静态',()=>{const a=read('src/renderer/app.js'),h=read('src/renderer/index.html');assert.ok(a.includes('vmSearch')&&a.includes('downloadTasksBatch')&&a.includes('exportCsv'));assert.ok(h.includes('vmKindFilter'))});
 await t('角色多图静态',()=>{assert.ok(read('src/renderer/app.js').includes('roleList: (st.persons'));assert.ok(read('src/main.js').includes('ref_role_'))});
 await t('开关后处理静态',()=>{const p=read('src/pipeline.js');assert.ok(p.includes('postProcessSwitches')&&p.includes('muxOriginalAudio')&&p.includes("modes.push('subtitle')")&&p.includes('removeTextInpaintMulti'))});
 await t('合成视频反推分镜+画质不降档+回贴原声',async()=>{
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v713-'));const ff=media.resolveFfmpeg();
   const src=path.join(dir,'src.mp4');
   execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=red:s=360x640:r=30:d=2','-f','lavfi','-i','color=blue:s=360x640:r=30:d=2','-f','lavfi','-i','sine=frequency=440:d=4','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',src]);
   const rev=await media.reverseAnalyze(src,path.join(dir,'rev'));
   assert.ok(rev.shots.length>=2,'shots='+rev.shots.length);
   const enh=path.join(dir,'enh.mp4');await media.enhanceVideo(src,enh,'720P',30);
   const ei=await media.probeVideo(enh);assert.ok(ei.height>=720);
   const big=path.join(dir,'big.mp4');
   execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=green:s=720x1280:r=30:d=1','-c:v','libx264','-pix_fmt','yuv420p',big]);
   const enh2=path.join(dir,'enh2.mp4');await media.enhanceVideo(big,enh2,'720P',30);
   assert.strictEqual((await media.probeVideo(enh2)).height,1280);
   const mux=path.join(dir,'mux.mp4');await media.muxOriginalAudio(big,src,mux);
   assert.ok((await media.probeVideo(mux)).hasAudio);
 });
 console.log(pass+' pass, '+fail+' fail');process.exit(fail?1:0);
})();
