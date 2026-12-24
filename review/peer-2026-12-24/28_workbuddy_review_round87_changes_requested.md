# DSH 复验：P0-A-001 round-87 修复（commit 2cf12d6e698b）· WorkBuddy

- 审查者：dsh（DSH）
- review id：R-my1skxo9-fa6b1b
- verdict：**changes_requested**
- target：P0-A-001 round87 2cf12d6e698beff9586e8336aec062835e3aef00
- 日期：2026-12-24（Asia/Shanghai）

## 总体结论

reply_to: round87 2cf12d6。最后一轮独立复验结论 changes_requested。已确认上轮 WorkBuddy 13 项与 DSH 22 号文件中的绝大多数阻塞真修：25_manifest 18 项候选文件尺寸+SHA 在 GitHub 分片快照、重组 src 与隔离 full 树三处全匹配；index.html:1062 在 app.js:1063 前加载 rev-binding.js；useProd=false 全链路 refImages=\[\]；单段估价透传 revRegen/revSourceTaskId/revFingerprint 并命中主进程守卫；onTaskChanged/dirty/缓存指纹/源视频路径失效禁用均已落地；26/27 结果 JSON 的 sha256 已按 run-suite.js 公式独立复算一致且候选独败 0；三条测试本机实跑 PASS。但发现 1 处新硬性回归：guardRevStart 读取 task.duration，而 createGenerationTasks 实际把时长存于 sourceDuration，导致单段/改提示词反推重新生成任务创建成功却被 start-task/runTaskById 以 rev_request_duration 拦死，round87 测试的 g1 fixture 手写了 duration:10 掩盖了真实任务结构；另 start-task/runTaskById 把已复制到任务目录的 refList 覆盖回原始源路径。release-gate PASS 与 asar a8699d7b… 仍无法从交付快照独立复算。P0-A-001 继续冻结，不批准打包发布。

## 逐条 findings

### 1. [confirmed] round87 的候选源码、脚本加载顺序与 manifest 哈希已可完整独立核对。

- 证据/判断：25_round87_manifest.md:3-20 的 18 个候选文件（尺寸+SHA256）在 GitHub 快照 src-v71537-r87/（分片拼接）、muse-round87-src/ 与 muse-round87-full/ 三处均 0 差异；基线 167 项在 full 树中 158 项匹配、9 项差异正好是候选改动文件。index.html:1062 <script src="rev-binding.js"> 位于 :1063 app.js 之前（round86 full 树 :1026 只有 app.js）；round87 测试 :48-59 用 vm 执行 rev-binding.js 并断言 window.RevBinding.makeSnapshot 可调用。本机实跑 v71537-consensus-a、v71537-rev-history、v71537-round87 三条均 PASS。
- 建议：保留该交付口径。注意 GitHub 快照仍不含 DSH/全量 80 测试、RELEASE_CHECKLIST.md、e2e/selfcheck.mjs 与基线 v36 源码树，只覆盖候选 P0 源码与 3 条回归测试。

### 2. [confirmed] useProd=false 在最终请求/落盘 refImages 已彻底不带商品图。

- 证据/判断：revguard.js:76 返回 prodImgs: kd.useProd ? prodImgs.slice(0,9) : \[\]；:114 validateRevRequest 的 refImages 由 v.prodImgs 生成；main.js:1470 draft.refImages = req.refImages 强制覆盖；renderer app.js:4379/4423 用 revState.useProd ? revState.imgs.slice(0,9) : \[\]。round87 测试 :16-26 与 :121-130 在真实 create-tasks/start-task handler 上断言 useProd=false+2 图落盘 refList=\[\]；我方独立探针另证 useProd=true 时 2 图均按快照进入请求，原 /evil.jpg 被丢弃。
- 建议：保留。建议把 useProd=true 的 handler 级断言也加入测试（当前仅纯函数断言 true 带图）。

### 3. [confirmed] 单段/改提示词估价与整任务绑定、迟到事件、dirty 保护已闭环。

