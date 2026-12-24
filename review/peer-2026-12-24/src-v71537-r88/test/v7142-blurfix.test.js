const fs=require('fs');const s=fs.readFileSync('src/media.js','utf8');const p=fs.readFileSync('src/pipeline.js','utf8');
let n=0;const ok=(c,m)=>{if(!c)throw new Error(m);n++};
ok(s.includes("reason: 'no-mask'")&&s.includes('detectTextMaskSample'),'no-mask skip after detect');
ok(s.includes("'%06d.png'")&&s.includes('toPNG()'),'png frames');
ok(!s.includes('toJPEG(92)'),'no jpeg intermediate');
ok(s.includes('assemblePlanned')&&s.includes('fs.copyFileSync(takes[0], outPath)'),'single direct copy');
ok(p.includes('已保留原画质不重编码'),'note');
ok(!/'-crf', ?'(16|18|20)'/.test(s),'crf14 all encode paths'); // crf14 all
console.log('v7142-blurfix',n,'pass');
