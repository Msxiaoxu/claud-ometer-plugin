// 国产模型官方价格目录（人民币 / 百万 tokens），由 Claud-ometer-cn/src/config/domestic-pricing.ts 生成。
// 价格核对于 2026-12-01。

export const USD_CNY = 7.2;

export const DOMESTIC_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    docsUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
    checkedAt: '2026-12-01',
    notes: [
      '高峰时段：北京时间周一至周五 9:00–12:00、14:00–18:00；其余时段及周末/法定节假日为空闲时段，按高峰价 5 折。',
      '缓存命中价明显低于未命中输入价；仪表盘按消息时间区分峰谷价。',
    ],
    models: [
      {
        id: 'deepseek-flash',
        name: 'DeepSeek V4.1 Flash',
        providerId: 'deepseek',
        input: 2,
        output: 8,
        cacheRead: 0.04,
        cacheWrite: 2,
        peakOffPeak: true,
        timeRules: [
          { days: 'weekday', startHour: 9, endHour: 12, multiplier: 1 },
          { days: 'weekday', startHour: 14, endHour: 18, multiplier: 1 },
          { days: 'all', startHour: 0, endHour: 24, multiplier: 0.5 },
        ],
        note: '旧模型名 deepseek-v4-flash 等自动路由到 V4.1 Flash 并按 Flash 价格计费。',
      },
      {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        providerId: 'deepseek',
        input: 9,
        output: 27,
        cacheRead: 0.3,
        cacheWrite: 9,
        peakOffPeak: true,
        timeRules: [
          { days: 'weekday', startHour: 9, endHour: 12, multiplier: 1 },
          { days: 'weekday', startHour: 14, endHour: 18, multiplier: 1 },
          { days: 'all', startHour: 0, endHour: 24, multiplier: 0.5 },
        ],
      },
    ],
    plans: [
      { name: '按量计费', price: '按官方 token 单价', note: '无固定订阅；按调用量扣减余额。' },
    ],
  },
  {
    id: 'qwen',
    name: '阿里云百炼 · 通义千问',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/model-pricing',
    plansUrl: 'https://help.aliyun.com/zh/model-studio/token-plan-team-overview',
    checkedAt: '2026-12-01',
    notes: [
      'API 价格为华北2（北京）按量原价；Batch 调用半价，上下文缓存仅输入 token 打折。',
      '缓存创建按标准输入 125%、缓存命中按 10% 计费（本文按该通用规则估算）。',
      'Token Plan 用 Credits 统一计量，具体抵扣按百炼控制台为准。',
      '个人版价格为 2026 双 11 活动参考价，可能与当前控制台不同。',
    ],
    models: [
      {
        id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', providerId: 'qwen',
        input: 0.8, output: 2.7, cacheRead: 0.08, cacheWrite: 1,
      },
      { id: 'qwen3.7-flash', name: 'Qwen3.7 Flash', providerId: 'qwen', input: 0.2, output: 0.8, cacheRead: 0.02, cacheWrite: 0.25 },
      { id: 'qwen3.6-flash', name: 'Qwen3.6 Flash', providerId: 'qwen', input: 1.2, output: 7.2, cacheRead: 0.12, cacheWrite: 1.5 },
      { id: 'qwen3.5-flash', name: 'Qwen3.5 Flash', providerId: 'qwen', input: 0.2, output: 2, cacheRead: 0.02, cacheWrite: 0.25 },
      {
        id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', providerId: 'qwen',
        input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5,
        tiers: [
          { maxInputTokens: 256_000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5 },
          { maxInputTokens: 1_000_000, input: 6, output: 24, cacheRead: 0.6, cacheWrite: 7.5 },
        ],
      },
      {
        id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', providerId: 'qwen',
        input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5,
        tiers: [
          { maxInputTokens: 256_000, input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
          { maxInputTokens: 1_000_000, input: 8, output: 48, cacheRead: 0.8, cacheWrite: 10 },
        ],
      },
      {
        id: 'qwen3.8-max', name: 'Qwen3.8 Max', providerId: 'qwen',
        input: 12, output: 36, cacheRead: 1.2, cacheWrite: 15,
      },
      {
        id: 'qwen4-max', name: 'Qwen4 Max', providerId: 'qwen',
        input: 10, output: 30, cacheRead: 1, cacheWrite: 12.5,
      },
      {
        id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', providerId: 'qwen',
        input: 0.8, output: 4.8, cacheRead: 0.08, cacheWrite: 1,
        tiers: [
          { maxInputTokens: 128_000, input: 0.8, output: 4.8, cacheRead: 0.08, cacheWrite: 1 },
          { maxInputTokens: 256_000, input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
          { maxInputTokens: 1_000_000, input: 4, output: 24, cacheRead: 0.4, cacheWrite: 5 },
        ],
      },
      {
        id: 'qwen3.7-max', name: 'Qwen3.7 Max', providerId: 'qwen',
        input: 12, output: 36, cacheRead: 1.2, cacheWrite: 15,
      },
      {
        id: 'qwen-plus', name: 'Qwen Plus', providerId: 'qwen',
        input: 0.8, output: 2, cacheRead: 0.08, cacheWrite: 1,
        tiers: [
          { maxInputTokens: 128_000, input: 0.8, output: 2, cacheRead: 0.08, cacheWrite: 1 },
          { maxInputTokens: 256_000, input: 2.4, output: 20, cacheRead: 0.24, cacheWrite: 3 },
          { maxInputTokens: 1_000_000, input: 4.8, output: 48, cacheRead: 0.48, cacheWrite: 6 },
        ],
      },
      {
        id: 'qwen-max', name: 'Qwen Max', providerId: 'qwen',
        input: 2.4, output: 9.6, cacheRead: 0.24, cacheWrite: 3,
      },
    ],
    plans: [
      { name: 'Token Plan 个人版 · Lite', price: '¥39/月', quota: '11,500 Credits/月', note: '活动价，以百炼控制台为准。' },
      { name: 'Token Plan 个人版 · Essential', price: '¥79/月', quota: '25,500 Credits/月', note: '活动价（原价 ¥120）。' },
      { name: 'Token Plan 个人版 · Standard', price: '¥139/月', quota: '45,000 Credits/月', note: '含 Agent Harness 权益，活动价（原价 ¥180）。' },
      { name: 'Token Plan 个人版 · Pro', price: '¥499/月', quota: '180,000 Credits/月', note: '支持 6-8 并发 Agent。' },
      { name: 'Token Plan 团队版 · 标准坐席', price: '¥150/坐席/月', quota: '25,000 Credits/坐席/月' },
      { name: 'Token Plan 团队版 · 高级坐席', price: '¥550/坐席/月', quota: '100,000 Credits/坐席/月' },
      { name: 'Token Plan 团队版 · 尊享坐席', price: '¥1,298/坐席/月', quota: '250,000 Credits/坐席/月' },
      { name: 'Token Plan 团队版 · 共享用量包', price: '¥5,000/个', quota: '625,000 Credits/个' },
    ],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    docsUrl: 'https://docs.bigmodel.cn/cn/guide/start/pricing',
    checkedAt: '2026-12-01',
    notes: [
      '缓存存储当前限时免费；缓存命中按单独单价计费。',
      '按量计费，Batch API 为标准价 5 折。',
    ],
    models: [
      { id: 'glm-5-3', name: 'GLM-5.3', providerId: 'zhipu', input: 8, output: 28, cacheRead: 2, cacheWrite: 8 },
      { id: 'glm-5-3-flash', name: 'GLM-5.3 Flash', providerId: 'zhipu', input: 0.8, output: 2.8, cacheRead: 0.23, cacheWrite: 0.8 },
      { id: 'glm-5-3-flashx', name: 'GLM-5.3 FlashX', providerId: 'zhipu', input: 2, output: 7, cacheRead: 0.57, cacheWrite: 2 },
      {
        id: 'glm-5-turbo', name: 'GLM-5 Turbo', providerId: 'zhipu',
        input: 5, output: 22, cacheRead: 1.2, cacheWrite: 5,
        tiers: [
          { maxInputTokens: 32_000, input: 5, output: 22, cacheRead: 1.2, cacheWrite: 5 },
          { maxInputTokens: 1_000_000, input: 7, output: 26, cacheRead: 1.8, cacheWrite: 7 },
        ],
      },
      {
        id: 'glm-5', name: 'GLM-5', providerId: 'zhipu',
        input: 4, output: 18, cacheRead: 1, cacheWrite: 4,
        tiers: [
          { maxInputTokens: 32_000, input: 4, output: 18, cacheRead: 1, cacheWrite: 4 },
          { maxInputTokens: 1_000_000, input: 6, output: 22, cacheRead: 1.5, cacheWrite: 6 },
        ],
      },
      { id: 'glm-4-5-air', name: 'GLM-4.5 Air', providerId: 'zhipu', input: 0.8, output: 2, cacheRead: 0.16, cacheWrite: 0.8 },
      { id: 'glm-4-7-flashx', name: 'GLM-4.7 FlashX', providerId: 'zhipu', input: 0.5, output: 3, cacheRead: 0.1, cacheWrite: 0.5 },
      { id: 'glm-4-long', name: 'GLM-4 Long', providerId: 'zhipu', input: 1, output: 1, cacheRead: 0.5, cacheWrite: 1 },
      { id: 'glm-5-2', name: 'GLM-5.2', providerId: 'zhipu', input: 8, output: 28, cacheRead: 2, cacheWrite: 8 },
      {
        id: 'glm-5-1', name: 'GLM-5.1', providerId: 'zhipu',
        input: 6, output: 24, cacheRead: 1.3, cacheWrite: 6,
        tiers: [
          { maxInputTokens: 32_000, input: 6, output: 24, cacheRead: 1.3, cacheWrite: 6 },
          { maxInputTokens: 1_000_000, input: 8, output: 28, cacheRead: 2, cacheWrite: 8 },
        ],
      },
      {
        id: 'glm-4-7', name: 'GLM-4.7', providerId: 'zhipu',
        input: 3, output: 14, cacheRead: 0.6, cacheWrite: 3,
        tiers: [
          { maxInputTokens: 32_000, input: 2, output: 8, cacheRead: 0.4, cacheWrite: 2 },
          { maxInputTokens: 200_000, input: 4, output: 16, cacheRead: 0.8, cacheWrite: 4 },
        ],
      },
    ],
    plans: [
      { name: '按量计费', price: '按官方 token 单价', note: 'Coding Plan 等订阅套餐以智谱官网为准。' },
    ],
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    docsUrl: 'https://platform.kimi.com/',
    checkedAt: '2026-12-01',
    notes: [
      'API 按输入、缓存写入、缓存命中、输出分别计费。',
      '企业订阅与会员套餐以 Kimi 官网为准。',
    ],
    models: [
      { id: 'kimi-k3-1-pro', name: 'Kimi K3.1 Pro', providerId: 'moonshot', input: 13, output: 68, cacheRead: 1.3, cacheWrite: 13 },
      { id: 'kimi-k3', name: 'Kimi K3', providerId: 'moonshot', input: 20, output: 100, cacheRead: 2, cacheWrite: 20 },
      { id: 'kimi-k2-6', name: 'Kimi K2.6', providerId: 'moonshot', input: 6.5, output: 27, cacheRead: 1.1, cacheWrite: 6.5 },
      { id: 'kimi-k2-7-code', name: 'Kimi K2.7 Code', providerId: 'moonshot', input: 6.8, output: 29, cacheRead: 1.4, cacheWrite: 6.8 },
    ],
    plans: [
      { name: '自助充值 · 按量付费', price: '按官方 token 单价', note: '支持按调用量扣费。' },
      { name: '企业订阅', price: '需联系销售', note: '含 SLA、弹性限速与专属支持。' },
    ],
  },
  {
    id: 'doubao',
    name: '字节跳动 豆包',
    docsUrl: 'https://www.volcengine.com/docs/82379/1099320',
    checkedAt: '2026-12-01',
    notes: [
      '火山方舟按量计费；以下为公开报道/官方文章中的参考单价，具体以火山方舟控制台为准。',
      '缓存命中输入单独计价。',
    ],
    models: [
      { id: 'doubao-seed-2-1-pro', name: 'Doubao Seed 2.1 Pro', providerId: 'doubao', input: 6, output: 30, cacheRead: 1.2, cacheWrite: 6 },
      { id: 'doubao-1-6', name: 'Doubao 1.6', providerId: 'doubao', input: 0.8, output: 8, cacheRead: 0.16, cacheWrite: 0.8 },
    ],
    plans: [
      { name: '按量计费', price: '按官方 token 单价', note: 'Agent/Coding Plan 等订阅以火山方舟官网为准。' },
    ],
  },
];


export const DOMESTIC_MODELS = DOMESTIC_PROVIDERS.flatMap(p => p.models);

export function getProvider(providerId) {
  return DOMESTIC_PROVIDERS.find(p => p.id === providerId);
}