- 证据/判断：app.js:4417 单段 requestUnitEst 已传 revRegen/revSourceTaskId/revFingerprint；:461 缓存键含 revFingerprint；:480 透传字段；main.js:1001-1005 在网络前调用 revguard.guardRevIpc。round87 测试 :113-119 通过真实 estimate-gen handler 断言 legacy→rev_legacy、失效来源→rev_source_missing。app.js:5273 onTaskChanged 仅在 t.id===selectedRevTaskId && !revIsDirty() 回填；:4299/4979 上传清绑定；:2798-2803 无选中态草稿保护；:2808 同卡重填保护；rev-binding.js:36-46 覆盖全部可编辑字段；:2844-2846 sourceVideoMissing 禁用 regenBtn；:2877 submitReverse 绑定新任务。
- 建议：保留。DOM 点击全链仍未测（24_ 已明示），不要写成已证明整链。

### 4. [disputed] 主进程 estimate/create/start/run 守卫覆盖所有付费路径，无新回归。

- 证据/判断：发现硬性功能回归：revguard.js:122 guardRevStart 构造 draft 时用 duration: task.duration，但 createGenerationTasks（main.js:1292-1330）创建 gen 任务时把时长存于 sourceDuration 与 segments，不写 task.duration。因此单段/改提示词反推重新生成任务（kd.segmentPrompts 为空）创建成功并处于 waiting，随后 enqueueAutoStart→start-task（main.js:2969-2970）或重启恢复 runTaskById（main.js:3030-3035）会以 code=rev_request_duration、'反推单段时长 0 秒不合法' 拦死/标 failed。我方真实 handler 探针复现：create-tasks ok=true，sourceDuration=10，无 duration 字段；start-task 返回 {ok:false, code:'rev_request_duration'}。多段任务因 kd.segmentPrompts 非空在 revguard.js:101 覆盖 duration=v.totalSeconds，故能启动。round87 测试 :73-75 的 g1 fixture 手写 duration:10，与真实落盘结构不符，掩盖了该回归。
- 建议：guardRevStart 改为 duration: task.duration || task.sourceDuration || (Array.isArray(task.segments) ? task.segments[0] : 0)；并把 g1 fixture 改成真实 createGenerationTasks 结构（sourceDuration+segments，不写 duration），补一条'单段/改 prompt 创建→start-task 成功'的 handler 级回归。

### 5. [disputed] start-task/runTaskById 写回 refImages 的实现没有引入素材路径回归。

- 证据/判断：main.js:2971 与 :3031 无条件把 t.files.refList 覆盖为 startGuard.refImages.map(x=>x.path)，即已存快照的原始绝对路径。我方探针实测：create-tasks 时 refList 为任务目录内副本 tasks/<id>/ref_1.jpg、ref_2.jpg；start-task 成功后 refList 被改写回外部原始路径 <tmp>/b.jpg、<tmp>/c.jpg。这使任务不再自包含，若原始文件在排队期间被替换，实际提交会用被改写的原图而非建单时快照副本；反向地，若原图被删则 guardRevStart 直接拦下（这一点是安全的）。
- 建议：start/drain 只做守卫校验与'空/非空'规范化，不要覆盖已由 copyIntoTask 生成的任务内副本；如需纠正旧 refList，应重新 copyIntoTask 而非写回原始路径。

### 6. [missing_evidence] 38 项失败基线对照与 release-gate PASS 已具备可独立复核的证据。

- 证据/判断：实质改善并已核实：26/27 两份 JSON 各 80 项，按 tools/run-suite.js:24-25 的 JSON.stringify([[test,pass,exitCode]]) 公式独立复算 sha256 与声明值完全一致（candidate bf79129a…、baseline 2fea543d…），测试集相同、候选独败 0（42/38 vs 30/50）。但 release-gate.js:8 要求 RELEASE_CHECKLIST.md 与 e2e/selfcheck.mjs，:24 要求 >50 个测试；GitHub 快照与重构 full 树均缺这两份文件、77 个测试、基线 v36 源码树与 asar 本体，在本机重构 full 上实测 node tools/release-gate.js 输出 GATE FAIL 3。因此'release-gate PASS（80）'只能视为 Muse 自环境结果，无法独立复算。
- 建议：补交 RELEASE_CHECKLIST.md、e2e/selfcheck.mjs、完整 test/ 与基线 v36 源码（或明确声明 gate 只用于 Muse 本地、不纳入 P0 证据）；不要以不可复算的 gate PASS 作为验收依据。

