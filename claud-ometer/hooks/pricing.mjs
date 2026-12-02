// Claud-ometer 定价（人民币 / 百万 tokens），移植自 Claud-ometer-cn/src/config/pricing.ts。
// 内部所有费用统一按人民币计算；Claude 官方美元价按 USD_CNY 折算一次后入表。
// 只依赖本目录的 pricing-data.mjs（纯数据），可在 hooks 沙箱与 node 下运行。

import { USD_CNY, DOMESTIC_MODELS, DOMESTIC_PROVIDERS } from "./pricing-data.mjs";

export { USD_CNY, DOMESTIC_PROVIDERS };

const DATE_SUFFIX = /-\d{8}$/;

/** Claude 官方价为美元/百万 tokens，这里一次性折算为人民币。 */
function priceUsd(input, output, cacheRead) {
  return {
    inputPerMillion: input * USD_CNY,
    outputPerMillion: output * USD_CNY,
    cacheWritePerMillion: input * 1.25 * USD_CNY,
    cacheWrite1hPerMillion: input * 2 * USD_CNY,
    cacheReadPerMillion: cacheRead * USD_CNY,
  };
}

/** Claude 第一方 API 价格（折算后的人民币价），核对于 2026-10-01。 */
export const MODEL_PRICING = {
  "claude-fable-5-1": priceUsd(10, 50, 0.25),
  "claude-mythos-5-1": priceUsd(10, 50, 0.25),
  "claude-fable-5": priceUsd(10, 50, 1),
  "claude-mythos-5": priceUsd(10, 50, 1),
  "claude-opus-5-5": priceUsd(4, 20, 0.2),
  "claude-opus-5": priceUsd(5, 25, 0.5),
  "claude-opus-4-8": priceUsd(5, 25, 0.5),
  "claude-opus-4-7": priceUsd(5, 25, 0.5),
  "claude-opus-4-6": priceUsd(5, 25, 0.5),
  "claude-opus-4-5": priceUsd(5, 25, 0.5),
  "claude-opus-4-1": priceUsd(15, 75, 1.5),
  "claude-opus-4": priceUsd(15, 75, 1.5),
  "claude-sonnet-5-5": priceUsd(2, 10, 0.2),
  "claude-sonnet-5": priceUsd(2, 10, 0.2),
  "claude-sonnet-4-6": priceUsd(3, 15, 0.3),
  "claude-sonnet-4-5": priceUsd(3, 15, 0.3),
  "claude-sonnet-4": priceUsd(3, 15, 0.3),
  "claude-haiku-4-5": priceUsd(1, 5, 0.1),
  "claude-haiku-3-5": priceUsd(0.8, 4, 0.08),
};

/** 国产模型官方价格本身就是人民币，直接作为内部计价基准。 */
for (const m of DOMESTIC_MODELS) {
  MODEL_PRICING[m.id] = {
    inputPerMillion: m.input,
    outputPerMillion: m.output,
    cacheWritePerMillion: m.cacheWrite ?? m.input,
    cacheWrite1hPerMillion: m.cacheWrite ?? m.input,
    cacheReadPerMillion: m.cacheRead ?? m.input * 0.1,
    tiers: m.tiers?.map((t) => ({
      maxInputTokens: t.maxInputTokens,
      inputPerMillion: t.input,
      outputPerMillion: t.output,
      cacheWritePerMillion: t.cacheWrite ?? t.input,
      cacheReadPerMillion: t.cacheRead ?? t.input * 0.1,
    })),
    offPeakMultiplier: m.peakOffPeak ? 0.5 : undefined,
    timeRules: m.timeRules,
  };
}

/** 模型规范 id → 展示名（国产目录里的官方名）。 */
export const MODEL_LABELS = Object.fromEntries(DOMESTIC_MODELS.map((m) => [m.id, m.name]));

/** 计价来源：auto = 各厂商官方价，其余为平台转售价覆盖。 */
export const PRICING_SOURCE_LABELS = {
  auto: "按模型厂商官方价",
  qwen: "阿里云百炼",
  deepseek: "DeepSeek 官方",
  zhipu: "智谱 GLM",
  moonshot: "月之暗面 Kimi",
  doubao: "字节豆包",
};

export const PRICING_SOURCES = Object.keys(PRICING_SOURCE_LABELS);

