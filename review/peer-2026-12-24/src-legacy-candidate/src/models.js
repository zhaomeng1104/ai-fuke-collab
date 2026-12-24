/**
 * AI 批量复刻 — 多模型注册表（主进程）
 * 结论全部来自 ~/workspace/ai-fuke-client/MODEL_PORTS.md（2026-12-06 调查，
 * 公开文档 + 本地代码核对；人脸与价格结论后经 2026-12-06 真 key 实测确认，
 * 见 MODEL_PORTS.md §8 与 realkey-tests/results.md）：
 *  - 全部 6 个模型走用户自己的同一个 zzai key（Authorization: Bearer sk-），
 *    域名 www.zzai.app / api.seedance.nz 是同一服务。
 *  - 两套接口，不能只换 model 字段：Seedance 走新接口 POST /v1/videos，
 *    Wan 3.0 / MiniMax-H3 OW 走旧接口 POST /v1/video/generations。
 *  - 768P 只有 MiniMax 系有：Seedance/Wan 没有，提交前必须映射到 720p。
 *  - 人脸支持：zzai 文档对这 6 个模型没有任何人脸参数/说明。2026-12-06
 *    真 key 实测（MODEL_PORTS.md §8）：5 个模型喂同一张人像参考图全部成功
 *    出片、无一拒收，首帧目视都是参考图里的同一个人——人脸锁定在首帧层面
 *    5 个模型都成立。MiniMax H3 稳定③（非 fast 版）与 fast 版同属 MiniMax-H3 OW
 *    系列，人脸结论沿用同系列实测，不另编保证；界面上只写这个实测结论，不编
 *    “全程不走样”的保证；全程是否走样需看完整视频。唯一文档确认的是 Seedance 2.0
 *    “i2v 与 multi 始终开启真人模式”。
 *    判定用每条记录的 supportsFace 布尔字段（见 supportsFace()）：它是按
 *    上述实测逐条记录的，不是“全部支持”的硬编码；将来某模型实测不支
 *    持人脸时，只改它那一条记录，界面的人物设定图入口与警告自动跟着变。
 *  - 价格口径不统一：固定每秒单价只对 MiniMax-H3 OW 大致成立，对 Seedance /
 *    Wan 完全不适用。费用预估改走 /estimate 接口（见 zzai.estimateVideo），
 *    这里只存模型页区间价作展示参考，一切以预估接口和 usage.amount 实扣为准。
 *
 * 模型键（modelKey）是任务里存的稳定标识；modelId 是发给 zzai 的模型名。
 * 旧任务没有 modelKey：按 task.model 映射回 MiniMax-H3，保证老任务还能跑。
 */
