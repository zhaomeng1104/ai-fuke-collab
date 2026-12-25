# test1225b → test1225c 变更文件

| 文件 | bytes | SHA256 |
|---|---:|---|
| `src/main.js` | 223018 | `36d93713091ccd6cde2dd2e840ae63b6f9db95024f8a3b53e86842246a0c7b4b` |
| `src/media.js` | 85975 | `307d080c38e9e3736cbdcf0f0b2f731d364cc243479c6e6217913c4c9deccc46` |
| `src/pipeline.js` | 134723 | `9ce3bdf924ff246c76f6c0fb4415b89050b78406d47cb03afac1cbbd132cc0ab` |
| `src/preload.js` | 5142 | `6e124bebd6e74094b861dfdb67c841bb91cfa3d674da8a13709f7ced4c3b7ee6` |
| `src/renderer/app.js` | 383743 | `cec17807245661942140e55924ae3bba8bac48e08efcc4755722b930e3a19314` |
| `src/renderer/index.html` | 121571 | `a9fa8c25c20520b99bb5ea2cb63e11a9475b5c518ac65d52e3e5f46d59b4a88e` |
| `src/segment-prompt.js` | 11913 | `6ba5270127342f7fba22c633233e3151c6e0e3947d3ace5f1b147ed18888bec3` |
| `src/store.js` | 19374 | `2d9e1c148fec8985b240c8aa897ec8754b7d5656eded4e23cd131c58d4146ca0` |

## 主要变化

- 新增多段任务“逐段生成 / 一起生成”全局开关并持久化。
- 逐段模式追加上一段真尾帧作为最后一张参考图。
- 一起模式增加段头/段尾状态交接和全片一致性锁。
- 多段非 1:1 装配增加 0.4 秒交叉淡化；1:1 与单段直出保持原口径。
- 反推重新生成接入相同生成方式与尾帧接力。
- 任务卡和视频管理卡显示多段生成方式。