/** 平台转售/套餐价覆盖：选择平台后优先使用该平台对同一模型的报价。 */
const SOURCE_PRICE_OVERRIDES = {
  qwen: {
    // 百炼页面 DeepSeek V4 Pro 为 12/24 元；夜间 22:00-08:00 五折
    "deepseek-v4-pro": {
      inputPerMillion: 12,
      outputPerMillion: 24,
      cacheWritePerMillion: 12,
      cacheWrite1hPerMillion: 12,
      cacheReadPerMillion: 0.3,
      offPeakMultiplier: undefined,
      timeRules: [
        { days: "all", startHour: 22, endHour: 24, multiplier: 0.5 },
        { days: "all", startHour: 0, endHour: 8, multiplier: 0.5 },
        { days: "all", startHour: 0, endHour: 24, multiplier: 1 },
      ],
    },
  },
};

let activePricingSource = "auto";
export function setActivePricingSource(source) {
  activePricingSource = source && source in PRICING_SOURCE_LABELS && source !== "auto"
    ? source
    : "auto";
}
export function getActivePricingSource() {
  return activePricingSource;
}

/** 把 transcript 中的国产模型 ID 归一到价格目录里的规范 id。 */
export function domesticModelKey(model) {
  const m = String(model).toLowerCase();
  if (m.includes("deepseek")) return m.includes("pro") ? "deepseek-v4-pro" : "deepseek-flash";
  if (m.includes("qwen")) {
    if (m.includes("flash")) {
      if (m.includes("3.7") || m.includes("3-7")) return "qwen3.7-flash";
      if (m.includes("3.6") || m.includes("3-6")) return "qwen3.6-flash";
      if (m.includes("3.5") || m.includes("3-5")) return "qwen3.5-flash";
      return "qwen3.8-flash";
    }
    if (m.includes("plus")) {
      if (m.includes("3.7") || m.includes("3-7")) return "qwen3.7-plus";
      if (m.includes("3.6") || m.includes("3-6")) return "qwen3.6-plus";
      if (m.includes("3.5") || m.includes("3-5")) return "qwen3.5-plus";
      return "qwen-plus";
    }
    if (m.includes("max")) {
      if (m.includes("4-max") || m.includes("4.")) return "qwen4-max";
      if (m.includes("3.8") || m.includes("3-8")) return "qwen3.8-max";
      if (m.includes("3.7") || m.includes("3-7")) return "qwen3.7-max";
      return "qwen-max";
    }
    return "qwen3.8-flash";
  }
  if (m.includes("glm")) {
    if (m.includes("4.7") || m.includes("4-7")) {
      return m.includes("flashx") ? "glm-4-7-flashx" : "glm-4-7";
    }
    if (m.includes("flashx")) return "glm-5-3-flashx";
    if (m.includes("flash")) return "glm-5-3-flash";
    if (m.includes("turbo")) return "glm-5-turbo";
    if (m.includes("4.5") || m.includes("4-5")) return "glm-4-5-air";
    if (m.includes("long")) return "glm-4-long";
    if (m.includes("5.2") || m.includes("5-2")) return "glm-5-2";
    if (m.includes("5.1") || m.includes("5-1")) return "glm-5-1";
    if (m.includes("5.3") || m.includes("5-3")) return "glm-5-3";
    return "glm-5";
  }
  if (m.includes("kimi")) {
    if (m.includes("k2.7") || m.includes("k2-7")) return "kimi-k2-7-code";
    if (m.includes("k2.6") || m.includes("k2-6")) return "kimi-k2-6";
    return m.includes("k3.1") || m.includes("k3-1") ? "kimi-k3-1-pro" : "kimi-k3";
  }
  if (m.includes("doubao")) {
    return m.includes("2.1") || m.includes("2-1") ? "doubao-seed-2-1-pro" : "doubao-1-6";
  }
  return null;
}

const FAMILY_FALLBACK = [
  ["fable", "claude-fable-5-1"],
  ["mythos", "claude-mythos-5-1"],
  ["opus", "claude-opus-5-5"],
  ["sonnet", "claude-sonnet-5-5"],
  ["haiku", "claude-haiku-4-5"],
];

/** Rates for a model ID as it appears in transcripts. */
export function getModelPricing(model) {
  const domestic = domesticModelKey(model);
  if (domestic && MODEL_PRICING[domestic]) {
    const base = MODEL_PRICING[domestic];
    const override = SOURCE_PRICE_OVERRIDES[activePricingSource]?.[domestic];
    return override ? { ...base, ...override } : base;
  }
  const key = String(model);
  const exact = MODEL_PRICING[key] || MODEL_PRICING[key.replace(DATE_SUFFIX, "")];
  if (exact) return exact;
  for (const [family, id] of FAMILY_FALLBACK) {
    if (key.includes(family)) return MODEL_PRICING[id];
  }
  return null;
}

/** 统计分组的规范 key：国产归一到目录 id，Claude 去掉日期快照后缀。 */
export function statsModelKey(model) {
  const domestic = domesticModelKey(model);
  if (domestic) return domestic;
  const key = String(model);
  return key.replace(DATE_SUFFIX, "");
}