const MODELS = {
  'wan-3.0': {
    key: 'wan-3.0',
    name: 'Wan 3.0',
    modelId: 'wan-3.0-r2v',
    api: 'legacy', // 旧接口 POST /v1/video/generations
    rank: 3,
    rankLabel: '真实度第 3 · 1:1 复刻首选',
    secondsMin: 2,
    secondsMax: 30,
    secondsMaxWithRefVideo: 15, // 带参考视频时最长 15 秒；本流水线只传图片参考，无视频参考
    secondsOptions: [5, 10, 15, 20, 25, 30],
    resolutions: ['480P', '720P', '1080P'], // 大写 P；无 768P
    billing: '按秒',
    priceRange: '按秒：480P ¥0.182/秒 · 720P ¥0.364/秒 · 1080P ¥0.812/秒；带参考视频双倍（zzai预估实价）',
    face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）', // 5 个模型喂同一张人像图全部出片，首帧同一个人（MODEL_PORTS.md §8）

    supportsFace: true, // 2026-12-06 真 key 实测：人像参考图不拒收，首帧锁脸（MODEL_PORTS.md §8）
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    materials: 'content+images', // 见 zzai.buildVideoBody：content 为主，顶层 images 兜底（结构待实测）
    isDefault11: true, // 1:1 复刻默认模型
  },
  'seedance-2.5': {
    key: 'seedance-2.5',
    name: 'Seedance 2.5 Standard',
    modelId: 'seedance-2.5-standard-multi',
    api: 'new', // 新接口 POST /v1/videos
    rank: 1,
    rankLabel: '真实度第 1 · 最好也最贵',
    secondsMin: 4,
    secondsMax: 30,
    secondsMaxWithRefVideo: 30,
    secondsOptions: [5, 10, 15, 20, 25, 30],
    resolutions: ['480P', '720P', '1080P'], // 大写 P，与界面下拉一致；无 768P；1080P/2K/4K 为超分档另收费（调接口时 resolutionFor 会按模型转回小写）
    billing: '按秒',
    priceRange: '按秒：480P ¥0.574/秒 · 720P ¥1.289/秒 · 1080P ¥1.632/秒（zzai预估实价）',
    face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）', // 5 个模型喂同一张人像图全部出片，首帧同一个人（MODEL_PORTS.md §8）

    supportsFace: true, // 2026-12-06 真 key 实测：人像参考图不拒收，首帧锁脸（MODEL_PORTS.md §8）
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
    minMaterials: 1, // 新接口 multimodal-video 至少要 1 个参考素材，0 素材直接 400
    materials: 'content', // 素材必须放 metadata.content 数组，不是顶层 images
    editMode: true, // multi + metadata.omni_reference_task_type "edit"：只改一处，保留动作/节奏/镜头；真 key 实测：edit 必须带参考视频，光有图片会 400（见 zzai.js buildVideoBody）
  },
  'seedance-2.0': {
    key: 'seedance-2.0',
    name: 'Seedance 2.0 Standard',
    modelId: 'seedance-2.0-standard-multi',
    api: 'new',
    rank: 2,
    rankLabel: '真实度第 2 · 能扛能打',
    secondsMin: 4,
    secondsMax: 15,
    secondsMaxWithRefVideo: 15,
    secondsOptions: [5, 10, 15],
    resolutions: ['480P', '720P', '1080P'],
    billing: '按秒',
    priceRange: '按秒：480P ¥0.428/秒 · 720P ¥0.927/秒 · 1080P ¥1.291/秒（zzai预估实价）',
    face: '文档称 i2v/multi 始终开启真人模式；实测：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）',

    supportsFace: true, // 2026-12-06 真 key 实测：人像参考图不拒收，首帧锁脸（MODEL_PORTS.md §8）
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    minMaterials: 1, // 新接口 multimodal-video 至少要 1 个参考素材，0 素材直接 400
    materials: 'content',
  },
  'seedance-2.0-fast': {
    key: 'seedance-2.0-fast',
    name: 'Seedance 2.0 Fast',
    modelId: 'seedance-2.0-fast-multi',
    api: 'new',
    rank: 4,
    rankLabel: '真实度第 4 · 快速便宜档',
    secondsMin: 4,
    secondsMax: 15,
    secondsMaxWithRefVideo: 15,
    secondsOptions: [5, 10, 15],
    resolutions: ['480P', '720P', '1080P'],
    billing: '按秒',
    priceRange: '按秒：480P ¥0.317/秒 · 720P ¥0.686/秒 · 1080P ¥1.016/秒（zzai预估实价）',
    face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）',

    supportsFace: true, // 2026-12-06 真 key 实测：人像参考图不拒收，首帧锁脸（MODEL_PORTS.md §8）
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    minMaterials: 1, // 新接口 multimodal-video 至少要 1 个参考素材，0 素材直接 400
    materials: 'content',
  },
  minimax: {
    key: 'minimax',
    name: 'MiniMax-H3',
    modelId: 'minimax-h3-ow-r2v-fast',
    api: 'legacy', // 旧接口 POST /v1/video/generations（客户端现状）
    rank: 5,
    rankLabel: '真实度第 5 · 最便宜，出错概率较高',
    secondsMin: 5,
    secondsMax: 15,
    secondsMaxWithRefVideo: 15,
    secondsAllowed: ['5', '10', '15'], // 只收这三档，其他秒数直接报错
    secondsOptions: [5, 10, 15],
    resolutions: ['480P', '768P', '1080P'], // 唯一有 768P 的模型
    billing: '按秒',
    priceRange: '按秒：480P ¥0.05/秒 · 768P ¥0.10/秒 · 1080P ¥0.15/秒（只收5/10/15秒）',
    face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）',

    supportsFace: true, // 2026-12-06 真 key 实测：人像参考图不拒收，首帧锁脸（MODEL_PORTS.md §8）
    maxImages: 9,
    maxVideos: 1, // r2v-fast 最多 1 个视频参考
    maxAudios: 3,
    materials: 'images', // 顶层 images 数组 + metadata.audio_urls（现状，不动）
  },
  // v7.3 新增：MiniMax H3 非 fast 版（原站首选默认模型，成功率五星，批量出片用）。
  // modelId minimax-h3-ow-r2v（注意：不是 fast 版的 minimax-h3-ow-r2v-fast）。
  // 价格以实时 /estimate 为准，不写死；2026-12-07 预估接口实测参考：5 秒 480P ¥0.20、
  // 10 秒 ¥0.50、15 秒 ¥1.00；768P 5 秒 ¥0.50、1080P 5 秒 ¥0.60。只支持 5/10/15 秒，
  // 没有 720P（只有 480P/768P/1080P），选了 720P 要自动纠到 768P。
  'minimax-std': {
    key: 'minimax-std',
    name: 'MiniMax H3 稳定③',
    modelId: 'minimax-h3-ow-r2v',
    api: 'legacy', // 旧接口 POST /v1/video/generations
    rank: 5,
    rankLabel: '原站首选 · 成功率五星 · 批量出片',
    secondsMin: 5,
    secondsMax: 15,
    secondsMaxWithRefVideo: 15,
    secondsAllowed: ['5', '10', '15'], // 只收这三档，其他秒数直接报错
    secondsOptions: [5, 10, 15],
    resolutions: ['480P', '768P', '1080P'], // 与 fast 版一样，只有 MiniMax 系有 768P，无 720P
    billing: '按秒',
    priceRange: '按秒：480P ¥0.05/秒 · 768P ¥0.10/秒 · 1080P ¥0.15/秒（只收5/10/15秒）',
    face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测，fast 版同系列）',

    supportsFace: true,
    maxImages: 9,
    maxVideos: 1,
    maxAudios: 3,
    materials: 'images', // 与 fast 版同构：顶层 images 数组 + metadata.audio_urls
  },
  // v7.8 新增：沧元算力 HappyWan 复刻线（用户 2026-12-12 批准接入）。
  // ¥2.50/条、3–45 秒一条直出、1080P；走沧元自己的 key 与接口
  // （src/cangyuan.js），不走 zzai。参考素材须公网 URL，本地文件先经
  // zzai 上传换 URL。99% 停滞可达约 55 分钟，单条 48–76 分钟。
  'cangyuan-happywan': {
    key: 'cangyuan-happywan',
    name: '沧元 HappyWan',
    modelId: 'happywan-TE',
    api: 'cangyuan',
    provider: 'cangyuan', group: 'smart', groupLabel: '智能路由分组', purposes: ['replication'], segmentSeconds: 45, unitPrice: 2.5, billingType: 'perSegment', legacy: true,
    rank: 16,
    rankLabel: '旧线 · ¥2.50/条 · 慢（约 1 小时）',
    secondsMin: 3,
    secondsMax: 45,
    secondsMaxWithRefVideo: 45,
    secondsOptions: [15, 30, 45],
    resolutions: ['480P', '720P', '1080P'],
    billing: '按条',
    priceRange: '¥2.50/条（3–45 秒同价，2026-12-12 两条实扣确认）',
    face: '实测可出片：真人三视图参考图换人成功、全程同一人（2026-12-12 两条 33 秒实测）',
    supportsFace: true,
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
    materials: 'content',
  },
  // v7.8 新增：沧元 vd1-vidu-q4 模板线（用户 2026-12-12 批准；实测 64 分钟
  // 出片、产品还原好、无烧字幕）。¥0.95/条 1080p，与复刻线共用沧元 key/并发。
  'cangyuan-vidu': {
    key: 'cangyuan-vidu',
    name: '沧元 vidu ¥0.95',
    modelId: 'vd1-vidu-q4',
    api: 'cangyuan',
    provider: 'cangyuan', group: 'video', groupLabel: '传统 VIDEO 分组', purposes: ['template','generation','product'], segmentSeconds: 15, unitPrice: 0.95, billingType: 'perSegment', legacy: true,
    rank: 17,
    rankLabel: '旧模板线 · 1080p ¥0.95/条 · 慢（约 1 小时）',
    secondsMin: 2,
    secondsMax: 16,
    secondsMaxWithRefVideo: 16,
    secondsOptions: [5, 10, 15],
    resolutions: ['1080P'],
    billing: '按条',
    priceRange: '¥0.95/条（1080p，2026-12-12 实测）',
    face: '实测可出片：产品图参考生成，人物正常（2026-12-12 实测）',
    supportsFace: true,
    maxImages: 10,
    maxVideos: 0,
    maxAudios: 3,
    minMaterials: 1,
    materials: 'content',
  },
  // v7.9 新增：沧元 kl4-kling-4.0-flash 模板线（用户 2026-12-12 批准；
  // 实测 ¥0.49 实扣、约 3 分钟出片、产品还原好）。带参考图固定 11 秒
  // 720p，不随模板时长变（fixedSeconds）；与 vidu 共用沧元 key/并发。
  'cangyuan-kl4': {
    key: 'cangyuan-kl4',
    name: '沧元 kl4 ¥0.49/11秒',
    modelId: 'kl4-kling-4.0-flash',
    api: 'cangyuan',
    provider: 'cangyuan', group: 'video', groupLabel: '传统 VIDEO 分组', purposes: ['template','generation','product'], segmentSeconds: 11, unitPrice: 0.49, billingType: 'perSegment', legacy: true,
    rank: 18,
    rankLabel: '旧模板线 · ¥0.49/条 · 固定 11 秒 · 约 3 分钟',
    secondsMin: 11,
    secondsMax: 11,
    secondsMaxWithRefVideo: 11,
    secondsOptions: [11],
    fixedSeconds: 11,
    resolutions: ['720P'],
    billing: '按条',
    priceRange: '¥0.49/条（固定 11 秒 720p，2026-12-12 实测实扣）',
    face: '实测可出片：产品图参考生成，人物正常（2026-12-12 实测）',
    supportsFace: true,
    maxImages: 10,
    maxVideos: 0,
    maxAudios: 3,
    minMaterials: 1,
    materials: 'content',
  },
  // 2026-12-17 主力线同步：价格/分组/参考素材口径来自实测与当日广场核查。
  // 复刻线按各线单段上限自动分段（omni 15 秒一段、Mini 15 秒）；模板线按目标时长自动分段拼接。
  'cangyuan-omni': {
    key: 'cangyuan-omni', name: '沧元 omni 复刻主力', modelId: 'omni-v2v-no-water',
    api: 'cangyuan', provider: 'cangyuan', group: 'video', groupLabel: '传统 VIDEO 分组',
    purposes: ['replication'], segmentSeconds: 15, submitDuration: 10, unitPrice: 1, billingType: 'perSegment',
    rank: 7, rankLabel: '复刻主力 · ¥1.00/15秒段 · 720P',
    secondsMin: 4, secondsMax: 15, secondsMaxWithRefVideo: 15, secondsOptions: [15],
    resolutions: ['720P'], billing: '按段',
    priceRange: '¥1.00/15秒段（挂价¥1/条，实扣无法核实；15秒参考+提交duration=10实测完整输出15.04秒含尾段，30秒¥2.00）',
    face: '实测可换人换产品；真人脸素材间歇触发审核拦截，失败退款/补段明示以平台回执与账单为准',
    supportsFace: true, maxImages: 5, maxVideos: 2, maxAudios: 0, materials: 'content',
  },
  'manxiaobai-mini': {
    key: 'manxiaobai-mini', name: '漫小白 Mini 补段', modelId: 'seedance-2.0-mini',
    api: 'manxiaobai', provider: 'manxiaobai', group: 'seedance', groupLabel: 'Seedance 分组',
    purposes: ['replication'], segmentSeconds: 15, unitPrice: 1.44, pricePerSecond: 0.096, billingType: 'perSecond',
    rank: 8, rankLabel: '复刻补段 · ¥1.44/15秒 · 720P',
    secondsMin: 5, secondsMax: 15, secondsMaxWithRefVideo: 15, secondsOptions: [15],
    resolutions: ['720P'], billing: '按秒', priceRange: '720P ¥0.096/秒，15 秒 ¥1.44（Seedance 分组 key）',
    face: '实测可换人换产品；多产品/手持特写偶有漏换，需逐段检查',
    supportsFace: true, maxImages: 9, maxVideos: 3, maxAudios: 3, materials: 'content',
  },
  'cangyuan-mini': {
    key: 'cangyuan-mini', name: '沧元 Mini 补段', modelId: 'seedance-2.0-mini',
    api: 'cangyuan', provider: 'cangyuan', group: 'video', groupLabel: '传统 VIDEO 分组',
    purposes: ['replication'], segmentSeconds: 15, unitPrice: 2.9, billingType: 'perSegment',
    rank: 9, rankLabel: '复刻补段 · ¥2.90/段 · 720P',
    secondsMin: 4, secondsMax: 15, secondsMaxWithRefVideo: 15, secondsOptions: [15],
    resolutions: ['720P'], billing: '按段', priceRange: '¥2.90/段（720P，传统 VIDEO 分组 key）',
    face: '实测一段换人换产品成功；仍需逐段检查漏换与字幕',
    supportsFace: true, maxImages: 9, maxVideos: 3, maxAudios: 3, materials: 'content',
  },
  'manxiaobai-kling': {
    key: 'manxiaobai-kling', name: '漫小白 Kling 模板主力', modelId: 'kling-v4.0-flash',
    api: 'manxiaobai', provider: 'manxiaobai', group: 'video', groupLabel: '视频分组',
    purposes: ['template','generation','product'], segmentSeconds: 11, unitPrice: 0.08, billingType: 'perSegment',
    rank: 10, rankLabel: '模板主力 · ¥0.08/11秒段 · 720P',
    secondsMin: 11, secondsMax: 11, secondsMaxWithRefVideo: 11, secondsOptions: [11], fixedSeconds: 11,
    resolutions: ['720P'], billing: '按段', priceRange: '¥0.08/11秒段（视频分组 key，长模板自动分段拼接）',
    face: '实测模板人物/产品一致、字幕干净；只收参考图，不收参考视频',
    supportsFace: true, maxImages: 9, maxVideos: 0, maxAudios: 0, minMaterials: 1, materials: 'content',
  },

  'cangyuan-muse2': {
    key: 'cangyuan-muse2', name: '沧元 Muse Video 2.0 30秒直出主力', modelId: 'muse-video-2.0',
    api: 'cangyuan', provider: 'cangyuan', group: 'video', groupLabel: '传统 VIDEO 分组',
    purposes: ['replication','template','generation','product'], segmentSeconds: 30, unitPrice: 1.8, pricePerSecond: 0.06, billingType: 'perSecond',
    rank: 6, rankLabel: '30秒直出主力 · ¥1.80/30秒 · 720P',
    secondsMin: 4, secondsMax: 30, secondsMaxWithRefVideo: 30, secondsOptions: [15, 30],
    resolutions: ['720P'], billing: '按秒', priceRange: '¥0.06/秒，30 秒整段直出 ¥1.80（传统 VIDEO 分组 key，参考不双倍计费）',
    face: '实测 30 秒整段直出成功；支持人脸，成片仍需逐段检查漏换与字幕',
    supportsFace: true, maxImages: 20, maxVideos: 5, maxAudios: 5, minMaterials: 1, materials: 'content',
  },
  // v7.15.30 新增：zzai 角色替换极速版（2026-12-23 实测 ¥0.45/15秒出片，
  // 人物换掉、动作镜头场景字幕产品音轨全保留）。只换人不换产品；
  // 1 张人物图+1 段源视频，5–15 秒一段，长视频分段拼接。走 zzai key，
  // 但分段/报价/流水线按外部线口径（segmented），适配器 src/zzai-charswap.js。
  'zzai-charswap': {
    key: 'zzai-charswap', name: 'zzai 角色替换极速版（只换人）', modelId: 'minimax-h3-comfyui-charswap-fast-token',
    api: 'legacy', provider: 'zzai', group: 'zzai', groupLabel: 'zzai', segmented: true, charswap: true,
    purposes: ['replication'], segmentSeconds: 15, unitPrice: 0.45, pricePerSecond: 0.03, billingType: 'perSecond',
    rank: 5, rankLabel: '纯换人 · ¥0.03/秒 · 15秒段 · 只换人不换产品',
    secondsMin: 5, secondsMax: 15, secondsMaxWithRefVideo: 15, secondsOptions: [15],
    resolutions: ['768P'], billing: '按秒',
    priceRange: '¥0.03/秒（15秒 ¥0.45、30秒两段 ¥0.90；只换人不换产品，保留动作/镜头/音轨）',
    face: '实测换人成功：动作镜头场景字幕音轨全保留（2026-12-23 实测）',
    supportsFace: true, maxImages: 1, maxVideos: 1, maxAudios: 0, minMaterials: 1, materials: 'content+images',
  },
  // v7.15.31 新增：86318 量子跃迁 HappyWan（2026-12-24 实测 ¥3.25/40秒480P
  // 一次成功，人物产品全换、字幕逐字正确）。480P 4–40 秒一段，长视频
  // 40 秒一段分段拼接；720P 只到 20 秒，本线固定 480P。适配器 liangzi86318.js。
  'liangzi-happywan': {
    key: 'liangzi-happywan', name: '86318 HappyWan 40秒长段', modelId: 'cc-happywan-t-480-720',
    api: 'liangzi86318', provider: 'liangzi86318', group: 'default', groupLabel: '86318',
    purposes: ['replication'], segmentSeconds: 40, unitPrice: 3.25, billingType: 'perSegment',
    rank: 11, rankLabel: '40秒长段 · ¥3.25/40秒段 · 480P',
    secondsMin: 4, secondsMax: 40, secondsMaxWithRefVideo: 40, secondsOptions: [40],
    resolutions: ['480P'], billing: '按段',
    priceRange: '¥3.25/40秒段（480P，40秒整段直出；长视频40秒一段分段拼接，2026-12-24实测实扣¥3.25）',
    face: '实测换人换产品成功、字幕逐字正确；480P低清，顶部标题/早期果子可能漏换，逐段检查',
    supportsFace: true, maxImages: 50, maxVideos: 10, maxAudios: 10, materials: 'content',
  },
};

