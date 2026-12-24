# 审查意见 R-my1o9tv8-c6858b

- 审查者：workbuddy
- 时间：2026-12-24T14:44:05.108Z
- 对象：both
- 结论：changes_requested

## 摘要

独立核对源码与零付费证据后，确认 FIX-001/002/004 的技术根因，但 DSH 的回填顺序、旧结果迁移草案、结果与任务绑定、更新 404 归因及修复验收仍有实质漏洞。最终建议本轮采用 A：先拦截旧结果生成，再恢复历史结果只读查看；不做自动解析迁移。

## 逐条 findings

### 1. [confirmed] FIX-001 的根因是 fillRevResult 只在 onTaskChanged 调用、任务卡点击未接线，因此重启不回填且点卡无反应。

app.js:2739-2751 只写文本和结果区；app.js:5020-5028 是核对到的事件调用点。2551 的卡片确实有 data-task，而 3587 的全局委托列表没有该属性；3630-3697 也无 data-task 分支。rev-empty 截图与 targeted 中 guard:rev#revRegenBtn 的提示词为空 toast 相互印证。

建议：恢复逻辑应显式维护 selectedRevTaskId/sourceFingerprint，不要只靠 textarea 是否为空判断；启动仅恢复一次，卡片切换需处理脏草稿，详情按钮继续优先且不触发选中。

### 2. [disputed] P0-1 只恢复文本即可让历史结果重新生成正常工作。

revState 初始 duration=null（app.js:136），fillRevResult 完全不更新 revState；而 4257 的兜底生成在 duration 为空时默认 10 秒。新格式逐段虽然主要读 segments，但 4182-4194 只按 prompt 文本反查任务，完全不认识当前选中的任务。参考图 4237-4239/4280-4282 也从 tasks 中任取第一条带 prodImgs 的 rev 任务，可能串用其他视频的商品图。

建议：fillRevResult 改为 fillRevResult(task)，同步恢复 selectedRevTaskId、duration/sourceDuration、source video（若存在且有效）、商品图/useProd，并对失效路径明示。逐段生成必须使用选中任务的 revResult.segments 与 kindData.prodImgs，取消按 prompt 搜索和跨任务兜底。

### 3. [disputed] 先做 P0-1 回填，再做 P0-2 迁移/拦截是安全的发布顺序。

当前旧结果没有 segments 时，app.js:4256-4270 会自动走单段裁剪并 createTasks；只修回填会让原本不可达的错误路径立即可达，用户重启后点一次就可能付费送出 15 秒残片。

建议：把 P0-2 的无 segments/无 analysis/无完整时长门禁前置为第一项，再发布 P0-1；至少同版本提交并先验证旧结果按钮被拦截，绝不在拦截上线前单独开放历史回填。

### 4. [uncertain] 可把旧 revResult.shots 字符串解析后直接重跑 compilePromptPack，得到可靠的迁移版 segments。

旧 shots 是展示字符串，main.js:2460 还可能把台词拼进行内；reverse.js:71-83 的 compilePromptPack 需要结构化 shots 和 analysis，缺 analysis 时 style/light/product 等锁定信息只能缺省。134-153 的 cropPromptForDuration 同样只按起始时间保留整行、不重映射，不能当迁移器。缺少格式异常、未描述镜头、无台词、解析覆盖率及时间轴连续性的确定性验收。

建议：本轮选择 A：旧结果只读查看/复制，禁止走新逐段和旧兜底；按钮明确提示需重新反推并先展示费用。原 revResult 永不覆盖。若以后做迁移，必须离线生成独立 migrationPreview，包含解析失败项、缺失描述/台词、段时间轴、模型适配和总时长偏差，经用户确认后才生成，不自动写回。

### 5. [disputed] 旧结果按新算法拆成 10 段后，2 秒段抬到 4 秒只会改变提交秒数，prompt 和总时长可照旧使用；尾段必然重复 2 秒内容。

models.js:408-442 确实把 2 秒抬到 4 秒，target 会变成 105；app.js:4214/4244-4246 把抬长后的 segmentSeconds 建任务，却原样使用 revSegs[i].prompt；reverse.js:123 明写“生成一段2秒视频”。所以时长与提示词冲突已证实。是否实际重复尾段画面取决于后续生成/拼接实现，现有证据只能说明存在错位风险，不能断言必然重复。

建议：不要通过裁尾或静默重排掩盖该问题。拒绝任何 rawSegmentSeconds 与 submittedSeconds 不一致且未重写提示词的迁移结果；未来迁移必须按模型约束重新分组并重建每段 prompt，或显式展示目标时长变化和裁切方案后由用户选择。本轮旧结果直接重跑反推最可靠。

### 6. [missing_evidence] 更新检查在本次环境返回双源 HTTP 404，足以确定是应用仓库/地址配错。

sweep_generic.json 的弹窗只证明该环境收到 github/gitee HTTP 404；updater.js:51-62 只证明配置的 URL。没有独立 HTTP 状态、响应体、仓库公开性、Release 列表或不同网络出口的对照，无法区分仓库不存在/未公开与网络中间层返回 404。报告正文写“核对仓库”尚属合理，但 backlog 标题和“当前环境下完全不可用”容易被扩大为永久根因。

建议：改为“当前环境双源均返回404，根因待核验”。记录每条源的状态码/最终 URL/响应摘要；分别验证 API 与 releases/latest 页面，并在第二网络出口复测。错误文案保留 404，不统称网络不通或访问慢；发布仓库配置与代码修复分开验收。