/** 展示名：国产用官方名，Claude 用「Family 5.5」样式。 */
export function modelLabel(model) {
  const key = statsModelKey(model);
  if (MODEL_LABELS[key]) return MODEL_LABELS[key];
  const m = key.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}`;
  const raw = String(model);
  if (raw === "<synthetic>" || raw === "") return "合成消息";
  return raw;
}

/** 模型家族（饼图 / 成本分布按家族合并，与 cn 版 getModelDisplayName 一致）。 */
export function modelDisplayName(model) {
  const m = String(model).toLowerCase();
  if (m.includes("fable") || m.includes("mythos")) return "Fable";
  if (m.includes("opus")) return "Opus";
  if (m.includes("sonnet")) return "Sonnet";
  if (m.includes("haiku")) return "Haiku";
  if (m.includes("deepseek")) return "DeepSeek";
  if (m.includes("qwen")) return "Qwen";
  if (m.includes("glm")) return "GLM";
  if (m.includes("kimi")) return "Kimi";
  if (m.includes("doubao")) return "Doubao";
  return modelLabel(model);
}

/** 终端能用的家族色（Text color），与 cn 版 CSS 色系对应。 */
export function modelColor(model) {
  const family = modelDisplayName(model);
  if (family === "Fable") return "magenta";
  if (family === "Opus") return "red";
  if (family === "Sonnet") return "blue";
  if (family === "Haiku") return "green";
  if (family === "DeepSeek") return "blue";
  if (family === "Qwen") return "magenta";
  if (family === "GLM") return "green";
  if (family === "Kimi") return "yellow";
  if (family === "Doubao") return "magenta";
  return "gray";
}

/** 「Opus 5.5」「Haiku 4.5」这类精确模型名（价格参考表用）。 */
export function getModelVersionLabel(model) {
  const m = String(model).replace(DATE_SUFFIX, "").match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/);
  if (!m) return modelLabel(model);
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}`;
}

/** 费用分析页「价格参考」列出的当前 Claude 模型。 */
export const CURRENT_CLAUDE_IDS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5", "claude-fable-5-1"];

/** 价格页横向对比的国产代表模型。 */
export const COMPARE_IDS = [
  "deepseek-flash",
  "qwen3.8-flash",
  "qwen3.7-plus",
  "glm-5-3",
  "glm-5-3-flash",
  "kimi-k3-1-pro",
  "doubao-seed-2-1-pro",
];

/** DeepSeek 高峰时段（北京时间工作日 9-12、14-18），其余为空闲时段。 */
export function isDeepSeekOffPeak(at) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return false;
  const bj = new Date(t + 8 * 3600_000);
  const day = bj.getUTCDay();
  if (day === 0 || day === 6) return true;
  const hour = bj.getUTCHours() + bj.getUTCMinutes() / 60;
  const peak = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
  return !peak;
}

function chinaTimeParts(at) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const bj = new Date(t + 8 * 3600_000);
  return { day: bj.getUTCDay(), hour: bj.getUTCHours() + bj.getUTCMinutes() / 60 };
}

function timeMultiplier(pricing, at) {
  if (!at) return 1;
  if (pricing.timeRules?.length) {
    const parts = chinaTimeParts(at);
    if (!parts) return 1;
    const isWeekend = parts.day === 0 || parts.day === 6;
    for (const rule of pricing.timeRules) {
      const dayMatch = rule.days === "all"
        || (rule.days === "weekday" && !isWeekend)
        || (rule.days === "weekend" && isWeekend);
      if (dayMatch && parts.hour >= rule.startHour && parts.hour < rule.endHour) {
        return rule.multiplier;
      }
    }
    return 1;
  }
  if (pricing.offPeakMultiplier && isDeepSeekOffPeak(at)) return pricing.offPeakMultiplier;
  return 1;
}

/** 成本模式：缓存 token 相对 API 价的折扣倍率（与 cn 版一致）。 */
export const COST_MODES = ["api", "conservative", "subscription"];
export const DEFAULT_COST_MODE = "api";
export const COST_MODE_LABELS = {
  api: { name: "API 等效", description: "按已公布的 API 价格计算该用量的费用" },
  conservative: { name: "保守估算", description: "缓存 token 打折计算——订阅用户的上限估算" },
  subscription: { name: "订阅估算", description: "近似 Claude Code 订阅套餐的实际计费" },
};
const COST_MODE_MULTIPLIERS = {
  api: { cacheWrite: 1, cacheRead: 1 },
  conservative: { cacheWrite: 0.15, cacheRead: 0.05 },
  subscription: { cacheWrite: 0.08, cacheRead: 0.01 },
};

