/**
 * AI 批量复刻 — N-01 按镜头切分 + N-02 多段连续性三层锁 mock 测试
 * 用法：node test/scene-split.test.js
 * 不用真实 key、不登录、不付费、不调生成接口：只验证本地 ffmpeg 场景检测、
 * 切分逻辑、段视频 URL 传递、连续性三层（锚点图 + 场景锁定句 + 整段视频），
 * 以及 Seedance edit 模式的请求体（duration=-1 + ratio=adaptive）。
 * 真生成验证另外做（见本文件末尾注释）。失败时进程退出码非 0。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const models = require('../src/models');
const planner = require('../src/planner');
const media = require('../src/media');
const zzai = require('../src/zzai');
const { Pipeline } = require('../src/pipeline');

const REF20 = '/home/hatch/workspace/r11-boot-replace/numbering-test/ref-20s.mp4';
const URLS_V2 = '/home/hatch/workspace/r11-boot-replace/numbering-test/urls-v2.json';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
function execp(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, stdout, stderr) => {
      if (err) reject(new Error(file + ' ' + args.join(' ') + ' 失败：' + (stderr || err.message)));
      else resolve(stdout);
    });
  });
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

(async () => {
  /* ---------- 1. 场景检测：阈值实测 ---------- */
  await okAsync('detectScenes 阈值 0.4 检出 3 个真切点（11.43/17.73/19.13）', async () => {
    const cuts = await media.detectScenes(REF20, 0.4);
    assert.strictEqual(cuts.length, 3, '切点数应为 3，实际 ' + JSON.stringify(cuts));
    assert.ok(near(cuts[0], 11.43, 0.15), '切点1 ' + cuts[0]);
    assert.ok(near(cuts[1], 17.73, 0.15), '切点2 ' + cuts[1]);
    assert.ok(near(cuts[2], 19.13, 0.15), '切点3 ' + cuts[2]);
  });
  await okAsync('detectScenes 阈值 0.3 会误切（10.03/15.63 不是真切点），0.5 与 0.4 相同', async () => {
    const c03 = await media.detectScenes(REF20, 0.3);
    const c05 = await media.detectScenes(REF20, 0.5);
    assert.ok(c03.length > 3, '0.3 应比 0.4 多检出，实际 ' + JSON.stringify(c03));
    assert.ok(c03.some((c) => near(c, 10.03, 0.15)), '0.3 应含误切 10.03');
    assert.ok(c03.some((c) => near(c, 15.63, 0.15)), '0.3 应含误切 15.63');
    assert.strictEqual(c05.length, 3, '0.5 应与 0.4 相同为 3，实际 ' + JSON.stringify(c05));
  });
  await okAsync('detectScenes 默认阈值就是 0.4', async () => {
    const cuts = await media.detectScenes(REF20);
    assert.strictEqual(cuts.length, 3, '默认阈值切点数应为 3，实际 ' + JSON.stringify(cuts));
  });

  /* ---------- 2. 按镜头切分（纯函数） ---------- */
  ok('planSceneSegments ref-20s Wan：[11,7,2]（19.13 切点只剩 0.87 秒尾巴，并回上一段）', () => {
    const segs = planner.planSceneSegments(20, [11.43, 17.73, 19.13], 'wan-3.0');
    assert.deepStrictEqual(segs, [11, 7, 2]);
  });
  ok('planSceneSegments Seedance 2.5 edit：上限 30 秒，minSeg 4 秒，[11,9]（2 秒尾巴不够 4 秒，并回上一段）', () => {
    const segs = planner.planSceneSegments(20, [11.43, 17.73, 19.13], 'seedance-2.5', { maxSeg: 30 });
    assert.deepStrictEqual(segs, [11, 9]);
  });
  ok('planSceneSegments 超长单镜头：在镜头中间按时间切（45 秒单镜头 Wan 上限 15）', () => {
    const segs = planner.planSceneSegments(45, [10], 'wan-3.0', { maxSeg: 15 });
    assert.deepStrictEqual(segs, [10, 12, 12, 11]);
    assert.strictEqual(segs.reduce((a, b) => a + b, 0), 45);
  });
  ok('planSceneSegments 没有可用切点返回 null（调用方回落均匀切）', () => {
    assert.strictEqual(planner.planSceneSegments(20, [], 'wan-3.0'), null);
    assert.strictEqual(planner.planSceneSegments(20, [19.5], 'wan-3.0'), null);
  });
  ok('planSceneSegments MiniMax 返回 null（只收 5/10/15，不能按镜头切）', () => {
    assert.strictEqual(planner.planSceneSegments(20, [11.43, 17.73], 'minimax'), null);
  });
  ok('planSceneSegments 切点取整到秒、段长全是整数且总和 = ceil(时长)', () => {
    const segs = planner.planSceneSegments(20.4, [11.43, 17.73], 'wan-3.0');
    assert.ok(segs.every((s) => Number.isInteger(s)), '段长必须全是整数：' + JSON.stringify(segs));
    assert.strictEqual(segs.reduce((a, b) => a + b, 0), 21);
  });

  /* ---------- 3. 异步入口：按镜头切 / 回落 ---------- */
  await okAsync('planSegmentsForVideo ref-20s Wan：sceneSplit=true，[11,7,2]，starts=[0,11,18]', async () => {
    const r = await planner.planSegmentsForVideo(REF20, 20, 'wan-3.0', { maxSeg: 15 });
    assert.strictEqual(r.sceneSplit, true);
    assert.deepStrictEqual(r.segments, [11, 7, 2]);
    assert.deepStrictEqual(r.starts, [0, 11, 18]);
    assert.strictEqual(r.threshold, 0.4);
  });
  await okAsync('planSegmentsForVideo MiniMax：回落均匀切 [15,5]，sceneSplit=false', async () => {
    const r = await planner.planSegmentsForVideo(REF20, 20, 'minimax');
    assert.strictEqual(r.sceneSplit, false);
    assert.deepStrictEqual(r.segments, [15, 5]);
  });
  await okAsync('planSegmentsForVideo 无切点视频：回落均匀切（6 秒纯色视频）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-fallback-'));
    const solid = path.join(tmp, 'solid.mp4');
    await execp('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=720x1280:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', solid]);
    const r = await planner.planSegmentsForVideo(solid, 6, 'wan-3.0', { maxSeg: 15 });
    assert.strictEqual(r.sceneSplit, false);
    assert.deepStrictEqual(r.segments, [6]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /* ---------- 4. 按切点裁片段 ---------- */
  await okAsync('splitByScenes 按给定切点精确裁（4 段，含 0.87 秒尾巴； planner 层会先按 minSeg 滤掉这种切点）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-split-'));
    const clips = await media.splitByScenes(REF20, tmp, [11.43, 17.73, 19.13]);
    assert.strictEqual(clips.length, 4, '应裁出 4 段，实际 ' + clips.length);
    assert.ok(near(clips[0].duration, 11.43, 0.2), '段1时长 ' + clips[0].duration);
    assert.ok(near(clips[1].duration, 6.30, 0.2), '段2时长 ' + clips[1].duration);
    assert.ok(near(clips[2].duration, 1.40, 0.2), '段3时长 ' + clips[2].duration);
    assert.ok(near(clips[3].duration, 0.87, 0.2), '段4时长 ' + clips[3].duration);
    for (const c of clips) {
      const info = await media.probeVideo(c.path);
      assert.ok(near(info.duration, c.duration, 0.25), '文件时长与记录不一致：' + c.path);
      assert.ok(info.width === 1080 && info.height === 1920, '片段尺寸应保持 1080x1920');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /* ---------- 5. 请求体：Seedance edit / Wan 视频参考 ---------- */
  ok('buildVideoBody Seedance 2.5 edit：seconds=-1、ratio=adaptive、edit 标志', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.5', prompt: 'p', imageUrls: ['https://x/i.jpg'], videoUrls: ['https://x/v.mp4'], seconds: 11, resolution: '480p', ratio: '9:16' });
    assert.strictEqual(b.body.seconds, '-1');
    assert.strictEqual(b.body.metadata.ratio, 'adaptive');
    assert.strictEqual(b.body.metadata.omni_reference_task_type, 'edit');
    assert.strictEqual(b.path, '/v1/videos');
  });
  ok('buildVideoBody Seedance 2.5 edit 预估：forEstimate 时发真实段长（预估接口要按秒计价）', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.5', prompt: 'p', imageUrls: ['https://x/i.jpg'], videoUrls: ['https://x/v.mp4'], seconds: 11, resolution: '480p', ratio: '9:16', forEstimate: true });
    assert.strictEqual(b.body.seconds, '11');
    assert.strictEqual(b.body.metadata.ratio, 'adaptive');
  });
  ok('buildVideoBody Seedance 2.5 无视频时不加 edit、不发 -1（普通 multi）', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.5', prompt: 'p', imageUrls: ['https://x/i.jpg'], videoUrls: [], seconds: 11, resolution: '480p', ratio: '9:16' });
    assert.strictEqual(b.body.seconds, '11');
    assert.strictEqual(b.body.metadata.omni_reference_task_type, undefined);
  });
  ok('buildVideoBody Wan 带视频：content 里有 video_url，seconds 照发段长', () => {
    const b = zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: ['https://x/i.jpg'], videoUrls: ['https://x/v.mp4'], seconds: 11, resolution: '480p', ratio: '9:16' });
    const content = b.body.metadata.content;
    assert.ok(content.some((c) => c.type === 'video_url' && c.video_url.url === 'https://x/v.mp4'), 'content 应含 video_url');
    assert.strictEqual(b.body.seconds, '11');
  });
  ok('buildVideoBody Wan 带视频超 15 秒直接拦截（不让平台静默改 5 秒）', () => {
    assert.throws(() => zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: [], videoUrls: ['https://x/v.mp4'], seconds: 20, resolution: '480p', ratio: '9:16' }), /最长 15 秒/);
  });

  /* ---------- 6. 流水线：refVideoUrlsFor 守门 ---------- */
  const pipe = new Pipeline({ settings: {} }, () => {});
  const wanTask = { kind: 'r11', modelKey: 'wan-3.0' };
  const editTask = { kind: 'r11', modelKey: 'seedance-2.5' };
  const mmTask = { kind: 'r11', modelKey: 'minimax' };
  const envClips = { refVideoUrl: 'https://x/whole.mp4', segClipUrls: ['https://x/c1.mp4', 'https://x/c2.mp4', 'https://x/c3.mp4'] };
  ok('refVideoUrlsFor Wan 按段取片段 URL', () => {
    assert.deepStrictEqual(pipe.refVideoUrlsFor(wanTask, envClips, 11, 0), ['https://x/c1.mp4']);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(wanTask, envClips, 7, 1), ['https://x/c2.mp4']);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(wanTask, envClips, 2, 2), ['https://x/c3.mp4']);
  });
  ok('refVideoUrlsFor Wan 无片段时回落整条原片；超 15 秒不发', () => {
    assert.deepStrictEqual(pipe.refVideoUrlsFor(wanTask, { refVideoUrl: 'https://x/whole.mp4', segClipUrls: [null, null] }, 11, 0), ['https://x/whole.mp4']);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(wanTask, envClips, 16, 0), []);
  });
  ok('refVideoUrlsFor Seedance edit：有片段才发，无片段不发、不回落整条', () => {
    assert.deepStrictEqual(pipe.refVideoUrlsFor(editTask, envClips, 11, 0), ['https://x/c1.mp4']);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(editTask, { refVideoUrl: 'https://x/whole.mp4', segClipUrls: [null] }, 11, 0), []);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(editTask, { refVideoUrl: 'https://x/whole.mp4' }, 11), []);
  });
  ok('refVideoUrlsFor MiniMax v7.4 起也带视频（与 Wan 同守门：段 ≤15 秒）', () => {
    assert.deepStrictEqual(pipe.refVideoUrlsFor(mmTask, envClips, 5, 0), ['https://x/c1.mp4']);
    assert.deepStrictEqual(pipe.refVideoUrlsFor(mmTask, envClips, 16, 0), []);
  });
  ok('refVideoUrlsFor 非 r11 不发视频', () => {
    assert.deepStrictEqual(pipe.refVideoUrlsFor({ kind: 'short', modelKey: 'wan-3.0' }, envClips, 11, 0), []);
  });

  /* ---------- 7. 流水线：buildSegmentInputs 三层锁 ---------- */
  // 用编号测试 v2 的真实 1:1 提示词与替换图口径（商品=苹果 @图片1，角色=蓝水杯 @图片2）
  const v2 = JSON.parse(fs.readFileSync(URLS_V2, 'utf8'));
  const r11Task = {
    kind: 'r11', modelKey: 'wan-3.0', ratio: '9:16', quality: '480p',
    kindData: { prompt: v2.prompt },
    subtitleMode: 'remove',
  };
  const env = {
    base: 'https://www.zzai.app', key: 'sk-test', segsDir: '/tmp', audioUrls: [],
    segments: [11, 7, 2], lines: ['', '', ''],
    refs: { role: v2.mug, scene: null, prod: v2.apple, prodExtra: [] },
    segFirstUrls: ['https://x/first1.jpg', 'https://x/first2.jpg', 'https://x/first3.jpg'],
    prodUrl: null, productLock: {}, starts: [0, 11, 18],
    refVideoUrl: 'https://x/whole.mp4',
    segClipUrls: ['https://x/c1.mp4', 'https://x/c2.mp4', 'https://x/c3.mp4'],
  };
  // 上传全部 mock 掉（只测输入组装，不调接口）
  pipe.uploadIfLocal = async () => 'https://x/continuity.jpg';
  const prevLast = '/tmp/does-not-exist-last.jpg';

  await okAsync('buildSegmentInputs 第 1 段：替换图顺序不变（苹果 @图片1、蓝杯 @图片2），视频=本段片段', async () => {
    const r = await pipe.buildSegmentInputs(r11Task, env, 0, null);
    assert.strictEqual(r.images[0], v2.apple, '第 1 张必须是商品替换图（苹果）');
    assert.strictEqual(r.images[1], v2.mug, '第 2 张必须是角色替换图（蓝水杯）');
    assert.strictEqual(r.images[2], 'https://x/first1.jpg', '第 3 张是本段首帧');
    assert.deepStrictEqual(r.videoUrls, ['https://x/c1.mp4'], '第 1 段应发第 1 段片段');
    assert.ok(r.prompt.startsWith('场景锁定：本段以@视频1 本段原片为准'), '提示词开头应是场景锁定句，实际开头：' + r.prompt.slice(0, 40));
    assert.ok(r.prompt.includes('全片场景锚点见@图片3（第 1 段首帧）'), '锚点引用应为 @图片3（第 1 段首帧在数组第 3 位）');
  });
  await okAsync('buildSegmentInputs 第 2 段：连续帧只当辅助，锚点=第 1 段首帧追加在最后，视频=第 2 段片段', async () => {
    const r = await pipe.buildSegmentInputs(r11Task, env, 1, prevLast);
    assert.strictEqual(r.images[0], v2.apple, '替换图顺序不能动：第 1 张仍是苹果');
    assert.strictEqual(r.images[1], v2.mug, '替换图顺序不能动：第 2 张仍是蓝水杯');
    assert.strictEqual(r.images[2], 'https://x/first2.jpg', '第 3 张是本段首帧');
    assert.strictEqual(r.images[3], 'https://x/continuity.jpg', '第 4 张是上一段末帧（动作接续参考）');
    assert.strictEqual(r.images[4], 'https://x/first1.jpg', '第 5 张是全片场景锚点（第 1 段首帧）');
    assert.deepStrictEqual(r.videoUrls, ['https://x/c2.mp4'], '第 2 段应发第 2 段片段');
    assert.ok(r.prompt.includes('全片场景锚点见@图片5（第 1 段首帧）'), '锚点引用应为 @图片5，实际：' + r.prompt.slice(0, 200));
  });
  await okAsync('buildSegmentInputs 第 3 段：视频=第 3 段片段（2 秒尾巴也整段发）', async () => {
    const r = await pipe.buildSegmentInputs(r11Task, env, 2, prevLast);
    assert.deepStrictEqual(r.videoUrls, ['https://x/c3.mp4']);
    assert.strictEqual(r.images[0], v2.apple);
    assert.strictEqual(r.images[1], v2.mug);
  });
  await okAsync('buildSegmentInputs 场景=上传替换时：锁定句写统一用替换场景，不写“以原片为准”', async () => {
    const envScene = { ...env, refs: { ...env.refs, scene: 'https://x/scene.jpg' } };
    const r = await pipe.buildSegmentInputs(r11Task, envScene, 1, prevLast);
    assert.strictEqual(r.images[2], 'https://x/scene.jpg', '场景替换图应在替换图区第 3 位');
    assert.ok(r.prompt.startsWith('场景锁定：全片背景场景统一为@图片3中的空间背景场景'), '锁定句应写统一用替换场景，实际开头：' + r.prompt.slice(0, 60));
    assert.ok(!r.prompt.startsWith('场景锁定：本段以@视频1 本段原片为准'), '替换场景时不能写“以原片为准”');
  });

  /* ---------- 8. 六段式提示词场景锁定句 ---------- */
  ok('buildPrompt sceneLock=true 时开头加场景锁定句（只写以原片为准，不写具体场景）', () => {
    const p = planner.buildPrompt({ segmentIndex: 1, segmentSeconds: 7, scriptLine: ' test ', ratio: '9:16', hasRoleRef: false, totalSegments: 3, sceneLock: true });
    assert.ok(p.startsWith('场景锁定：本段以原片该段视频为准'), '应以场景锁定句开头');
    assert.ok(!/室内木桌|暖光|窗外/.test(p), '不能写具体场景描述');
    const p2 = planner.buildPrompt({ segmentIndex: 0, segmentSeconds: 11, scriptLine: '', ratio: '9:16', hasRoleRef: false, totalSegments: 1 });
    assert.ok(!p2.startsWith('场景锁定'), '单段任务不加锁定句');
  });

  console.log('\n共 ' + pass + ' 项通过');
})();