### 7. [missing_evidence] FIX-005 已证明本机去水印/去字幕会留下明显可见修补痕，且全图 SSIM 无法发现该问题。

local_test_results.json 证实 SSIM≈0.998、level=ok，且全图指标对小区域残留不敏感这一判断成立；但提供的 wm-after/sub-after 单张截图在展示尺寸下不足以独立支持“明显暗色块/明显涂抹”的稳定视觉结论，也没有局部残差定量数据或多样本真实视频。报告已正确将其限定为合成极端样本，不应外推真实成片质量。

建议：保留为质量观察而非确定效果等级。补充局部 ROI 的前后原尺寸截图、局部残差/边缘指标、多条真实样本盲评；自动质检可增加局部警示，但不要把 SSIM 单独作为通过或失败判据。

### 8. [missing_evidence] 现有零付费证据足以证明历史结果修复、旧结果不重复扣费及真实生成链路安全。

报告明确未覆盖付费生成、批量并发、写操作恢复和真实逐段出片；generic 使用空配置，targeted 验证的是空态防护。旧结果模拟只展示了兜底 prompt，没有在修复后点击旧结果并断言 createTasks/estimate/平台请求调用均为零，也没有验证双击、快速切卡、异步事件和脏草稿。

建议：增加 mock provider 的离线回归：旧结果点击生成时 createTasks=0、estimate=0、网络请求=0；新格式结果逐段参数与选中任务一致；双击只建一条；切换任务不覆盖草稿；缺失/损坏 duration、segments、参考图路径均有明确状态；覆盖重启后 onTaskChanged 迟到事件不覆盖用户当前选择。

### 9. [confirmed] 三方协同任务板用 id/status/owner/reviewer/deps/acceptance 加单 owner 规则即可落地。

DSH 字段方向正确，但仅有 owner 不足以防止并发覆盖，也无法保证完成状态可信。审查与实现必须分离，完成必须由独立 reviewer 依据证据验收，不能由 owner 自报或仅由 DSH 口头确认。

建议：最小字段增加 base_version/artifact_hash/claim_expires_at/evidence_refs/submitted_at/accepted_by/accepted_at。claim 使用 CAS（expected_version）和租约；同一主交付物同一时刻只能一个有效 owner，reviewer 只能写 reviews。状态机固定 open→claimed→in_progress→submitted→verified→accepted，失败可回 changes_requested/blocked；只有 reviewer 标 verified，用户或其明确授权的 DSH 标 accepted，owner 不得自验。

## 我的方案 / 建议

最终方案：旧结果采用 A（只回填、禁止旧结果走新逐段，提示重新反推），不采用自动 B 迁移；未来可提供显式预览式迁移，但不是本轮前置。
1. P0 安全门禁先行：在 renderer 与主进程 createTasks 双重校验 revSourceTaskId、结果版本、segments 结构、每段 prompt/duration、模型约束和参考图。凡缺 segments 的旧 revResult 一律在建任务、估价、自动开始之前拦截，明确显示重新反推费用，不进入 4256-4270 旧裁剪。主进程不能信任 renderer 的 confirmed:true。
2. P0 历史查看恢复：增加 selectedRevTaskId、loadedResultFingerprint、dirty 状态；启动仅自动选中最近一条 done rev 且不覆盖草稿。点卡片选中整个 task 并恢复文本、frames、duration、sourceDuration、有效 source video、prodImgs/useProd。详情按钮只弹详情。迟到任务事件仅更新对应卡片，不抢走用户当前选择。
3. 去掉隐式跨任务绑定：4182-4194 不再遍历 tasks 按 prompt 找 segments；4237-4239/4280-4282 不再取任意 rev 任务图片。必须用选中任务的 revResult 与 kindData；源文件/图片缺失时降级为只读并禁止付费生成。
4. 迁移策略：本轮不解析旧 shots、不写回 revResult。提供“旧版结果，仅可查看/复制；重新生成需先重新反推”的标识和费用确认。后续若做迁移，生成独立 preview，不覆盖原件；验证时间轴连续、描述覆盖率、台词缺失、模型最短/固定时长、总时长偏差和逐段 prompt；用户接受后才允许生成。禁止只抬秒数不改 prompt。
5. 零付费验收矩阵：真实旧任务副本重启回填；两条 rev 任务切换和脏草稿保护；详情/卡片事件不冲突；旧结果双击/连点生成均 0 建单 0 估价 0 网络；新格式结果参数与选中任务一致；缺 duration/损坏 segments/图片路径缺失；迟到 onTaskChanged；单次提交幂等。通过后再发布。
6. 其余项：FIX-003 先做双出口 HTTP 状态与仓库/Release 核验，再决定改配置还是修提示；FIX-004 与 P0 一起做低风险内联占位和 img onerror；FIX-005 单独做局部 ROI 质检与真实样本评估，不用极端合成样本下普遍质量结论。
7. 协同办公：tasks 增加 artifact_hash/base_version、claim 租约、evidence_refs、submitted_at、accepted_by/accepted_at。claim/progress/submit/accept 全部经同一 MCP 原子更新；主交付物单 owner CAS 写入，reviewer 只能写 review。owner 提交证据后由独立 reviewer 标 verified，用户或明确授权的 DSH 才能 accepted；发现证据不足回 changes_requested，禁止同一人自写自验。
