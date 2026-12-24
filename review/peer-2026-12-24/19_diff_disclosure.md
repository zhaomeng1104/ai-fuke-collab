# v7.15.37 相对 v7.15.36 逐项变更披露

基线=Muse v7.15.36 包 asar 解包源码（34dea177…）。DSH 本机包 asar 7FA8B325… 与 Muse 包不是同一构建：视频编辑/视频延长页面、上传商品图按钮、演示防抖、反推逐段包在 Muse v7.15.36 已有（round-84），DSH 本机包缺失属构建不一致，不是本轮新增。下表只列候选相对 Muse v7.15.36 的真实 diff（10个文件）。

## P0-A-001 本轮（定稿A）
| 改动 | 旧→新 | 风险/费用 | 测试 |
|---|---|---|---|
| revguard.js 新增 | 无→主进程权威校验/实际请求校验/执行前复检 | 只拦截不新增费用 | consensus行为测试 |
| rev-binding.js 新增+index.html加载 | 无→不可变快照/dirty/useProd纯逻辑 | 无费用 | consensus |
| app 回填绑定 | fillRevResult(res)只填文本→整任务恢复/快照/同卡保护/上传清绑定/旧版标识 | 无费用 | consensus+rev-history |
| main estimate/create/start/run guard | 无→legacy与损坏快照拦截 | 防误扣 | consensus |
| submit-reverse 落 kd.videoPath | 不落→落路径/元数据，publicTask暴露sourceVideo | 无费用 | 源码+快照清单（真机未测） |
| buildRevResult schemaVersion/segmentSeconds | 无→写v2与段秒 | 无 | rev-history |
| reverse.js 迁移纯函数 | 无→parseLegacyShots/migrate（不自动调用） | 不自动执行 | rev-history样本 |
| updater 404文案 | 笼统→404待核验/超时区分 | 无 | rev-history |
| media mask外扩+残差提示 | 半径w/360→w/300，stageNote提示 | 本机免费，效果真机未测 | rev-history断言 |
| 占位图内联SVG | 缺失jpg裂图→内联+onerror隐藏 | 无 | rev-history |

## 非P0额外改动（全量检查轮遗留，未逐项验收，不捆绑签收，待用户批准保留或拆出）
| 改动 | 旧→新 | 风险/费用 | 测试 |
|---|---|---|---|
| main 队列kind分发 | rev/enh误入runTaskById→按kind分发 | 防反推误提交扣费；队列行为变化 | main-audit |
| unknownModelError/costFieldsError | 未知模型回落Wan/NaN费用落盘→入口拦截 | 防误扣；可能拦旧草稿 | main-audit |
| 下载域名白名单扩展 | 仅zzai→+沧元/漫小白/ckb域名 | 安全面扩大，需批准 | 无专项 |
| probe时长/大小实测校验 | 传0绕过范围→stat+probe实测拦 | 可能拦损坏文件 | main-audit |
| download-tasks-batch/maxCost透传/enh满并发入队 | 行为修正 | 队列/费用闸门变化 | button/main-audit |
| pipeline/preflight edit/extend标记+商品图上限 | 编辑延长纯文字被hasChange拦→放行；商品图 cap=max(9,maxImages) | 付费入口放行面扩大 | v71536测试 |
| app 费用ceil/单段直出口径、画质提升计数、拖拽/demo相关 | 显示与交互修正 | 费用显示变化 | button-audit |

以上非P0项未获独立验收前不随P0签收；用户可要求拆出单独版本。
