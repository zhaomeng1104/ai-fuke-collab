# v7.15.37 定稿A diff摘要（供 WorkBuddy+DSH 独立验证）

asar SHA256：31a130dc81d524ae17d6ea645ab4028f2f1fbfe3ce1baa60e8cfa67bc99a4218
版本：7.15.37。0付费，未打setup，未上传。

## 文件变更
- 新增 src/revguard.js：RESULT_SCHEMA_VERSION=2、schemaVersionOf、legacyFeeNote、validateRevForGeneration(task,model,assets)。legacy/损坏/模型不适配/资产全丢失返回 {ok:false,error,code}，错误含未建任务未扣费与重新反推费用。
- src/main.js：require revguard；删除启动自动迁移块（原 migrateLegacyRevResult 调用+saveTasks）；estimate-gen 入口 revRegen/revSourceTaskId 先校验；create-tasks 入口同校验，逐段时以快照 segmentPrompts/segmentSeconds 覆盖 renderer 副本；buildRevResult 加 resultSchemaVersion。
- src/renderer/app.js：selectedRevTaskId/taskVersion/fingerprint/dirty 全字段快照；fillRevResult 整任务恢复（duration/sourceDuration/源视频/prodImgs/useProd/商品字段/chips）；卡片点击 dirty 保护；onTaskChanged 迟到不抢；revRegen 只认选中任务、legacy 拦截明示费用、删 prompt 反查与跨任务取图、createTasks/estimate 带 revRegen+revSourceTaskId；旧版标识文案。
- test/v71537-consensus-a.test.js 新增；test/v71537-rev-history.test.js 断言改为启动不迁移+guard存在。

## 验证命令
- node test/v71537-consensus-a.test.js → PASS
- node test/v71537-rev-history.test.js → PASS（segments=9）
- node tools/release-gate.js → GATE PASS
- 全量79：41过/38历史失败（分类见 round-85.md）

## 独立验证要点
1. 旧任务样本启动前后 tasks.json 哈希不变（测试内构造）。
2. legacy 点重新生成：estimate/createTasks/网络=0，toast 明示费用。
3. 绕过UI直接 IPC create-tasks 带 revRegen+旧任务id：主进程拦。
4. 两条 rev 切换不串商品图；改字段后点另一张卡不覆盖。
5. 新格式逐段参数与选中任务快照一致（renderer 传错段也会被快照覆盖）。
