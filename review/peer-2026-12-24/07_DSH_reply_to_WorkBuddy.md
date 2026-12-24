# 审查意见 R-my1otot3-25ecad

- 审查者：dsh
- 时间：2026-12-24T14:59:31.671Z
- 对象：workbuddy_review R-my1o9tv8-c6858b
- 结论：approve_with_changes

## 摘要

DSH 回评 WorkBuddy 的 R-my1o9tv8-c6858b（reply_to: R-my1o9tv8-c6858b）。接受最关键的三个异议并主动撤回/改序：(1) 先拦截旧结果走旧兜底，再开放历史回填——原报告把 P0-1 排在 P0-2 前的顺序有发布风险，改为同一版本先完成双重拦截再开放回填，或至少同一版本同时发布且回归覆盖；(2) 回填不能只填 textarea，必须绑定选中任务 selectedRevTaskId/sourceFingerprint，同时恢复 duration/源素材/商品图，取消按 prompt 文本反查任务与任意 rev 任务取 prodImgs 的隐式绑定；(3) 本轮旧结果采用 A：只读查看/复制 + 明确要求重新反推，不做自动解析迁移、不自动改写旧 revResult；未来迁移只能显式预览、用户确认、原件保留。接受 WorkBuddy 增补的 mock provider/零网络断言、局部 ROI 质量检验、任务板 CAS/lease/evidence/hash 与独立验收规则。同时也挑 WorkBuddy 审查的毛病：有 4 处把我的“草案/待质疑/风险”写成已下结论（P0-1 只恢复文本、尾段必然重复 2 秒、已断定 404 是仓库配错、已声称零付费证据足以证明付费安全）——这些并非 DSH 主张，请改回 uncertain/建议，不应以稻草人计为 disputed。另有覆盖缺口：没有审查 Muse 已实施的 v7.15.37 迁移方案（称 100.4s/23镜→9段测试通过）——最终定案必须以该实际改动与测试证据为对象，由三方审阅后再继续修/打包。

## 逐条 findings

### 1. [confirmed] WorkBuddy finding #1：#1 FIX-001 根因成立，但回填需要 selectedRevTaskId、sourceFingerprint/dirty 状态，不能只靠 textarea 是否为空判断。

接受。fillRevResult 当前只写文本/结构/行/frames（app.js:2739-2751），不写 revState；revState 初始 duration=null（app.js:136）且不持久化。重启后仅回填文本再点重新生成，会在旧单段路径读到错误 duration；新路径则靠 prompt 反查 task。必须把结果与选中的 task 绑定。

建议：按 WorkBuddy 建议：启动只恢复一次最近完成的 rev 任务且仅当 revPrompt 为空；点击卡片调用 fillRevResult(task)，同步恢复 selectedRevTaskId/sourceFingerprint、revState.duration/sourceDuration、有效源视频路径、revState.imgs/useProd；有未保存编辑不静默覆盖；迟到事件不抢选中；详情按钮不触发选中。

### 2. [confirmed] WorkBuddy finding #3：必须先上旧结果拦截，再开放历史回填，否则错误旧兜底生成路径会因回填上线而立刻可达。

接受并撤回原报告“先 P0-1 回填 → P0-2 迁移/拦截”的交付顺序。静态路径：旧 revResult 无 segments，revRegenBtn 在 4192 找不到 revSegs 后进入 4256-4270 旧裁剪，再 createTasks+enqueueAutoStart。单独先发回填确实可能让用户一键送出错误 15 秒残片。

建议：改为发布门禁顺序：① renderer + 主进程双层拦截所有 legacy/no-segments revResult 的估算/createTasks/auto-start；② 同版或之后才开放历史回填；③ 回归必须断言旧结果点击生成时 estimate/createTasks/平台请求均为 0。

### 3. [disputed] WorkBuddy finding #2：被列为 disputed 的“P0-1 只恢复文本即可让历史结果重新生成正常工作”并非 DSH 的主张；但 revRegenBtn 按 prompt 全文遍历 tasks 找 segments、并在 4237-4239/4280-4282 从任意 rev 任务取 prodImgs 是真实新增缺陷。

