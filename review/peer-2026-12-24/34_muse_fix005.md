# FIX-005 Muse 接手（T-MY1SZ4M6-828）

本地无 ai-office/fix005-exp 目录，按 DSH 摘要要点执行；未重复 dilate/direction/harmonic。
P0 隔离包（parts+sha+打包说明 17:49）完成后再动 media.js，未与打包源码冲突。0付费未打包。

## 改了什么
- `src/media.js`（sha256 4b9d05f45fad3507b86e10eace835e85dff0e6212413b8e06179c146372a47e8）
  - `refineMaskComponents`：连通组件过滤（噪声<6px、横贯/全高全宽彩条线、>30% ROI 大组件丢弃）+ 组件洞填充 + 字形簇 bbox 填充（密度>0.12），接入 buildWatermarkMask 每角 ROI。
  - `maskTrust`：mask 边界环颜色 std/主色一致性评分；逐帧门控 std>55 或一致性<0.55 → 本帧保留原帧 + risk 计数（C 保守门控）。
  - `residualCheck`：修复后残边（postEdge>0.03 且 >preEdge*0.35）/白弧（边界非白、mask 内近白>4%）/暗轮廓（边界非暗、近黑>4%）→ 回退原帧 + risk。
  - removeTextInpaintMulti 返回 risk{frames,total,reasons}；全帧被门控 → {skipped:true,reason:'low-trust'}，不冒充已处理。
  - B 时域未做：静止小运动时域中值需真实样本验证，本轮先 mask+门控+残检（WorkBuddy 顺序），切镜/快速运动天然回退 C。
- `src/main.js`（sha256 399b13b4bbcb93ceca7482f513fdc4e8252c1a9dbdf72d72a7734e3a4d5d47b3）：low-trust stageNote 明示保守保留原帧 skipped；完成时 risk 帧数写入 stageNote。
- `test/fix005-mask-gate.test.js` 新增合成定量测试。

## 测了什么（合成样本，ROI 局部指标，不用全图 SSIM）
- 彩条+黑底白字 logo：mask inLogo=1032、outside=0（误检过滤），黑底字间洞/bbox 填充命中。
- 纯色背景白字 logo：mask=2408，trust std=0/一致性1.00 过门控；修复 ROI 强边缘密度 0.234→0.000，残检 ok。
- 人为白弧：whiteRatio=0.094，残检 white-arc 拦截。
- mask 横切彩条：边界 std=126.4/一致性0，门控拦截。
- `node test/fix005-mask-gate.test.js` PASS；rev-history PASS；release-gate GATE PASS（82 tests）。

## 没测什么
- 真实样本 ≥12 段、3 人盲评未做（沙箱无真实字幕/水印样本集），合成结果不外推真实成片。
- Windows 真机 GUI 去水印/去字幕全链、STTN 路径（单模式优先 STTN，本门控只覆盖本机逐帧路径）、B 时域。
- 只能改善不保证无痕；达不到门槛保留 risk 提示口径不变。

证据：src-fix005/media.js.part000/part001（拼接即原文，sha 见上）、test 文件同目录。