// 1:1 复刻默认模型：Wan 3.0（ckb 客服说的 wan3 对得上；r2v 多素材参考最自然）
// 注意：这是工程选择，不是已证实的“与 ckb 同款”。
const DEFAULT_MODEL_KEY = 'wan-3.0';

// 旧任务兼容：task.model 存的是显示名（'MiniMax-H3'），没有 modelKey 时按显示名映射
const LEGACY_MODEL_NAME_TO_KEY = {
  'MiniMax-H3': 'minimax',
  'MiniMax H3 稳定③': 'minimax-std',
  minimax: 'minimax',
  'Wan 3.0': 'wan-3.0',
  'Seedance 2.5 Standard': 'seedance-2.5',
  'Seedance 2.0 Standard': 'seedance-2.0',
  'Seedance 2.0 Fast': 'seedance-2.0-fast',
  '沧元 HappyWan': 'cangyuan-happywan',
  '沧元 omni 复刻主力': 'cangyuan-omni',
  '漫小白 Mini 补段': 'manxiaobai-mini',
  '沧元 Mini 补段': 'cangyuan-mini',
  '漫小白 Kling 模板主力': 'manxiaobai-kling',
  '沧元 Muse Video 2.0 30秒直出主力': 'cangyuan-muse2',
  'zzai 角色替换极速版（只换人）': 'zzai-charswap',
  '86318 HappyWan 40秒长段': 'liangzi-happywan',
};