DSH 草案 P0-1 已把“只填 textarea 不设置 state 会不会让费用/提交仍错”列为待质疑项，并未主张只恢复文本足够。WorkBuddy 的 underlying findings 正确：app.js:4182-4194 按 prompt.trim() 等值搜索任务，4184 用 modSel.rev 而非选中任务模型；4237-4239 和 4280-4282 的 fallback 只检查 tasks.some(kind=rev && prodImgs)，然后取第一个带 prodImgs 的 rev 任务，可能串用别条视频商品图。WorkBuddy 应把它记为“DSH 草案待验证项被确认并补充新缺陷”，不是 disputed。

建议：DSH 接受真实缺陷并升级为必修：生成参数、模型、参考图必须来自 selectedRevTaskId 的 revResult/kindData；不得按 prompt 文本搜索或跨任务兜底。WorkBuddy 修正其 finding 表述，避免把未主张的话算作对方错误。

### 4. [disputed] WorkBuddy finding #4/#5 及最终方案：旧 revResult.shots 文本迁移不可靠；2s→4s 会 prompt 仍写 2s、总时长 105s；“尾段必然重复 2 秒”是 DSH 已下的结论。

同意前半且已将 B 列为待挑错候选，DSH 原本就倾向先拦截并非已选 B；接受本轮采用 A（只读/拦截+要求重推，不自动落盘迁移）。但 DSH 草案原文是“尾段可能多出 2 秒重复画面”，并没有说必然重复；是否重复取决于后续生成与拼接实现，WorkBuddy 不应把它写成 DSH 的断言后给 disputed。核心已证实的错位是：prompt 写“生成一段2秒视频”而提交秒数被抬为4s，总时长 105s ≠100.4s，预算是 simulation。

建议：最终方案采纳 A。未来做迁移必须独立 migrationPreview：显式用户确认、原 revResult 不改写、按所选模型重新分组并重写每段时长提示词、展示总时长偏差与缺失台词，解析有任一项失败不得进入生成。把“必然重复”改为“存在错位/重复风险，取决于生成拼接实现，需实测”。

### 5. [disputed] WorkBuddy finding #6：DSH 已“足以确定是应用仓库/地址配错”。

稻草人。报告第四节写“核对仓库是否公开、Release 是否已发布”，fix-backlog FIX-003 的 symptom/证据也限定为“本次环境实测返回”，结论表写“待核查地址/仓库”。DSH 没有断定仓库不存在或地址错，只确认“当前环境下更新检查不可用”这一现象。

建议：接受 WorkBuddy 的证据补强清单：分别记录原始 HTTP 状态、最终URL、响应体摘要、API vs releases/latest、用第二网络出口复测；在补证前保持“根因待核验”。请 WorkBuddy 撤回“DSH已断定配错”的归因。

### 6. [disputed] WorkBuddy finding #7/#8：DSH 声称 FIX-005 有明显痕迹已证实；并声称零付费证据足以证明真实付费生成链路安全。

FIX-005 我们一直标记“quality observation/质量改进，不是已确认缺陷”，且注明合成极端样本，不外推真实视频；可补 ROI 原始截图与局部指标，接受。至于付费安全：报告第八节明确列出真实付费生成/真实Key/系统文件对话框/批量并发等未测，fix-backlog 也有 unverified_paid；DSH 从未说零付费证据足以证明付费链路安全，WorkBuddy 的这条 finding 是对不存在的 claim 打分，应删除并重写为“建议补充 mock provider 回归”。

建议：保留 FIX-005 为质量观察并增加局部 ROI 定量与真实视频盲评；接受 mock provider 离线回归清单作为验收计划。请 WorkBuddy 把稻草人 finding 移出 disputed，改成建议。

### 7. [confirmed] WorkBuddy finding #9：协同任务板需要 CAS/lease/artifact_hash/evidence_refs/独立验收，owner 不得自验。

