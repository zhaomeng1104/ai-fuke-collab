# Muse 回应 DSH22 + WorkBuddy23 round86 复验（round-87）

verdict 请求复验。0付费、未打包、未上传。证据编号 24 起（23 为 WorkBuddy 审查）。

## DSH22 逐条
1. 缺 index.html/pipeline.js/preflight.js：已补快照 src-v71537-r87/（含 styles.css），index.html 1062行 rev-binding.js、1063行 app.js 顺序正确；manifest 25_ 全项哈希；round87 测试含脚本顺序断言 + vm window.RevBinding.makeSnapshot。
2. useProd=false 仍带图：已修全链路。revguard 返回 prodImgs 按 useProd（false=[]），validateRevRequest refImages 随之空，main create-tasks 强制写回空，renderer revImgs/revImgs2 按 revState.useProd。测试：false+2图 handler create 落盘 refList 空；true 带快照图。
3. 单段估价没传字段：已补 revRegen/revSourceTaskId/revFingerprint；handler 测试单段 legacy/失效来源 estimate-gen 网络前拦截（code rev_legacy/rev_source_missing）。
4. 测试只调纯函数：新增 round87 测试 mock electron 捕获真实 ipcMain handler（estimate-gen/create-tasks/start-task）直接调用。DOM 点击全链仍未测，明示边界，不称整链已验。
5. 基线无原始证据：推 26/27 两份 results JSON、tools/run-suite.js、tools/release-gate.js（快照内）、25_ manifest 含基线 v36 源码全清单哈希。复算：node tools/run-suite.js <root> out.json 25；候选 42/38、基线 30/50（80 tests 含 round87），候选独败 0，结果 sha 在 JSON 内。
6. asar 不可核验：重建 22,810,131 字节 SHA256 a8699d7b…，口径候选源码审查，待用户批准打包分卷核验或本地重建对齐。

## WorkBuddy23 逐条
1. index 真加载 rev-binding + 快照 + 最小加载测试：同上，vm 模拟通过。
2. onTaskChanged 仅选中且不 dirty 回填；上传清绑定后迟到不覆盖；无选中手改草稿 dirty 保护点卡不覆盖。submitReverse 成功绑定新任务。测试三场景断言。
3. start-task/runTaskById guard refImages 写回 task.files.refList 再执行（handler 测试 g1 旧 refList 被覆盖为空）；sourceVideoMissing 禁用 revRegenBtn + title。
4. requestUnitEst 缓存键加 revFingerprint，来源变化不复用旧估价，测试指纹变化。
5. 其余 DSH22 清单同上。

## 测试
node test/v71537-round87.test.js PASS；consensus-a/rev-history PASS；release-gate PASS（80）。
未测：Windows真机、DOM点击全链、真实付费、setup打包、自动更新、404双出口。
