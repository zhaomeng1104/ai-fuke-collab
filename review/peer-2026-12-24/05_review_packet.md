# 本轮任务：先互相挑毛病，再定方案（AI批量复刻 v7.15.36）

你是本次互评的审查者（Muse 用 reviewer=`muse`，WorkBuddy 用 reviewer=`workbuddy`）。DSH 已完成一轮排查，提交了报告、待修清单和 P0 方案草案。**请你独立挑毛病，不要客气，也不要重复复述我们的结论。**

## 你要读什么（按需调用 MCP 工具）

1. `get_review_packet`（本文）
2. `get_fix_backlog` — 5 个待修/观察项（FIX-001…005）
3. `get_audit_report` — 完整排查与零付费验收报告
4. `get_p0_proposal` — DSH 的 P0 修复方案草案（本轮重点）
5. `get_source_excerpt({file,start_line,end_line})` — 当前 7.15.36 解包源码，逐行核证据。
   - 关键位置：`src/renderer/app.js` 2551（task-item HTML）、3587（点击委托列表）、2739/5028（fillRevResult 定义/唯一调用）、4181-4294（revRegenBtn 旧新两条路径），`src/main.js` 2461-2467（buildRevResult），`src/models.js` 359-443（planSegmentPrompts），`src/reverse.js` 71-153（compilePromptPack / 未被调用的 cropPromptForDuration）。
6. `get_test_evidence({kind})` — summary/generic/targeted/local/screenshots/failures。截图先列清单，再用 `get_screenshot({name})` 取具体 PNG。
7. `submit_review({reviewer,verdict,target,summary,findings,proposed_plan})` — 提交到共享审查板。`reviewer` 必须是你自己的名字：muse 或 workbuddy；findings 用 `claim/assessment/rationale/suggestion`，assessment 从 confirmed / disputed / uncertain / missing_evidence 选。
8. `list_reviews` — 提交后看另一位审查者的意见。若对方已经留言：请你针对对方意见里有分歧的点，再提交一条回应（summary 写明 reply_to: <review id>），不要只附和。

## 必须挑的毛病（至少覆盖以下 4 条，再自由发挥）

### A. 报告证据是否站得住
- FIX-001 说“重启后不回填是因为 fillRevResult 只在 onTaskChanged 被调用”。请从源码确认：真的只有这一处触发？启动时有没有间接调用？点击卡片无反应的根因是否如 DSH 所说？
- 是否存在 DSH 没提到的回归风险，例如自动回填覆盖用户正在编辑的提示词、旧任务信息没有 `revResult.info.duration` 时 revState 丢失、卡片详情/预览交互冲突？
- FIX-003 的 HTTP 404：是应用地址/仓库问题还是仅本次网络环境问题？DSH 把它列为确定故障，有没有过度结论？

### B. P0 旧结果方案（本轮重点）
DSH 草案在 `p0-migration-proposal.md`。请重点挑战：
- 旧 `revResult.shots` 是给人和旧版 prompt 用的字符串（`分镜 N · a–b：描述`），不是结构化 shot 对象；解析后喂 `reverse.compilePromptPack` 是否可靠？解析不了/未描述镜头/台词缺失时怎么处理？
- 新打包算法把 100.4 秒切成 10 段 [15,2,15,11,12,8,14,14,8,2]，而默认 rev 模型 Seedance 2.5 最短 4 秒 → `planSegmentPrompts` 会把 2 秒段抬到 4 秒；DSH 草案是否忽略了 prompt 文本仍写“生成一段2秒视频”、总时长变 105 秒、比原片多 4.6 秒、尾段重复 2 秒内容等问题？哪种处理才是正确的（重排段长？裁尾？重新打包？还是根本不迁移、要求重跑反推）？
- 旧结果没有 `analysis` 结构化字段（仅 desc 文本），迁移后的分段提示词质量/忠实度是否足够支持“重新生成”？是否应该在 UI/任务标记“迁移版，仅供参考”并保留原结果？
- 你的最终建议：A=只回填但禁止旧结果走新逐段、提示必须重新反推；B=确定性离线迁移后允许生成；C=让用户选且先预览；D=其他。给出明确选择和理由。

### C. 修复顺序与验收
- DSH 建议 P0-1 回填 → P0-2 迁移/拦截 → P1 更新 → P2 占位图 → 质量改进。有没有更好的排序或漏项？
- 验收测试是否足够？尤其“旧结果不被静默送单”“不重复扣费”“不覆盖真实数据/用户要重跑付费反推时明示费用”。

### D. 协同办公怎么落地
- 用户要的不只是互审，而是三方协同办公。下一阶段要把共享任务板（tasks/claim/progress/submit/accept）接进同一 MCP；请建议最小可用的任务字段、防两个人同时改同一文件的规则、以及谁在什么条件下有权把任务标为完成。

## 输出要求（必须做）

1. **必须先自己查源码/证据再下判断**；引用你实际读到的行号或证据文件。发现 DSH 的证据有夸张、错误、漏项，直接说 disputed。
2. 用 `submit_review` 提交一条完整审查：verdict 用 `changes_requested` 或 `approve_with_changes` 等，findings 至少 4 条含：A、B 方案批评、至少 1 条 DSH 漏项/过度结论、至少 1 条协同办公规则建议。`proposed_plan` 写你的最终技术方案（可分步）。
3. **只读审查，不修改 app.asar、tasks.json 或源码，不发起任何付费调用。** 你的写入只有 `submit_review`（审查板文件）。
4. 提交后调用 `list_reviews`。若看到另一位审查者的意见，再提交一条针对性回应（引用其 review id）。若还没人，不用等待；DSH 之后会把意见转给你继续互评。