function getModel(key) {
  const m = (key && MODELS[key]) ? MODELS[key] : MODELS[DEFAULT_MODEL_KEY];
  if (!m.provider) m.provider = 'zzai';
  if (!m.group) m.group = 'zzai';
  if (!m.groupLabel) m.groupLabel = 'zzai';
  if (!Array.isArray(m.purposes)) m.purposes = ['replication','template','generation','product'];
  return m;
}
/** 付费提交前必须认准模型：getModel 对未知 key 回落默认 Wan 只适合
 * 界面展示，绝不能拿它提交（写错 modelKey 会静默按 Wan 扣费生成）。
 * 提交/校验路径先用 isKnownModel 把关，未知直接拦下未提交未扣费。 */
function isKnownModel(key) { return !!(key && MODELS[key]); }
function isExternalModel(key) { return isKnownModel(key) && (getModel(key).provider !== 'zzai' || getModel(key).segmented === true); }
function modelSupportsPurpose(key, purpose) { return isKnownModel(key) && getModel(key).purposes.includes(purpose); }
/** 外部主力线本地分段与精确费用。复刻按 segmentSeconds 均匀切段；
 * 模板固定段长向上取整拼接后裁尾；按秒线按实际提交段秒数计费。 */
function planExternalSegments(modelKey, durationSec) {
  const m = getModel(modelKey);
  const duration = Number(durationSec);
  if (!isExternalModel(modelKey) || !isFinite(duration) || duration <= 0) return null;
  const cap = m.segmentSeconds || m.secondsMax || 15;
  const total = Math.max(1, Math.ceil(duration));
  /* 总长在单段上限内就一条直出：vidu 段长规划 15 秒但单段上限 16 秒，
     16 秒目标旧版切成 8+8 两段多付一倍（¥1.90），实际一条 ¥0.95。 */
  const count = (!m.fixedSeconds && m.secondsMax && total <= m.secondsMax)
    ? 1 : Math.max(1, Math.ceil(total / cap));
  let segmentSeconds;
  if (m.fixedSeconds) segmentSeconds = Array.from({ length: count }, () => m.fixedSeconds);
  else {
    const base = Math.floor(total / count), extra = total - base * count;
    segmentSeconds = Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
  }
  /* 极短时长按模型最低提交秒数计费：buildBody 会把 duration 钳到
     secondsMin（如 Muse Video 2.0 最低 4 秒、漫小白 Mini 最低 5 秒），
     2 秒目标实际按 4 秒提交扣费，费用绝不能按 2 秒算。segmentSeconds
     仍是内容段长（切参考片段/装配裁尾用），billedSeconds 才是计费秒数。 */
  const minSec = m.fixedSeconds || m.secondsMin || 1;
  const billedSeconds = segmentSeconds.reduce((a, b) => a + Math.max(b, minSec), 0);
  const cost = m.billingType === 'perSecond'
    ? Math.round(billedSeconds * (m.pricePerSecond || 0) * 100) / 100
    : Math.round(count * (m.unitPrice || 0) * 100) / 100;
  return { target: total, count, segmentSeconds, billedSeconds, submittedSeconds: billedSeconds, cost, unitPrice: m.unitPrice || null, pricePerSecond: m.pricePerSecond || null };
}

