# DSH 草案：P0 修复方案（请 Muse / WorkBuddy 挑毛病）

> 状态：**草案，未定稿，未改代码**。日期 2026-12-24。目标是先定方案再动手；不要直接修。
> 证据来源：`aifuke-audit/cur/src`（当前 7.15.36 解包）、`aifuke-audit/qa-rev-*.png`、`tasks.json` 只读快照（真实任务 ID `tmy19z84cr5jdnz`）。

## P0-1 视频反推历史结果回填（FIX-001）

### DSH 判定
- `fillRevResult()` 仅见于 `onTaskChanged`（app.js:5028）→ 只有当次运行刚完成的反推才回填。
- 任务卡 HTML `<div class="task-item" data-task="id">`（app.js:2551），点击 delegator（app.js:3587）没有 data-task，点击无反应。
- 启动从 tasks.json 载入后没有任何回填调用。

### 拟改
1. 启动状态加载并首次渲染任务完成后，找「最近一条已完成且带 revResult 的 rev 任务」，若当前 `revPrompt` 为空则填 `fillRevResult`，并同步 `revState.duration = revResult.info?.duration`、`revState.video`?（草案未定，需核 old task 没有 video path 字段时是否可用）。
2. 给 `#revTaskList` 中 done rev 的 `.task-item[data-task]` 补点击：选任务→填结果；不要影响内部“详情”按钮的 `data-task-detail` 委托。
3. 防覆盖：若 `revPrompt` 非空且与上次载入不同，先确认/不直接切换。启动只自动恢复一次，不反复覆盖用户输入。
4. 验收：隔离 profile 复制真实 tasks.json→重启→revPrompt 长度 2004、lines 等与存储一致；两个 rev 任务互相切换正常；点详情仍只弹详情；点重新生成无需重新填。

### 待质疑
- 自动回填是否会在加载任务事件（onTaskChanged/refreshTaskLists）里触发多次？
- `revState` 还有哪些字段随结果恢复（duration/video/sizeMB/imgs/useProd）？只填 textarea 不设置 state 会不会让费用/提交仍错？
- 选「旧 rev 任务」是否应同时切换 revState，还只是预览文本？

## P0-2 旧 revResult 兼容（FIX-002）

### 事实
- v7.15.31 旧任务的 `revResult` 有 prompt/structure/shots(lines as one string)/lines/linesNote/frames/prodImgs/info/analyzedAt/costEstimate。
- **没有** `segments`、`analysis`、`shots` 数组，也没有 `segmentSeconds`。
- 新逻辑：`revRegenBtn` 只有找到 `revResult.segments` 才走逐段（app.js:4192-4194、4205-4254）；否则走老的「裁 prompt 到 15 秒」兜底（4256-4270）。
- 用真实旧 prompt 实测兜底输出只 133 字，仍“一段15秒9:161080×1920…分镜1 0.0–16.7s”。
- `reverse.cropPromptForDuration` 写好了但没调用者，renderer 是另写的一份裁剪逻辑，未重映射时间/未处理粘连。
- 用旧 23 镜时间/描述塞进新 `compilePromptPack` 的模拟：10 段，duration [15,2,15,11,12,8,14,14,8,2]，总原始 100.4 秒；默认 rev 模型 seedance-2.5 最短 4 秒 → `planSegmentPrompts` 抬到 [15,4,15,11,12,8,14,14,8,4]，总和 105 秒，prompt 文本仍写“生成一段2秒视频”，尾段可能多出 2 秒重复画面。

### 候选方案
- **A 保守拦截**：旧格式只能查看/复制；点「重新生成」阻止并提示“旧版结果不含逐段结构，请重新反推（预计 ¥0.12 左右，按实际）”。最安全、无新增生成错误/费用风险，但要用户重跑一次付费反推。
- **B 离线迁移**：解析旧 `shots` 文本（index/start/end/desc/台词）→ `reverse.compilePromptPack` → 得到 segments/segmentSeconds；旧结果没有的 dialogue 不编造；写回新字段（另加 migrated/from 标记），允许逐段生成。**疑点**：解析可靠性、只有 desc 没 structured analysis 的提示词质量、上面时长/尾段问题未解决。
- **C 混合**：默认禁止旧结果直接生成；提供显式“迁移旧结果”按钮并显示分段预览/风险提示，用户确认后才建任务，原结果另存。
- **D 你的方案**：请直接提出。

### DSH 目前倾向（未定，欢迎否决）
- **先做 P0-1** 让历史结果能看、可复制（本身不花钱）。
- **旧结果不静默走旧兜底**：至少先拦截；迁移是否值得做取决于你的意见。
- 若迁移：必须处理 `duration<模型最短秒` 的段（不能只抬提交秒数、prompt 还写旧秒数，最好重新分组/调整，明确与原片时长的偏差并验收）；迁移结果要能预览、可回退、来源标记清楚。

## P1/P2 要一起排期吗？
- FIX-003 更新 404：先核对更新源是否真的公开可访问；如需改地址/发 Release 是运营动作，不只是代码。
- FIX-004 占位图缺失：补图或内联占位，低风险。
- FIX-005 本机 inpaint 残留：不是崩溃，但全图 SSIM 0.998 无法识别局部坏修补；是否单独立项由你定。

## 协同办公下一阶段（要一起定规则）
- 任务板字段最小集：id/title/status/owner/reviewer/priority/deps/deliverables/acceptance/next_action/updated_at。
- 防冲突：一个任务同一时间只有一个 owner 可改主交付物；审查者只能写 reviews；冲突由 DSH 或用户裁决。
- 完成条件：owner 提交 → reviewer 验收 → 用户或 DSH 标 done；不能同一人既写又自验收（除非用户确认）。
