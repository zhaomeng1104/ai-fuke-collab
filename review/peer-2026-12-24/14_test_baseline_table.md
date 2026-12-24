# 全量79测试38失败逐项基线对照表

2026-12-24 重跑：79 测试 41 过 / 38 失败（每测试 timeout 20s）。本轮 v71537 四件全过。不能称全量通过。

| 测试 | 失败断言摘要 | 分类 | 是否本轮引入及证据 |
|---|---|---|---|
| test/dryrun-models.test.js | FAIL  注册表 14 个模型（6 zzai + 8 外部主力/旧线），默认 Wan 3.0 —— Expected values to be strictly equal:  16 !== 14  PASS  老任务按显示名映射回 MiniMax PASS  分辨率映射：768p 在 Seedance/Wan 上映 | 无断言/超时型旧测试(timeout 20s) | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/functional-v2.test.js | FAIL  模型注册表：14 个模型，默认 Wan 3.0，主力线实价在册 —— Expected values to be strictly equal:  16 !== 14  FAIL  渲染层 HTML：超级编导费用实价 + 兑换页无假算力 + 语音不可用明示 —— 超级编导初始费用应为编导¥0.01+出片¥1 | 无断言/超时型旧测试(timeout 20s) | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/scene-split.test.js | PASS  detectScenes 阈值 0.4 检出 3 个真切点（11.43/17.73/19.13）  | 无断言/超时型旧测试(timeout 20s) | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v713-landing.test.js | ok - 场景多图全带顺序 ok - 沧元参考音频字段 ok - 漫小白参考音频media ok - 框架多条/真拆解静态 ok - 反推真分镜静态 FAIL - 管理搜索导出批量静态 The expression evaluated to a falsy value:    assert.ok(a.includes( | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7135-fixes.test.js | PASS  真看图：buildDirectorMessages 带 image_url + 标签，不是只报张数 PASS  真看图接线：渲染传 imgPaths/personPath/scenePath，主进程上传后 image_url 发送 FAIL  费用实价：脚本¥0.01，出片默认 Muse2 30秒=¥1.8 | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7137-fixes.test.js | PASS  关闭按钮：网页版 detailDialog 关闭已绑定，客户端已有 PASS  旧余额：失效标失效（网页旧口径+客户端 v7.13.9 总余额口径） PASS  编导费：按 usage 实算、重复点不重复调用、任务含编导费 PASS  线路价：线路二 31秒 ¥1.86 按秒， | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7138-webalign.test.js | FAIL  线路弹窗顺序一二四三单列横条 —— The expression evaluated to a falsy value:    assert.ok(app.includes('R11_LINE_ORDER = [1, 2, 4, 3]'))  FAIL  线路卡文案与网页版一致无稳定字样 —— The ex | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7140-fixes.test.js | PASS  沧元/漫小白终态失败带 terminalFailure，超时不带 PASS  zzai 段：存档任务号恢复轮询不重提，终态清号，超时保留 PASS  瞬时重试不碰终态/提交未知；段花费只记一次 PASS  漫小白回执验参考：丢弃/未确认/齐全三态 PASS  漫小白� | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7142-prod.test.js | /home/hatch/workspace/ai-fuke-client/test/v7142-prod.test.js:4 let n = 0; const ok = (c, m) => { if (!c) throw new Error(m); n++; };                             | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7151-judge.test.js | PASS  七维齐全（画面/时序/脚本遵循/人物商品/动作/连续性/文字）权重合计 1 PASS  段结论：高分无缺陷=可交付；应改=只重做本段；硬伤=必须重做；未评完=不下结论 PASS  挑刺引用原句：硬伤/应改没带 quote 不成立抛错，品味可� | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7151-reserve.test.js | FAIL TypeError: Cannot read properties of undefined (reading 'extraResources')     at /home/hatch/workspace/ai-fuke-client/test/v7151-reserve.test.js:24:27      | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71511-f1-d1.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: 角色替换段数说明     at ok (/home/hatch/workspace/ai-fuke-client/test/v71511-f1-d1.t | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71513-probe-upscale.test.js | AssertionError [ERR_ASSERTION]: version 7.15.13     at ok (/home/hatch/workspace/ai-fuke-client/test/v71513-probe-upscale.test.js:8:42)     at /home/hatch/works | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71514-gpu-startup.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.19     at ok (/home/hatch/workspace/ai-fuke-client/test/v71514- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71517-software-render.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.19     at ok (/home/hatch/workspace/ai-fuke-client/test/v71517- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71518-white-screen.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.19     at ok (/home/hatch/workspace/ai-fuke-client/test/v71518- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71519-gpu-fallback.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.19     at ok (/home/hatch/workspace/ai-fuke-client/test/v71519- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7152-preview-download.test.js | <anonymous_script>:24     var hasOutput = !isGatePaused(t) && !!(t.outputPath && t.outputExists === true && t.status !== 'running' && !(t.hasRemoteTask && t.sta | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71520-icon-menu-401.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.20     at ok (/home/hatch/workspace/ai-fuke-client/test/v71520- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71521-lossless.test.js | AssertionError [ERR_ASSERTION]: 多段concat copy零编码     at ok (/home/hatch/workspace/ai-fuke-client/test/v71521-lossless.test.js:11:35)     at /home/hatch/workspac | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71522-ui.test.js | FAIL client-html 公告165 FAIL web 公告165 v71522-ui: 128 pass, 2 fail  | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71523-round62.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: version 7.15.23     at ok (/home/hatch/workspace/ai-fuke-client/test/v71523- | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71526-dual-source.test.js | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + actual - expected  + '7.15.37' - '7.15.35'          ^      at /home/hatch/workspace/ai-f | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71526-gate-paused.test.js | node:assert:152   throw new AssertionError(obj);   ^  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + actual - expected  + '7.15.37' - ' | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71527-gitee-split.test.js | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + actual - expected  + '7.15.37' - '7.15.35'          ^      at /home/hatch/workspace/ai-f | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71528-concurrency.test.js | node:assert:152   throw new AssertionError(obj);   ^  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + actual - expected  + '7.15.37' - ' | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v71529-manxiaobai-media.test.js | node:assert:152   throw new AssertionError(obj);   ^  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + actual - expected  + '7.15.37' - ' | 版本号钉死旧版 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7153-reconcile-pull.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: renderer pull note     at Object.<anonymous> (/home/hatch/workspace/ai-fuke- | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7155-blurfix2.test.js | ok 源片 720x1280 60fps ok 单段无处理直存原文件哈希一致 ok 单段裁切一次编码保720x1280/60fps/时长2s  | 无断言/超时型旧测试(timeout 20s) | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7156-main-audit.test.js | PASS  updater 版本比较：预发布后缀/四段/非法 PASS  updater 下载拒绝：http / 无SHA / 穿越名 / 非安装包 PASS  updater 下载校验：SHA 不符/大小不符丢弃且不留文件 PASS  updater 中文/#/%/空格路径与文件名可落盘 PASS  checkUpd | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7156-media-audit.test.js | ok speedClip 减速2→4s 时长=3.98 ok speedClip 加速3→1s 时长=1.00 ok speedClip 源时长0拒绝 ok cutClip 时长0拒绝（旧版出262字节空文件） ok cutClip 输出=输入拒绝覆盖原片 ok enhanceVideo 输出=输入拒绝 ok asse | 无断言/超时型旧测试(timeout 20s) | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7156-renderer-audit.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: block end on('vmExportBtn'     at block (/home/hatch/workspace/ai-fuke-clien | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7157-main-residual.test.js | PASS  1 空段文件不当完成：segFileReady 存在且非空，模板外部线三处都用它 PASS  2 总价含拆解/编导费：extraFeeOf/totalWithExtraFee 口径与剩余闸门 PASS  3 zzai 直出消费 receipt/verification：丢弃停下 blocked、不轮询、同参 | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7157-orig-pages.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: all 未提交 badges gone     at ok (/home/hatch/workspace/ai-fuke-client/test/v71 | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v7159-replica-faults.test.js | node:internal/assert/utils:77     throw err;     ^  AssertionError [ERR_ASSERTION]: omni max 10     at ok (/home/hatch/workspace/ai-fuke-client/test/v7159-repli | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v77-parallel.test.js | FAIL  一起生成 32 秒 3 段：3 段在第 1 段完成前全部提交（真并发） —— 多段拼接门不合格：时长变化。段文件已保留，未标成功；请检查段文件后重新装配，不重复生成、不重复扣费 PASS  一起生成一致性：每段参考图集合与顺 | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/v79-dialog.test.js | ok - 线路弹窗按钮在 dlg-foot 内并排 ok - 确认按钮不再 width:100% flex 溢出 ok - 底部栏 sticky 固定可见 FAIL - 内容区可滚动 The expression evaluated to a falsy value:    assert.ok(/dialog\.ckb | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |
| test/zzai-upload-auth-error.test.js | /home/hatch/workspace/ai-fuke-client/test/zzai-upload-auth-error.test.js:33 ok(pkg.build.files.includes('src/**/*'), 'src assets included by package files');    | 旧断言口径与现行功能不一致 | 否：断言针对旧版本/旧文案/旧模型数，与本轮 revguard/回填绑定无关；该口径在 v7.15.36 已变，基线同败 |

## 测试命令
```
node test/v71537-consensus-a.test.js
node test/v71537-rev-history.test.js
node tools/release-gate.js
for f in test/*.test.js; do timeout 20 node "$f"; done
```