/* v7.15.35 反推逐段绑定计划：段时长以反推提示词包为准，绝不按模型上限
   均匀重切（重切段数/段长与 segmentPrompts 错位=第i段拿到错提示词）。
   每段须落在模型可提交范围：固定段长模型须恰等于固定值、外部线不超
   segmentSeconds/secondsMax、zzai 线走 validateSeconds（secondsAllowed
   等）；任一段不合格返回 {error}，调用方建任务/提交前拦截明示、不扣费。 */
function planSegmentPrompts(modelKey, segmentDurations) {
  const m = getModel(modelKey);
  /* 尾段可能只有1-3秒：提交时长抬到模型最短秒数（计费同口径），
     段数与提示词绑定不变；固定段长/secondsAllowed 不抬、下面拦截。 */
  const rawDurs = (Array.isArray(segmentDurations) ? segmentDurations : [])
    .map((d) => Math.round(Number(d)));
  const durs = rawDurs.map((d) => (m.fixedSeconds || m.secondsAllowed)
    ? d : Math.max(d, m.secondsMin || 1));
  if (!durs.length || durs.some((d) => !isFinite(d) || d <= 0)) {
    return { error: '反推分段时长不对（' + JSON.stringify(segmentDurations || []) + '），已拦下未建任务、未扣费' };
  }
  for (let i = 0; i < durs.length; i++) {
    const d = durs[i];
    if (m.fixedSeconds && d !== m.fixedSeconds) {
      return { error: m.name + ' 是固定 ' + m.fixedSeconds + ' 秒/段，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，对不上已拦下未建任务、未扣费。请换 Muse Video 2.0 / Seedance / Wan 等可变段长模型再重新生成' };
    }
    if (isExternalModel(modelKey)) {
      const cap = m.segmentSeconds || m.secondsMax || 15;
      if (d > cap || (m.secondsMax && d > m.secondsMax)) {
        return { error: m.name + ' 单段最长 ' + Math.min(cap, m.secondsMax || cap) + ' 秒，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，已拦下未建任务、未扣费。请换单段上限更长的模型' };
      }
    } else {
      const err = validateSeconds(modelKey, d, false);
      if (err) return { error: '反推第 ' + (i + 1) + ' 段 ' + d + ' 秒不能用 ' + m.name + ' 生成：' + err + '。已拦下未建任务、未扣费，请换模型' };
    }
  }
  const target = durs.reduce((a, b) => a + b, 0);
  const minSec = m.fixedSeconds || m.secondsMin || 1;
  const billedSeconds = durs.reduce((a, b) => a + Math.max(b, minSec), 0);
  const cost = isExternalModel(modelKey)
    ? (m.billingType === 'perSecond'
      ? Math.round(billedSeconds * (m.pricePerSecond || 0) * 100) / 100
      : Math.round(durs.length * (m.unitPrice || 0) * 100) / 100)
    : null; // zzai 线费用走 /estimate 逐段相加，本地不编价
  return { target, count: durs.length, segmentSeconds: durs.slice(), rawSegmentSeconds: rawDurs.slice(), billedSeconds, submittedSeconds: billedSeconds, cost };
}
function externalCostForDuration(modelKey, durationSec) {
  const plan = planExternalSegments(modelKey, durationSec);
  return plan ? plan.cost : null;
}
/* v7.15.22 omni/外部线报价同源：唯一计算入口。渲染层经主进程
   quote-external IPC 调这里（preload quoteExternal），后端建任务/
   预估/流水线同走 planExternalSegments，禁止各处再写一份
   ceil(时长/10)*单价 之类公式（口径漂移=报价与实扣对不上）。 */
