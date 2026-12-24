'use strict';
/* 储备工具适配层测试：RIFE / SeedVR2 / BiRefNet / CosyVoice。
   引擎均未随包（bin 目录只有 README）：本测试验的是
   1) 缺失时明示/回落且不假装（RIFE 真跑 ffmpeg 回落；SeedVR2 回落注入；
      BiRefNet/CosyVoice 明示不可用且不生成文件）；
   2) 用假引擎（拷贝帧/图的脚本）验适配层管道（识别、调用、帧数核对、编码回贴、白底合成），
      假引擎不证明真引擎效果/画质，真机放入真引擎后仍需实测。 */
const assert = require('assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const media = require('../src/media');
const rife = require('../src/rife');
const seedvr2 = require('../src/seedvr2');
const birefnet = require('../src/birefnet');
const cosyvoice = require('../src/cosyvoice');
let n = 0; const ok = (name) => { n++; console.log('ok', name); };
const ROOT = path.join(__dirname, '..');
const sub = process.platform === 'win32' ? 'win' : 'linux';

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-v7151-'));
  try {
    // ---- package.json extraResources + 版本未动 ----
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const tos = pkg.build.extraResources.map((e) => e.to);
    for (const d of ['rife-bin', 'seedvr2-bin', 'birefnet-bin', 'cosyvoice-bin']) {
      assert.ok(tos.includes(d), 'extraResources 缺 ' + d);
    }
    ok('package.json extraResources 含四个储备 bin 目录');

    // ---- README 放法+许可证 ----
    const readmes = {
      'rife-bin': ['MIT', 'rife-ncnn-vulkan.exe', 'flownet.bin', '未随包', 'RMBG', 'ProPainter'],
      'seedvr2-bin': ['Apache-2.0', 'weights', '未随包', '独显', 'RMBG', 'ProPainter'],
      'birefnet-bin': ['MIT', 'birefnet.onnx', '未随包', 'RMBG', 'ProPainter'],
      'cosyvoice-bin': ['Apache-2.0', 'cosyvoice.yaml', '未随包', '授权', 'RMBG', 'ProPainter'],
    };
    for (const [dir, words] of Object.entries(readmes)) {
      const txt = fs.readFileSync(path.join(ROOT, dir, 'README.txt'), 'utf8');
      for (const w of words) assert.ok(txt.includes(w), dir + '/README.txt 缺「' + w + '」');
    }
    ok('四个 bin README 写明放法/许可证/未随包/RMBG·ProPainter 非商用不打包');

    // ---- 当前引擎未随包：status 明示 ----
    const statuses = [
      ['RIFE', rife.findRife(), rife.statusRife()],
      ['SeedVR2', seedvr2.findSeedVr2(), seedvr2.statusSeedVr2()],
      ['BiRefNet', birefnet.findBiRefNet(), birefnet.statusBiRefNet()],
      ['CosyVoice', cosyvoice.findCosyVoice(), cosyvoice.statusCosyVoice()],
    ];
    for (const [name, found, st] of statuses) {
      if (!found) {
        assert.strictEqual(st.available, false, name);
        assert.strictEqual(st.bundled, false, name);
        assert.ok(/未随包|不完整/.test(st.note), name + ' status 未明示：' + st.note);
      }
    }
    ok('引擎未随包时四个 status 均明示不可用/回落（已放入真引擎则跳过该断言）');

    // ---- 造测试素材：1 秒 30fps 160x90 带声视频 + 一张图 + 一段参考音频 ----
    const srcMp4 = path.join(work, 'src.mp4');
    await media._runFfmpegRaw(['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=30:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', srcMp4]);
    const srcPng = path.join(work, 'src.png');
    await media._runFfmpegRaw(['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:s=160x90', '-frames:v', '1', srcPng]);
    const refWav = path.join(work, 'ref.wav');
    await media._runFfmpegRaw(['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', refWav]);
    ok('测试素材生成（30fps 带声视频/图/参考音频）');

    // ---- RIFE 缺失：真回落 ffmpeg 补到 60 并明示 ----
    if (!rife.findRife()) {
      const out = path.join(work, 'rife-fallback.mp4');
      const r = await rife.interpolateTo60(srcMp4, out);
      assert.strictEqual(r.ok, true); assert.strictEqual(r.fallback, true);
      assert.ok(r.engine.includes('ffmpeg'), r.engine);
      assert.ok(r.note.includes('未随包'), r.note);
      const info = await media.probeVideo(out);
      assert.ok(Math.abs(info.fps - 60) < 1, '回落补帧后 fps=' + info.fps);
      assert.strictEqual(info.hasAudio, true, '回落补帧丢了原声');
      ok('RIFE 缺失回落 ffmpeg 真补到 60fps、回贴原声、note 明示未随包');

      const out2 = path.join(work, 'rife-nofallback.mp4');
      const r2 = await rife.interpolateTo60(srcMp4, out2, { allowFallback: false });
      assert.strictEqual(r2.ok, false); assert.ok(!fs.existsSync(out2), '不回落时不应生成文件');
      ok('RIFE 缺失且不许回落：明示不可用且不生成文件');
    }

    // ---- SeedVR2 缺失：回落 Real-ESRGAN 并明示（注入假回落验管道）----
    if (!seedvr2.findSeedVr2()) {
      const out = path.join(work, 'seedvr2-fallback.mp4');
      let called = false;
      const r = await seedvr2.upscaleSeedVr2(srcMp4, out, {
        fallbackFn: async (i, o) => { called = true; fs.copyFileSync(i, o); },
      });
      assert.strictEqual(called, true); assert.strictEqual(r.fallback, true);
      assert.strictEqual(r.engine, 'Real-ESRGAN');
      assert.ok(r.note.includes('未随包') && r.note.includes('独显'), r.note);
      ok('SeedVR2 缺失回落 Real-ESRGAN 并明示未随包/模型大慢需独显');

      const r2 = await seedvr2.upscaleSeedVr2(srcMp4, path.join(work, 'x.mp4'), { allowFallback: false });
      assert.strictEqual(r2.ok, false); assert.ok(!fs.existsSync(path.join(work, 'x.mp4')));
      ok('SeedVR2 缺失且不许回落：明示不可用且不生成文件');

      if (!media.findRealEsrgan()) {
        await assert.rejects(
          () => seedvr2.upscaleSeedVr2(srcMp4, path.join(work, 'y.mp4')),
          /SeedVR2 未随包.*Real-ESRGAN 也失败/);
        ok('SeedVR2 与 Real-ESRGAN 都缺失：明确报错，不悄悄降成普通放大');
      }
    }

    // ---- BiRefNet / CosyVoice 缺失：明示不可用、不生成文件 ----
    if (!birefnet.findBiRefNet()) {
      const out = path.join(work, 'cut.png');
      const r = await birefnet.removeBackground(srcPng, out, { background: 'white' });
      assert.strictEqual(r.ok, false); assert.strictEqual(r.available, false);
      assert.ok(r.note.includes('未随包') && r.note.includes('不可用'), r.note);
      assert.ok(!fs.existsSync(out), '抠图不可用时不应生成文件');
      ok('BiRefNet 缺失明示不可用且不生成文件（不拿原图冒充）');
    }
    if (!cosyvoice.findCosyVoice()) {
      const out = path.join(work, 'clone.wav');
      const r = await cosyvoice.synthesizeClone(
        { refAudio: refWav, refText: '参考文本', text: '新品牌词', outPath: out });
      assert.strictEqual(r.ok, false); assert.strictEqual(r.available, false);
      assert.ok(r.note.includes('未随包') && r.note.includes('不可用'), r.note);
      assert.ok(!fs.existsSync(out), '克隆配音不可用时不应生成音频');
      ok('CosyVoice 缺失明示不可用且不生成音频（不拿别的声音冒充）');
    }

    // ---- 品牌词替换纯逻辑 ----
    const rep = cosyvoice.replaceBrandInText('旧牌子好，旧牌子香', '旧牌子', '新牌子');
    assert.strictEqual(rep.count, 2); assert.strictEqual(rep.text, '新牌子好，新牌子香');
    assert.throws(() => cosyvoice.replaceBrandInText('没有品牌', '旧牌子', '新牌子'), /没找到品牌词/);
    ok('replaceBrandInText 替换计数正确，找不到品牌词抛错明示');

    // ---- 假引擎管道（只验适配层，不证明真引擎效果）----
    if (process.platform !== 'win32') {
      // 假 RIFE：把每帧复制两份（帧数翻倍）
      const rifeRoot = path.join(work, 'fake-rife');
      fs.mkdirSync(path.join(rifeRoot, sub, 'rife-v4.6'), { recursive: true });
      fs.writeFileSync(path.join(rifeRoot, sub, 'rife-v4.6', 'flownet.param'), 'fake');
      fs.writeFileSync(path.join(rifeRoot, sub, 'rife-v4.6', 'flownet.bin'), 'fake');
      const fakeRife = path.join(rifeRoot, sub, 'rife-ncnn-vulkan');
      fs.writeFileSync(fakeRife, '#!/bin/sh\n'
        + 'while [ $# -gt 0 ]; do case "$1" in -i) IN="$2"; shift 2;; -o) OUT="$2"; shift 2;; *) shift 2;; esac; done\n'
        + 'i=1; for f in "$IN"/*.png; do '
        + 'cp "$f" "$OUT/$(printf %06d $i).png"; i=$((i+1)); '
        + 'cp "$f" "$OUT/$(printf %06d $i).png"; i=$((i+1)); done\n');
      fs.chmodSync(fakeRife, 0o755);
      assert.ok(rife.findRife({ engineRoot: rifeRoot }), '假 RIFE 应被识别');
      const rifeOut = path.join(work, 'rife-fake.mp4');
      const rr = await rife.interpolateTo60(srcMp4, rifeOut, { engineRoot: rifeRoot });
      assert.strictEqual(rr.engine, 'RIFE'); assert.strictEqual(rr.fallback, false);
      const rInfo = await media.probeVideo(rifeOut);
      assert.ok(Math.abs(rInfo.fps - 60) < 1 && rInfo.hasAudio, '假 RIFE 管道 fps/音频不对');
      ok('假 RIFE 管道：识别 exe+模型、抽帧->翻倍->60fps 编码回贴原声（不证明真 RIFE 效果）');

      // 只有 exe 没模型 = 不完整
      const partialRoot = path.join(work, 'partial-rife');
      fs.mkdirSync(path.join(partialRoot, sub), { recursive: true });
      fs.copyFileSync(fakeRife, path.join(partialRoot, sub, 'rife-ncnn-vulkan'));
      assert.strictEqual(rife.findRife({ engineRoot: partialRoot }), null);
      assert.ok(rife.statusRife({ engineRoot: partialRoot }).note.includes('缺'), '不完整应明示缺什么');
      ok('RIFE 只有 exe 没模型：视为未随包并明示缺模型');

      // 假 SeedVR2 / BiRefNet / CosyVoice：python3 + runner 拷贝
      const py = process.execPath.includes('node') ? '/usr/bin/python3' : 'python3';
      const mkFakePy = (name, runnerFile, runnerCode, extra) => {
        const root = path.join(work, name);
        fs.mkdirSync(path.join(root, sub), { recursive: true });
        fs.symlinkSync(py, path.join(root, sub, 'python3'));
        fs.writeFileSync(path.join(root, sub, runnerFile), runnerCode);
        extra(path.join(root, sub));
        return root;
      };
      const copyFrames = 'import sys,shutil,os\n'
        + 'a=sys.argv[1:]; d=dict(zip(a[::2],a[1::2]))\n'
        + 'for f in sorted(os.listdir(d["--input-dir"])):\n'
        + '    shutil.copy(os.path.join(d["--input-dir"],f),os.path.join(d["--output-dir"],f))\n';
      const seedRoot = mkFakePy('fake-seedvr2', 'run_seedvr2.py', copyFrames, (d) => {
        fs.mkdirSync(path.join(d, 'weights')); fs.writeFileSync(path.join(d, 'weights', 'seedvr2_ema_3b.pth'), 'fake');
      });
      assert.ok(seedvr2.findSeedVr2({ engineRoot: seedRoot }), '假 SeedVR2 应被识别');
      const seedOut = path.join(work, 'seedvr2-fake.mp4');
      const sr = await seedvr2.upscaleSeedVr2(srcMp4, seedOut, { engineRoot: seedRoot, targetHeight: 180 });
      assert.strictEqual(sr.engine, 'SeedVR2'); assert.strictEqual(sr.fallback, false);
      const sInfo = await media.probeVideo(seedOut);
      assert.strictEqual(sInfo.height, 180); assert.strictEqual(sInfo.hasAudio, true);
      ok('假 SeedVR2 管道：识别 runner+权重、逐帧进出帧数核对、编码回贴原声（不证明真超分效果）');

      const copyFile = (srcKey, dstKey) => 'import sys,shutil\n'
        + 'a=sys.argv[1:]; d=dict(zip(a[::2],a[1::2]))\n'
        + 'shutil.copy(d["' + srcKey + '"],d["' + dstKey + '"])\n';
      const biRoot = mkFakePy('fake-birefnet', 'run_birefnet.py', copyFile('--input', '--output'), (d) => {
        fs.mkdirSync(path.join(d, 'weights')); fs.writeFileSync(path.join(d, 'weights', 'birefnet.onnx'), 'fake');
      });
      assert.ok(birefnet.findBiRefNet({ engineRoot: biRoot }), '假 BiRefNet 应被识别');
      const whiteOut = path.join(work, 'white.png');
      const br = await birefnet.removeBackground(srcPng, whiteOut, { engineRoot: biRoot, background: 'white' });
      assert.strictEqual(br.ok, true); assert.strictEqual(br.engine, 'BiRefNet');
      const bInfo = await media.probeVideo(whiteOut);
      assert.strictEqual(bInfo.width, 160); assert.strictEqual(bInfo.height, 90);
      ok('假 BiRefNet 管道：识别 runner+权重、白底合成尺寸正确（不证明真抠图效果）');

      const cosyRoot = mkFakePy('fake-cosyvoice', 'run_cosyvoice.py', copyFile('--ref-audio', '--output'), (d) => {
        fs.mkdirSync(path.join(d, 'pretrained_models', 'CosyVoice2-0.5B'), { recursive: true });
        fs.writeFileSync(path.join(d, 'pretrained_models', 'CosyVoice2-0.5B', 'cosyvoice.yaml'), 'fake');
      });
      assert.ok(cosyvoice.findCosyVoice({ engineRoot: cosyRoot }), '假 CosyVoice 应被识别');
      const cloneOut = path.join(work, 'clone-fake.wav');
      const cr = await cosyvoice.synthesizeClone(
        { refAudio: refWav, refText: '参考文本', text: '新品牌词', outPath: cloneOut },
        { engineRoot: cosyRoot });
      assert.strictEqual(cr.ok, true); assert.strictEqual(cr.engine, 'CosyVoice');
      assert.ok(fs.statSync(cloneOut).size > 0);
      ok('假 CosyVoice 管道：识别 runner+模型目录、合成输出落盘（不证明真克隆效果）');
    }

    console.log('v7151-reserve', n, 'passed');
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
