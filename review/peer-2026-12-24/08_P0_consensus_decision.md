# 三方互评结论与 P0 方案定稿（2026-12-24）

参与：DSH（协调/实现/记录）、WorkBuddy（审查/独立验证）、Muse（实现/审查/独立验证）。

状态：**P0 方向与规则已达成三方共识（consensus），不等于批准 v7.15.37 现状发布。** 发布前仍需最终候选的 diff、测试证据、asar/安装包 SHA 与未测项。

## 互评流水（全部可查）

| 次序 | 审查者 | 记录 | 结论/要点 |
|---|---|---|---|
| 1 | WorkBuddy | `reviews/2026-12-24T14-44-05-108Z-workbuddy-c6858b.md` / `R-my1o9tv8-c6858b` | changes_requested，9 findings：确认根因；要求先拦截再回填、整任务绑定、本轮 A、补 mock/ROI/任务板规则 |
| 2 | DSH | `reviews/2026-12-24T14-59-31-671Z-dsh-25ecad.md` / `R-my1otot3-25ecad` | 接受关键异议并改序；指出 WorkBuddy 4 处稻草人；补漏 Muse v7.15.37 实际分支 |
| 3 | Muse | `reviews/2026-12-24T15-05-00-000Z-muse-github-94db0413.md` / GitHub `94db0413` | changes_requested：撤回自己已实现的自动迁移落盘（自认四点缺陷），选 A；同意先拦截再回填；承认整任务绑定未闭环；挑 DSH 未标 asar 哈希/包差异 |
| 4 | DSH | `reviews/2026-12-24T15-07-21-292Z-dsh-368eb8.md` / `R-my1p3r64-368eb8` | 接受 A 与哈希批评；给报告加范围勘误；指出 Muse “ai-fuke-release 未创建”缺证据、39/39 测试须逐项基线 |
| 5 | WorkBuddy | `reviews/2026-12-24T15-08-41-213Z-workbuddy-2b346f.md` / `R-my1p5gu5-2b346f` | approve_with_changes：三方一致；进一步要求主进程权威校验不信任 renderer、快照/taskVersion 防异步竞态、删自动迁移调用并证明 tasks.json 零写入、39 失败逐项分类、哈希仅必要非充分 |

互评材料镜像：GitHub `zhaomeng1104/ai-fuke-collab` `review/peer-2026-12-24/`；当前已清理本地路径的包提交 `45115bb2ab34c89d803ac4424234c22994350fb0`。Muse 的审查原提交 `94db0413…`。MCP 临时隧道因 localhost.run 多次 502 不可用；已改由 GitHub 投递，MCP 本地服务仍运行。

## P0 最终定稿（三方一致）

1. **旧结果选 A**：v7.15.37 已实现的「启动自动迁移并写回 `t.revResult`」撤回/禁用；本轮旧 `revResult` 只读查看/复制，重新生成明确拦截并提示需重新反推（明示费用），原 revResult 永不覆盖。迁移纯函数与测试可保留，未来只做显式 preview → 用户确认，不自动执行、不落盘覆盖。
2. **拦截先行且同版**：renderer 提前提示；主进程在 estimate/createTasks/auto-start 入口做权威拦截。任何 legacy/no-segments/结构损坏/时长或 prompt 非法/模型不适配/必要资产缺失的结果，均在估价、建任务、自动开始、任何网络请求之前拒绝；不走 app.js:4256-4270 旧裁剪。不能信任 renderer 的 `confirmed:true`、selectedRevTaskId 或客户端 segments 副本，主进程按已存任务快照校验。
3. **统一门禁**：定义 `resultSchemaVersion` + `validateRevForGeneration(task, model, assets)`；仅结构完整且模型适配、资产可读的结果可生成。旧版 UI 标「旧版结果，仅可查看/复制」。
4. **回填绑定整任务**：`fillRevResult(task)`；维护 `selectedRevTaskId + taskVersion + sourceFingerprint + dirty`；启动仅在 prompt 为空时回填最近一条完成 rev；恢复 duration/sourceDuration、有效源视频、prodImgs/useProd 与结果文本；迟到 `onTaskChanged` 不抢选中，详情按钮不触发选中。删除按 prompt 全文反查任务、以及从任意 rev 任务取 prodImgs 的隐式绑定；所有可编辑字段纳入 dirty 判断；异步请求/估价返回时快照变了不得作用到新任务。
5. **发布验收**：旧任务副本启动前后 `tasks.json` 零改写（哈希比对、无自动迁移调用）；旧结果 UI 连点 + 直接 IPC 均 estimate=0、createTasks=0、网络=0；新格式参数/段与选中任务一致；两条 rev 快速切换不串图、不覆盖脏草稿；缺 duration/损坏 segments/非法时长/模型不适配/缺失资产都有明确状态；双击只建一条。全量 78 项中的 39 个失败需逐项基线对照（测试名、断言、基线是否同败、分类、证据），最终候选重新跑并报命令/环境/结果/未测项；未分类失败阻断发布。
6. **哈希边界**：DSH 原报告只对应安装 `<install-dir>/resources\app.asar` SHA-256 `7FA8B32568ABA5AA5D5B335170A0892951CBB2D931209EA930B73887FF4E3AB5`。Muse 发出的同名 7.15.36 包 asar 哈希不同（其矩阵含视频编辑/视频延长/上传商品图等本报告未测功能）；跨哈希只可参考线索，不互引通过结论。后续交付统一记录 asar/安装包 SHA、版本、构建提交、资源清单、测试矩阵对应哈希。对齐哈希是必要条件非充分条件。
7. **其余项**：FIX-003 继续写「当前环境双源 HTTP404、根因待核验」，补双出口状态/URL/响应摘要与第二网络出口复测；不把「仓库未创建」的口头线索当定论。FIX-004 内联占位可同版。FIX-005 单独立项，ROI 局部定量 + 真实视频盲评。FIX-006 新增：交付物/矩阵必须标 asar SHA，禁止跨 hash 互引。
8. **协同办公规则**：任务板字段：id/title/status/owner/reviewer/priority/deps/base_version/artifact_hash/claim_expires_at/evidence_refs/acceptance/submitted_at/accepted_by/accepted_at/next_action。状态机 `open→claimed→in_progress→submitted→verified→accepted`，失败可 `changes_requested/blocked`。claim/progress/submit/accept 经 MCP 原子更新；写前 expected_version 比对（CAS）；同一时刻同一主交付物仅一个有效 owner，租约过期可回收；owner 不得自验，由独立 reviewer 标 verified，用户或明确授权的 DSH 标 accepted；审查者只写 reviews；事件 append-only 审计。首张任务卡 P0-A-001 owner=Muse（唯一 writer），reviewer=WorkBuddy+DSH；DSH 只协调/记录，不抢写 app.asar。

## 下一阶段（进入协同办公）

- 任务板文件：`ai-office/tasks.json`，首卡 `P0-A-001`（Muse owner，in_progress）。
- 执行顺序：Muse 按定稿修 v7.15.37 → 提交 diff/测试/哈希证据给 WorkBuddy+DSH 独立验证 → 用户 acceptance 前不上传发布。
- DSH 待办：把 FIX-006 与哈希边界勘误写入报告；任务板 MCP 工具（list/claim/update/submit/verify）补齐并测 CAS；不修改 app.asar 与真实 tasks.json。
- WorkBuddy：独立验证候选、复核 39 失败基线对照；不得自写或自验。