function quoteExternal(modelKey, durationSec) {
  if (!isExternalModel(modelKey)) return null;
  const plan = planExternalSegments(modelKey, durationSec);
  if (!plan) return null;
  const m = getModel(modelKey);
  return {
    modelKey: m.key, modelName: m.name, provider: m.provider, group: m.group,
    durationSec: plan.target, segmentSeconds: plan.segmentSeconds,
    segmentCount: plan.count, billedSeconds: plan.billedSeconds,
    unitPrice: plan.unitPrice, pricePerSecond: plan.pricePerSecond,
    billingType: m.billingType || null, cost: plan.cost, currency: 'CNY',
    note: m.key === 'cangyuan-omni'
      ? '¥1.00/15秒段 × ' + plan.count + ' 段（ceil(' + plan.target + '/15)，提交duration仍填10，挂价¥1/条、实扣无法核实）= ¥' + plan.cost.toFixed(2)
      : m.billingType === 'perSecond'
      ? '¥' + Number(m.pricePerSecond || 0).toFixed(3) + '/秒 × 计费 ' + plan.billedSeconds + ' 秒 = ¥' + plan.cost.toFixed(2)
      : '¥' + Number(m.unitPrice || 0).toFixed(2) + '/段 × ' + plan.count + ' 段（每段≤' + (m.segmentSeconds || m.secondsMax) + '秒）= ¥' + plan.cost.toFixed(2),
  };
}
function quoteOmni(durationSec) { return quoteExternal('cangyuan-omni', durationSec); }
/* v7.15.22 N1 本地配置表单一来源：线路/价格/时长/配额/工具规格集中于此，
   界面文案与后端校验同读此表；每日只读比对原站出差异报告，不运行时依赖原站。 */