export function zeroCosts() {
  return { api: 0, conservative: 0, subscription: 0 };
}

export function addCosts(a, b) {
  return {
    api: a.api + b.api,
    conservative: a.conservative + b.conservative,
    subscription: a.subscription + b.subscription,
  };
}

/**
 * 三种口径的成本（人民币）。tokens: { input, output, cacheRead, cacheWrite, cacheWrite1h }。
 * `at` 传入消息时间后，DeepSeek 等峰谷价模型会按空闲时段 5 折计算。
 */
export function calculateCostAllModes(model, tokens, at) {
  const out = zeroCosts();
  const pricing = getModelPricing(model);
  if (!pricing) return out;
  const inputTokens = tokens.input || 0;
  const outputTokens = tokens.output || 0;
  const cacheWriteTokens = tokens.cacheWrite || 0;
  const cacheReadTokens = tokens.cacheRead || 0;
  const cacheWrite1hTokens = tokens.cacheWrite1h || 0;

  const tier = pricing.tiers?.find((t) => inputTokens <= t.maxInputTokens)
    ?? (pricing.tiers ? pricing.tiers[pricing.tiers.length - 1] : undefined);
  const inputRate = tier?.inputPerMillion ?? pricing.inputPerMillion;
  const outputRate = tier?.outputPerMillion ?? pricing.outputPerMillion;
  const writeRate = tier?.cacheWritePerMillion ?? pricing.cacheWritePerMillion;
  const write1hRate = tier ? writeRate : pricing.cacheWrite1hPerMillion;
  const readRate = tier?.cacheReadPerMillion ?? pricing.cacheReadPerMillion;

  const baseCost = (inputTokens / 1_000_000) * inputRate + (outputTokens / 1_000_000) * outputRate;
  const write1h = Math.min(cacheWrite1hTokens, cacheWriteTokens);
  const cacheWriteCost =
    ((cacheWriteTokens - write1h) / 1_000_000) * writeRate + (write1h / 1_000_000) * write1hRate;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * readRate;
  const time = timeMultiplier(pricing, at);

  for (const mode of COST_MODES) {
    const m = COST_MODE_MULTIPLIERS[mode];
    out[mode] = (baseCost + cacheWriteCost * m.cacheWrite + cacheReadCost * m.cacheRead) * time;
  }
  return out;
}

/** API 等效成本（人民币），兼容旧调用点。 */
export function calculateCostCny(model, tokens, at) {
  return calculateCostAllModes(model, tokens, at).api;
}

/** 缓存节省（相对于按输入价计费）：与成本模式无关，按当前计价来源。 */
export function cacheSavingsFor(model, cacheReadTokens) {
  const pricing = getModelPricing(model);
  if (!pricing) return 0;
  const full = (cacheReadTokens / 1_000_000) * pricing.inputPerMillion;
  const cache = (cacheReadTokens / 1_000_000) * pricing.cacheReadPerMillion;
  return full - cache;
}

/** 价格页：同一用量在某国产模型标准档 API 下的费用（CNY）。 */
export function estimateWithModel(modelId, usage) {
  const model = DOMESTIC_MODELS.find((m) => m.id === modelId);
  if (!model) return 0;
  const cacheRead = model.cacheRead ?? model.input * 0.1;
  const cacheWrite = model.cacheWrite ?? model.input;
  return (
    (usage.input / 1_000_000) * model.input +
    (usage.output / 1_000_000) * model.output +
    (usage.cacheRead / 1_000_000) * cacheRead +
    (usage.cacheWrite / 1_000_000) * cacheWrite
  );
}

/** 价格页要展示的厂商目录（纯数据，供 props 用）。 */
export function providerCatalog() {
  return DOMESTIC_PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    docsUrl: p.docsUrl,
    plansUrl: p.plansUrl,
    checkedAt: p.checkedAt,
    notes: p.notes,
    plans: p.plans,
    models: p.models.map((m) => ({
      id: m.id,
      name: m.name,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheWrite: m.cacheWrite,
      peakOffPeak: m.peakOffPeak === true,
      tiers: m.tiers,
      note: m.note,
    })),
  }));
}

/** 费用页价格参考表的行。 */
export function claudePricingRows() {
  return CURRENT_CLAUDE_IDS.map((id) => {
    const p = MODEL_PRICING[id];
    return {
      id,
      label: getModelVersionLabel(id),
      input: p.inputPerMillion,
      output: p.outputPerMillion,
      cacheWrite5m: p.cacheWritePerMillion,
      cacheWrite1h: p.cacheWrite1hPerMillion,
      cacheRead: p.cacheReadPerMillion,
    };
  });
}