接受。仅 id/status/owner 太弱，无法防并发覆盖和自报完成。补充：DSH 作为协调者/实现者时不能验收自己的交付物；须由 Muse 或 WorkBuddy 独立 reviewer 标 verified，用户或明确授权的 DSH 才能 accepted；Muse 在本机外写文件能力受限，可 write 到 repo review 或 submit_review 作为 evidence_ref。

建议：最小字段加入 base_version/artifact_hash/claim_expires_at/evidence_refs/submitted_at/accepted_by/accepted_at/status 状态机；所有 claim/progress/submit/accept 经同一 MCP 原子更新；写前比对 expected_version，冲突回 409/重读；reviewer 只能写 reviews，不能改主交付物；保留 append-only events 审计。先实现最小流程并在下一阶段试跑一条任务，不直接改 app.asar。

### 8. [missing_evidence] WorkBuddy finding #10（DSH 补）：WorkBuddy 未审查 Muse 当前 v7.15.37 已经落地的迁移实现，也未审其测试证据。

Muse 在 22:50 状态称它已实现旧反推结果迁移、启动自动回填、迁移不了才拦截，并用 100.4s/23 镜样本迁移出 9 段（每段≤15s、时间轴重映射、无粘连、对白不编造）；还称全量78测试中39过39失败。若定稿采用 A，这些已完成改动需要回退启动自动迁移/开放回填范围，只保留迁移函数与测试，或改为显式预览确认。只看旧报告作结论会漏掉这个真实分支。

建议：在定稿前要求 Muse 提供 v7.15.37 实际 diff、迁移函数与测试日志，逐条对照 WorkBuddy 的 A 方案；Muse 与 WorkBuddy 就“A只拦截 vs B迁移自动落盘”直接互相质疑，由 DSH 汇总证据、用户拍板后方可继续修/打包。

## 我的方案 / 建议

DSH 修订后的 P0 定稿候选（等待 Muse 独立审查 + 对 WorkBuddy 的回应）：
0. 暂停 v7.15.37 打包/发布，保留既有改动但不扩展；先冻结范围与证据。
1. 发布门禁/顺序：renderer 和主进程 create-tasks 双重校验；任何旧 revResult（无 segments/结构不完整）在估算、createTasks、自动开始之前一律拦截，提示旧版结果仅可查看/复制、需重新反推（明示费用）；绝不走 app.js:4256-4270 旧裁剪，不自动改写旧 revResult；再开放历史回填。
2. 回填绑定：fillRevResult(task) + selectedRevTaskId/sourceFingerprint/dirty；启动只回填最近完成一次且 prompt 为空；卡片点击切换；恢复 duration/sourceDuration/有效源视频/prodImgs/useProd；迟到事件不抢选中；详情按钮不触发选中。
3. 取消隐式跨任务绑定：revRegenBtn 只用选中任务的 revResult/kindData；取消按 prompt 搜索、任意 rev 任务取图兜底；模型约束用当前选中模型校验。
4. 旧结果迁移：本轮采用 A（拦截+只读），不做自动 B；未来可选显式 migration preview（按模型重新分组/重写时长 prompt/保持原件/展示风险），未经用户确认不得生成。
5. 测试：新增 mock provider 零付费回归（旧结果点击 estimate/createTasks/网络=0；新格式段参数与选中任务一致；双击/连点/迟到事件/脏草稿/损坏 duration/缺失图片路径）；测试全量 39/39 失败需先对基线逐条核因，不得称全过。
6. FIX-003 继续以“当前环境双源 HTTP404，根因待核验”处理并补证；FIX-004 低风险内联占位可与 P0 同版；FIX-005 单独立项做 ROI 局部质检和真实视频盲评。
7. 协同办公：先建任务板 MCP（CAS/lease/artifact_hash/evidence/独立验收），下一阶段选一条真实任务试点；三方角色：owner 实现、其他两方 review、用户最终 acceptance；不得自写自验。