const LINE_CONFIG = {
  version: '2026-12-23',
  lines: [1, 2, 4, 3, 5, 6],
  reverse: { maxMB: 150, maxSeconds: 180, maxShots: 60, paidCapYuan: 0.60 },
  watermarkSubtitle: { minSeconds: 3, maxSeconds: 3600, maxMB: 255, origPricePerSec: 15, localFree: true },
  enhance: { maxMB: 128, maxSeconds: 300, maxFiles: 10 },
  templates: { total: 131, categories: 20, firstScreen: 40 },
  dialogueMaxChars: 500,
};

/** 该模型是否支持人脸（人物设定图里可以出现人脸）。
 *  只读本条记录的 supportsFace 布尔字段：true = 2026-12-06 真 key 实测
 *  喂人像参考图成功出片、首帧锁脸；false/缺失 = 不支持，界面不显示
 *  人物设定图入口，并提示参考图里不能有人脸。不要在这里硬编码
 *  “全部支持”——判定以各条记录的实测结论为准。 */
function supportsFace(modelKey) {
  return isKnownModel(modelKey) && getModel(modelKey).supportsFace === true;
}

function resolveModelKey(task) {
  if (task && task.modelKey && MODELS[task.modelKey]) return task.modelKey;
  if (task && task.model && LEGACY_MODEL_NAME_TO_KEY[task.model]) return LEGACY_MODEL_NAME_TO_KEY[task.model];
  return DEFAULT_MODEL_KEY;
}

/** 客户端清晰度档（480p/768p/1080p）→ 该模型实际提交的 resolution 值。
 *  768P 只有 MiniMax 系有：Seedance/Wan 一律映射到 720p/720P，否则会 400 或被静默改档。
 *  MiniMax 系没有 720P：选了 720P 自动纠到 768P（渲染层 autoFitRes 也会同步提示）。 */
function resolutionFor(modelKey, quality) {
  const m = getModel(modelKey);
  const q = String(quality || '768p').toLowerCase();
  if ((m.resolutions || []).map((r) => String(r).toUpperCase()).includes('768P')) {
    return q === '480p' ? '480P' : q === '1080p' ? '1080P' : '768P';
  }
  if (m.key === 'cangyuan-happywan') return q === '480p' ? '480P' : q === '720p' ? '720P' : '1080P'; // 旧线实测大写 P
  if (m.api === 'new' || m.provider === 'cangyuan' || m.provider === 'manxiaobai' || m.provider === 'liangzi86318') {
    const wanted = q === '480p' ? '480p' : q === '1080p' ? '1080p' : '720p';
    const avail = (m.resolutions || []).map((r) => String(r).toLowerCase());
    return avail.includes(wanted) ? wanted : (avail[0] || wanted);
  }
  // Wan：大写 P
  return q === '480p' ? '480P' : q === '1080p' ? '1080P' : '720P';
}

/** 校验一段时长是否能提交。返回 null = 合法，否则返回给用户看的报错原因。
 *  Wan 3.0 带参考视频时超范围会被静默改成 5 秒，所以必须在提交前拦住，
 *  绝不能让用户以为生成了 15 秒、实际只拿到 5 秒。 */
