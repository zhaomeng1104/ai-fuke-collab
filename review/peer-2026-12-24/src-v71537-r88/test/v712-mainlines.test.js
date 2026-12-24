/* v7.12 主力线 + 网页版 12-14~17 同步自检（mock/静态，不真提交、不花钱） */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const models = require('../src/models');
const cy = require('../src/cangyuan');
const mx = require('../src/manxiaobai');
const media = require('../src/media');
const { Store } = require('../src/store');

let pass = 0, fail = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('ok -', name); })
    .catch((e) => { fail++; console.log('FAIL -', name, e.message); });
}
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

(async () => {
  await t('两个主力 omni + Muse Video 2.0', () => {
    const omni = models.getModel('cangyuan-omni');
    const muse2 = models.getModel('cangyuan-muse2');
    assert.strictEqual(omni.modelId, 'omni-v2v-no-water');
    assert.strictEqual(omni.provider, 'cangyuan'); assert.strictEqual(omni.group, 'video');
    assert.strictEqual(muse2.modelId, 'muse-video-2.0');
    assert.strictEqual(muse2.provider, 'cangyuan'); assert.strictEqual(muse2.group, 'video');
    assert.strictEqual(muse2.pricePerSecond, 0.06);
    assert.strictEqual(muse2.maxImages, 20); assert.strictEqual(muse2.maxVideos, 5); assert.strictEqual(muse2.maxAudios, 5);
    assert.ok(models.modelSupportsPurpose('cangyuan-muse2', 'replication'));
    assert.ok(models.modelSupportsPurpose('cangyuan-muse2', 'template'));
  });
  await t('旧 Muse 线未接入', () => {
    assert.strictEqual(models.MODELS['cangyuan-muse'], undefined);
    assert.strictEqual(cy.lineByModelId('muse-video-30s'), null);
    assert.strictEqual(cy.lineByModelId('mu1-muse-video-30s'), null);
  });
  await t('补段/模板主力分组与价格', () => {
    assert.strictEqual(models.getModel('manxiaobai-mini').group, 'seedance');
    assert.strictEqual(models.getModel('manxiaobai-mini').pricePerSecond, 0.096);
    assert.strictEqual(models.getModel('cangyuan-mini').group, 'video');
    assert.strictEqual(models.getModel('cangyuan-mini').unitPrice, 2.9);
    assert.strictEqual(models.getModel('manxiaobai-kling').group, 'video');
    assert.strictEqual(models.getModel('manxiaobai-kling').unitPrice, 0.08);
    assert.strictEqual(models.getModel('manxiaobai-kling').fixedSeconds, 11);
  });
  await t('分段费用精确到分', () => {
    assert.deepStrictEqual(models.planExternalSegments('cangyuan-omni', 32).segmentSeconds, [11, 11, 10]); // omni 参考15秒一段
    assert.strictEqual(models.planExternalSegments('cangyuan-omni', 32).cost, 3);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 30).count, 1);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 30).cost, 1.8);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 32).cost, 1.92);
    assert.strictEqual(models.planExternalSegments('manxiaobai-mini', 15).cost, 1.44);
    assert.strictEqual(models.planExternalSegments('manxiaobai-mini', 32).cost, 3.07);
    assert.strictEqual(models.planExternalSegments('cangyuan-mini', 15).cost, 2.9);
    assert.strictEqual(models.planExternalSegments('manxiaobai-kling', 15).cost, 0.16);
    assert.strictEqual(models.planExternalSegments('manxiaobai-kling', 30).cost, 0.24);
  });
  await t('四把分组 key 分别保存 + 旧 key 迁移', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-store-'));
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ cangyuanApiKey: 'sk-legacyvideo0001' }));
    const st = new Store(dir, dir);
    assert.strictEqual(st.getProviderKey('cangyuan', 'video'), 'sk-legacyvideo0001');
    st.setProviderKey('cangyuan', 'smart', 'sk-smart000000002');
    st.setProviderKey('manxiaobai', 'seedance', 'sk-mxseed00000003');
    st.setProviderKey('manxiaobai', 'video', 'sk-mxvideo0000004');
    assert.strictEqual(st.getProviderKey('cangyuan', 'video'), 'sk-legacyvideo0001');
    assert.strictEqual(st.getProviderKey('cangyuan', 'smart'), 'sk-smart000000002');
    assert.strictEqual(st.getProviderKey('manxiaobai', 'seedance'), 'sk-mxseed00000003');
    assert.strictEqual(st.getProviderKey('manxiaobai', 'video'), 'sk-mxvideo0000004');
    assert.ok(!st.maskedProviderKey('manxiaobai', 'seedance').includes('mxseed0000'));
    const st2 = new Store(dir, dir);
    assert.strictEqual(st2.getProviderKey('manxiaobai', 'video'), 'sk-mxvideo0000004');
  });
  await t('沧元请求体 omni/Muse2 复刻带参考视频', () => {
    const omni = cy.buildBody({ modelKey: 'cangyuan-omni', mode: 'replication', prompt: 'p', seconds: 15, imageUrls: ['a', 'b', 'c', 'd', 'e', 'f'], videoUrls: ['v'] });
    assert.strictEqual(omni.model, 'omni-v2v-no-water');
    assert.strictEqual(omni.reference_image_urls.length, 5);
    assert.deepStrictEqual(omni.reference_videos, ['v']);
    const muse2 = cy.buildBody({ modelKey: 'cangyuan-muse2', mode: 'replication', prompt: 'p', seconds: 30, imageUrls: ['a'], videoUrls: ['v'] });
    assert.strictEqual(muse2.model, 'muse-video-2.0');
    assert.strictEqual(muse2.duration, 30);
    assert.deepStrictEqual(muse2.reference_videos, ['v']);
    assert.ok(!muse2.prompt.includes('不要烧录'));
    const tpl = cy.buildBody({ modelKey: 'cangyuan-muse2', mode: 'template', prompt: 'p', seconds: 30, imageUrls: ['a'] });
    assert.ok(tpl.prompt.includes('不要烧录'));
  });
  await t('漫小白请求体 Mini/Kling', () => {
    const mini = mx.buildBody({ modelKey: 'manxiaobai-mini', prompt: 'p', seconds: 15, imageUrls: ['i'], videoUrls: ['v'] });
    assert.strictEqual(mini.model, 'seedance-2.0-mini');
    assert.strictEqual(mini.media[0].role, 'reference_video');
    assert.strictEqual(mini.media[1].role, 'reference_image');
    const kling = mx.buildBody({ modelKey: 'manxiaobai-kling', prompt: 'p', seconds: 30, imageUrls: ['i'], videoUrls: ['v'] });
    assert.strictEqual(kling.model, 'kling-v4.0-flash');
    assert.strictEqual(kling.duration, 11);
    assert.ok(kling.media.every((x) => x.role === 'reference_image'));
  });
  await t('漫小白 mock 提交回执/轮询/余额', async () => {
    const reqId = '11111111-2222-3333-4444-555555555555';
    const sub = await mx.submitSegment('sk-x', {
      modelKey: 'manxiaobai-kling', prompt: 'p', seconds: 11, imageUrls: ['i'], requestId: reqId,
      postJson: async (url, body) => { assert.ok(url.endsWith(reqId)); assert.strictEqual(body.model, 'kling-v4.0-flash'); return {}; },
      getJson: async () => ({ remote_id: 'remote-1' }),
    });
    assert.strictEqual(sub.taskId, 'remote-1');
    const done = await mx.pollSegment('sk-x', reqId, null, null, {
      intervalMs: 1, timeoutMs: 5000,
      getJson: async () => ({ remote_id: 'remote-1' }),
      fetchPoll: async () => ({ status: 'completed' }),
    });
    assert.strictEqual(done.needsAuthDownload, true);
    assert.ok(done.contentUrl.endsWith('/v1/videos/remote-1/content'));
    await assert.rejects(mx.pollSegment('sk-x', 'remote-2', null, null, {
      intervalMs: 1, timeoutMs: 5000, fetchPoll: async () => ({ status: 'generation_failed', error: 'boom' }),
    }), /生成失败/);
    const bal = await mx.readBalance('sk-x', async (p) => p.includes('subscription') ? { hard_limit_usd: 10 } : { total_usage: 250 });
    assert.strictEqual(bal.balance, 7.5);
  });
  await t('去字幕 mask/inpaint 合成图', () => {
    const w = 100, h = 100, data = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) { data[i * 4] = 120; data[i * 4 + 1] = 80; data[i * 4 + 2] = 40; data[i * 4 + 3] = 255; }
    for (let y = 82; y < 90; y++) for (let x = 20; x < 80; x++) {
      const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = 255;
    }
    const mask = media.buildSubtitleMask(data, w, h);
    assert.ok(mask.reduce((a, b) => a + b, 0) > 0);
    const out = media.inpaintBitmap(data, w, h, mask);
    const c = (86 * w + 50) * 4;
    assert.deepStrictEqual([out[c], out[c + 1], out[c + 2]], [120, 80, 40]);
  });
  await t('模板 131 + 远程图 + 183/184/185 提示词全文', () => {
    const src = read('src/renderer/templates.js');
    const sandbox = { window: {}, console };
    vm.runInNewContext(src + '\n;globalThis.__out={WALL_TPLS,TPLS,WALL,wallImg};', sandbox);
    const out = sandbox.__out;
    assert.strictEqual(out.WALL_TPLS.length, 131);
    assert.strictEqual(out.TPLS.length, 131);
    assert.strictEqual(out.WALL.length, 131);
    assert.strictEqual(out.TPLS.filter((x) => x.cat === '通用').length, 19);
    const crypto = require('crypto');
    const expectPrompt = {
      183: [183, 2731, '0760ad0b585efab708aa760e233b119226129902f0332a4eae14ae2a20c1bf60'],
      184: [184, 2044, 'c9d93809ad423910e17457efc1b58e6e9adf5beb979624da3c8ca36937b81b6c'],
      185: [185, 2316, '647cf6e92a082404691fa8b798c31253126a2f2b649331564cc6b88e13979a8d'],
    };
    Object.keys(expectPrompt).forEach((id) => {
      const tpl = out.TPLS.find((x) => x.id === Number(id));
      assert.ok(tpl, 'missing ' + id);
      assert.strictEqual(tpl.origId, expectPrompt[id][0]);
      assert.strictEqual((tpl.prompt || '').length, expectPrompt[id][1], 'prompt len ' + id);
      assert.strictEqual(crypto.createHash('sha256').update(tpl.prompt).digest('hex'), expectPrompt[id][2], 'prompt sha ' + id);
    });
    assert.strictEqual(out.wallImg('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  });
  await t('静态同步：超级编导/三页/工厂文案/撤公告/四 key', () => {
    const html = read('src/renderer/index.html');
    const app = read('src/renderer/app.js');
    assert.ok(html.includes('超级编导') && html.includes('id="sdPlain"') && html.includes('0 / 4500'));
    assert.ok(!html.includes('今日剩余 05:00') && app.includes('语音不可用')); // v7.13.5 语音不可用明示，不显示假剩余
    ['swapPanel', 'wmPanel', 'subPanel'].forEach((id) => assert.ok(html.includes('id="' + id + '"'), id));
    assert.ok(app.includes('工厂 / 门店实拍素材') && app.includes('添加实拍'));
    assert.ok(app.includes('建议包含行业类型、核心特色或所在城市商圈'));
    assert.ok(!html.includes('announcement') && !html.includes('公告栏'));
    ['cangyuanVideoKeyInput', 'cangyuanSmartKeyInput', 'manxiaobaiSeedanceKeyInput', 'manxiaobaiVideoKeyInput']
      .forEach((id) => assert.ok(html.includes('id="' + id + '"'), id));
    assert.ok(html.includes('Muse Video 2.0 ¥1.80/30秒直出'));
    assert.ok(!app.includes('homePrompt') && !app.includes('renderHomeCost'));
    assert.ok(app.includes('提示词未同步'));
    // 超级编导真 AI：默认 Muse2/720P，生成提示词真调 chatText，无 key 明示回落模板
    assert.ok(app.includes("sd: 'cangyuan-muse2'") && app.includes("sd: '720P'"));
    assert.ok(app.includes('async function sdGeneratePrompt()') && app.includes('window.api.runSdDirector'));
    assert.ok(app.includes('AI 看图写脚本中…') && app.includes('模板拼接（') && app.includes('AI 看图生成（'));
    assert.ok(app.includes('async function sdToGen()') && app.includes('await sdGeneratePrompt()'));
    const main = read('src/main.js'); const preload = read('src/preload.js');
    assert.ok(main.includes("ipcMain.handle('run-sd-director'") && main.includes('zzai.chatText(base, store.apiKey'));
    assert.ok(main.includes("reason: 'no-key'"));
    assert.ok(preload.includes("runSdDirector: (payload) => ipcRenderer.invoke('run-sd-director', payload)"));
    assert.ok(html.includes('id="sdResultNote"'));
    const navCount = (html.match(/data-nav=/g) || []).length;
    assert.ok(navCount >= 16, 'nav count ' + navCount);
  });
  await t('分辨率/时长校验外部线', () => {
    assert.strictEqual(models.resolutionFor('cangyuan-muse2', '720P'), '720p');
    assert.strictEqual(models.resolutionFor('manxiaobai-kling', '1080P'), '720p');
    assert.strictEqual(models.validateSeconds('cangyuan-muse2', 30), null);
    assert.strictEqual(models.validateSeconds('cangyuan-omni', 32), null);
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})();