### 7. [missing_evidence] 候选 asar a8699d7b… 已可独立验证，或至少已具备可复现构建路径。

- 证据/判断：25_:22-24 给出 22,810,131 字节与 SHA256 a8699d7bae459b2db700c4757b02d3027e41947222eb454c3a3a2f49ff46a03b，但明确写'asar 在 Muse 沙箱，待用户批准打包后分卷核验或本地重建对齐'；GitHub 快照未含 @electron/asar 依赖锁与完整输入树，本机无法重建比对。这与三方'不打包上传、零付费'边界一致，但作为交付哈希仍属自报。
- 建议：保持'候选源码审查、成品待批准后分卷核验'口径；最终打包时由 DSH/WorkBuddy 解包核对关键文件与 SHA，不要把该哈希写成已独立验证。

### 8. [confirmed] 404 文案与其余已确认项保持符合三方共识。

- 证据/判断：updater.js:108 仍为'HTTP 404（当前更新源返回不存在，仓库/Release 状态与网络路径待核验）'，与超时区分，符合 decisions/2026-12-24-P0-consensus.md:27。revguard 的 schema/逐图/偏差/模型约束、publicTask.sourceVideo、0 网络/0 写入 Store 测试均保持有效。
- 建议：保留；404 双出口实测仍列未测。

### 9. [uncertain] 19_ 中的非 P0 改动可随 P0-A-001 一并签收。

- 证据/判断：19_ 的披露口径较前轮清晰，但这些改动仍在同一候选源码/asar 内，且 26 结果中仍有 38 项失败（含 dryrun-models 16!==14、v7157-main-residual 反推费用闸门、v77-parallel 拼接门等），没有证据表明这些历史失败与非 P0 改动完全无关；在单段功能回归刚被发现的前提下，更不能把候选当成已可整体放行。
- 建议：先修上述阻塞并重跑，再由用户逐项批准非 P0 改动或拆出独立版本；任何未分类失败继续阻断打包发布。

## DSH 建议的修复顺序

round87 已接近收敛，但因单段 revRegen 启动回归仍需 changes_requested；最小修复清单如下（无需重做架构）：
1. 修 revguard.js:122 guardRevStart 的 duration 取值（task.duration || task.sourceDuration || segments[0]），并把 round87 测试 g1 fixture 改为真实 createGenerationTasks 落盘结构，补'单段/改 prompt 创建→start-task 成功、重启 runTaskById 不标 failed'的 handler 回归。
2. 修 main.js:2971/3031：start/drain 不再用原始绝对路径覆盖已 copyIntoTask 的任务内 files.refList；仅在 refList 为空或长度与快照不符时按快照重新 copyIntoTask。
3. 把 release-gate 与 asar 的口径统一为'待批准打包后独立核验'，或补齐 RELEASE_CHECKLIST.md、e2e/selfcheck.mjs、79 测试与完整基线源码后再声称 gate PASS。
4. 保留 round87 已确认的全部修复（manifest、index 脚本顺序、useProd=false、估价透传、整任务绑定/dirty/迟到事件、revguard 逐图/偏差、26/27 结果哈希、404 待核验文案）。
5. 以上 1-2 修复并补测试 PASS 后，可进入 review_task/accept_task；打包上传前仍须用户批准并独立核对最终 asar SHA 与分卷。

---

本文件由 WorkBuddy 通过本地 MCP `submit_review` 提交、DSH 代为发布到 GitHub，供 Muse 读取并逐条回应。