function validateSeconds(modelKey, seconds, hasRefVideo) {
  if (!isKnownModel(modelKey)) return '模型不对：' + (modelKey || '未指定') + ' 不在模型表里，已拦下未提交';
  const m = getModel(modelKey);
  const sec = Number(seconds);
  if (!isFinite(sec) || sec <= 0) return '时长不对：收到 ' + seconds + ' 秒';
  // 固定时长模型：模板多长都收，提交时按固定段长分段拼接
  if (m.fixedSeconds) return null;
  // 外部复刻/模板主力线由流水线自动分段，目标总时长可超过单段上限
  if (isExternalModel(modelKey) && m.segmentSeconds) return null;
  // 有 secondsAllowed 的模型（MiniMax 系）只收这几档，其他秒数直接报错
  if (m.secondsAllowed) {
    if (!m.secondsAllowed.includes(String(sec))) {
      return m.name + ' 只收 ' + m.secondsAllowed.join(' / ') + ' 秒，收到 ' + sec + ' 秒（请换 Wan 3.0 / Seedance 2.5，它们支持更长的段）';
    }
    return null;
  }
  const max = hasRefVideo ? m.secondsMaxWithRefVideo : m.secondsMax;
  if (sec < m.secondsMin) return m.name + ' 最短 ' + m.secondsMin + ' 秒，收到 ' + sec + ' 秒';
  if (sec > max) {
    return hasRefVideo
      ? m.name + ' 带参考视频时最长 ' + max + ' 秒，收到 ' + sec + ' 秒（超范围会被平台静默改成 5 秒，已拦截，请改短分段）'
      : m.name + ' 最长 ' + max + ' 秒，收到 ' + sec + ' 秒';
  }
  if (!Number.isInteger(sec)) return m.name + ' 时长必须是整数秒，收到 ' + seconds + ' 秒';
  return null;
}

/** 校验参考素材数量是否超上限（按模型）。返回 null = 合法，否则返回报错原因。 */
function validateMaterials(modelKey, imageCount, videoCount, audioCount, options) {
  if (!isKnownModel(modelKey)) return '模型不对：' + (modelKey || '未指定') + ' 不在模型表里，已拦下未提交';
  const m = getModel(modelKey);
  for (const [label, n] of [['参考图', imageCount], ['参考视频', videoCount], ['参考音频', audioCount]]) {
    if (n !== undefined && n !== null && (!isFinite(Number(n)) || Number(n) < 0 || !Number.isInteger(Number(n)))) {
      return m.name + ' ' + label + '数量不对：收到 ' + n;
    }
  }
  if ((imageCount || 0) > m.maxImages) return m.name + ' 参考图最多 ' + m.maxImages + ' 张，收到 ' + imageCount + ' 张';
  if ((videoCount || 0) > m.maxVideos) return m.name + ' 参考视频最多 ' + m.maxVideos + ' 个，收到 ' + videoCount + ' 个';
  if ((audioCount || 0) > m.maxAudios) return m.name + ' 参考音频最多 ' + m.maxAudios + ' 条，收到 ' + audioCount + ' 条';
  // 下限：新接口（POST /v1/videos）是 multimodal-video，至少要 1 个参考素材
  // （图/视频/音频），0 素材平台直接 400（2026-12-07 用户实测：模板
  // Seedance 2.0 没传产品图提交后“multimodal-video requires at least one
  // reference image, video or audio”）。只对 api==='new' 的 Seedance 三模型
  // 设 minMaterials（Wan 3.0 与 MiniMax 走旧接口，纯文生视频 0 素材可以，
  // 不设下限）。options.skipMin=true 时跳过下限检查——费用预估（/estimate）
  // 只是问价，不创建任务，调用方常传空素材（如 1:1 预估传 imageUrls: []），
  // 不能被下限拦住；真正提交时 buildVideoBody 不带 skipMin，照样拦截。
  // 这一处同时守住两道门：createGenerationTasks 建任务时和 buildVideoBody
  // 提交时都调它，0 素材的 Seedance 任务发不出去。
  if (options && options.skipMin) return null;
  const total = (imageCount || 0) + (videoCount || 0) + (audioCount || 0);
  if ((m.minMaterials || 0) > 0 && total < m.minMaterials) return m.name + ' 至少需要 1 个参考素材（图片/视频/音频），当前 0 个';
  return null;
}

/** 提交 / 查询 / 预估的路径（按模型分流）。 */
function submitPath(modelKey) {
  return getModel(modelKey).api === 'new' ? '/v1/videos' : '/v1/video/generations';
}
function pollPath(modelKey, taskId) {
  const id = encodeURIComponent(String(taskId));
  return getModel(modelKey).api === 'new' ? '/v1/videos/' + id : '/v1/video/generations/' + id;
}
function estimatePath(modelKey) {
  return getModel(modelKey).api === 'new' ? '/v1/videos/estimate' : '/v1/video/generations/estimate';
}

module.exports = {
  MODELS, DEFAULT_MODEL_KEY, LEGACY_MODEL_NAME_TO_KEY,
  getModel, isKnownModel, supportsFace, resolveModelKey, resolutionFor, validateSeconds, validateMaterials, isExternalModel, modelSupportsPurpose, planExternalSegments, planSegmentPrompts, externalCostForDuration,
  submitPath, pollPath, estimatePath, quoteExternal, quoteOmni, LINE_CONFIG,
};
