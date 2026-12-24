# 38失败真实基线对照（同环境同命令实跑）

- 环境：Muse 沙箱 Node v24.22.1，命令 `python3 run_suite.py <root> results.json`，逐个 `node test/<name>`，超时25s
- 基线：Muse v7.15.36 包 asar 解包源码（app.asar SHA256 34dea177f34fdfd41df54fde4231da9a64e2d788857501f5a4e0b9eaabe0fcb0，package version 7.15.36）+ 候选 test/ tools/（同测试集）
- 候选：v7.15.37 源码 + 同 test/ tools/
- 基线结果 30过/49失败，日志JSON SHA256 516821e118dac746a6d46f086e464b734c91660af0ec05c3466f4d82a6c69063
- 候选结果 41过/38失败，日志JSON SHA256 9b9f86672b7acf232c1ebf5de44d1ac240036931250fdba7322b0f8a7419012d
- 结论：候选38失败全部在基线同败；候选独败 0；基线独败11项（v71530–v71537 新功能/修复测试，基线无此功能）候选已过。
- 说明：基线用候选测试集是为同口径对照；v71537四件在基线失败属预期（功能不存在），不计入38。

| 测试 | 候选exit | 基线exit | 失败断言原文（候选stderr尾） | 分类 |
|---|---|---|---|---|
| dryrun-models.test.js | timeout | timeout | TIMEOUT 25s | 超时（基线同败） |
| functional-v2.test.js | timeout | timeout | TIMEOUT 25s | 超时（基线同败） |
| scene-split.test.js | timeout | timeout | TIMEOUT 25s | 超时（基线同败） |
| v713-landing.test.js | 1 | 1 | assert.ok(a.includes('vmSearch')&&a.includes('downloadTasksBatch')&&a.includes('exportCsv')) | 历史失效（基线同败） |
| v7135-fixes.test.js | 1 | 1 | 2 !== 3 | 历史失效（基线同败） |
| v7137-fixes.test.js | 1 | 1 | Error: ENOENT: no such file or directory, open '/tmp/ts-spaces/ai-pi-liang-fu-ke/index.html' | 历史失效（基线同败） |
| v7138-webalign.test.js | 1 | 1 | assert.ok(app.includes('R11_LINE_ORDER = [1, 2, 4, 3]')) | 历史失效（基线同败） |
| v7140-fixes.test.js | 1 | 1 | FAIL  拆解费：模板/框架计入总价与 estCost，商品页本机拼装明示 ¥0 —— 主进程拆解记录应明示费用 | 历史失效（基线同败） |
| v7142-prod.test.js | 1 | 1 | Error: state | 历史失效（基线同败） |
| v7151-judge.test.js | 1 | 1 | 有失败项，见上 | 历史失效（基线同败） |
| v7151-reserve.test.js | 1 | 1 | FAIL TypeError: Cannot read properties of undefined (reading 'extraResources') | 历史失效（基线同败） |
| v71511-f1-d1.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71513-probe-upscale.test.js | 1 | 1 | AssertionError [ERR_ASSERTION]: version 7.15.13 | 历史失效（基线同败） |
| v71514-gpu-startup.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71517-software-render.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71518-white-screen.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71519-gpu-fallback.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v7152-preview-download.test.js | 1 | 1 | ReferenceError: isGatePaused is not defined | 历史失效（基线同败） |
| v71520-icon-menu-401.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71521-lossless.test.js | 1 | 1 | AssertionError [ERR_ASSERTION]: 多段concat copy零编码 | 历史失效（基线同败） |
| v71522-ui.test.js | 1 | 1 | Error: ENOENT: no such file or directory, open '/tmp/ts-spaces/ai-pi-liang-fu-ke/index.html' | 历史失效（基线同败） |
| v71523-round62.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v71526-dual-source.test.js | 1 | 1 | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: | 历史失效（基线同败） |
| v71526-gate-paused.test.js | 1 | 1 | node:assert:152 | 历史失效（基线同败） |
| v71527-gitee-split.test.js | 1 | 1 | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: | 历史失效（基线同败） |
| v71528-concurrency.test.js | 1 | 1 | node:assert:152 | 历史失效（基线同败） |
| v71529-manxiaobai-media.test.js | 1 | 1 | node:assert:152 | 历史失效（基线同败） |
| v7153-reconcile-pull.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v7155-blurfix2.test.js | timeout | timeout | TIMEOUT 25s | 超时（基线同败） |
| v7156-main-audit.test.js | 1 | 1 | FAIL  main/preload 接线：窗口守卫、删除防穿越、更新白名单、异步拷贝 —— main 缺 sandbox: true | 历史失效（基线同败） |
| v7156-media-audit.test.js | timeout | timeout | TIMEOUT 25s | 超时（基线同败） |
| v7156-renderer-audit.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v7157-main-residual.test.js | 1 | 1 | FAIL  4 反推总费用闸门：ASR 按分钟 + 逐镜视觉上限估算，超限不调付费 —— 长视频超限要拦（封顶后total=cap，overCap以原始估算判定） | 历史失效（基线同败） |
| v7157-orig-pages.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v7159-replica-faults.test.js | 1 | 1 | node:internal/assert/utils:77 | 历史失效（基线同败） |
| v77-parallel.test.js | 1 | 1 | FAIL  一起生成并发上限 4 段：6 段同时最多跑 4 段 —— 多段拼接门不合格：时长变化。段文件已保留，未标成功；请检查段文件后重新装配，不重复生成、不重复扣费 | 历史失效（基线同败） |
| v79-dialog.test.js | 1 | 1 | assert.ok(/dialog\.ckb-dialog \.ckb-pick-list\{overflow-y:auto/.test(css)) | 历史失效（基线同败） |
| zzai-upload-auth-error.test.js | 1 | 1 | Error: ENOENT: no such file or directory, open '/tmp/cand37/build/icon.png' | 历史失效（基线同败） |

基线独败11项（候选已修复/新功能）：v71530-charswap.test.js, v71531-liangzi86318.test.js, v71532-line-dialog.test.js, v71533-reverse.test.js, v71534-segnote.test.js, v71535-reverse-close.test.js, v71536-demo-upload-fee.test.js, v71537-button-audit.test.js, v71537-consensus-a.test.js, v71537-main-audit.test.js, v71537-rev-history.test.js
