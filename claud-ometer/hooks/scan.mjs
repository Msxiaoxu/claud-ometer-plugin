// Claud-ometer 的转录解析与统计（纯 JS，无 node 依赖）。
// 移植自 Claud-ometer-cn/src/lib/claude-data/reader.ts 的全部口径：
//   - 同一 message.id 的多行按最大 usage 计一次；
//   - 时间筛选按消息时间精确归属（本地日/小时）；
//   - stats-cache.json + 转录补充（supplemental）合并出「全部」口径；
//   - 成本三种模式、按模型/家族/项目/来源/日聚合；
//   - 会话详情消息、全文搜索、月度支出与缺口标记。
// bin/scan-cli.mjs 在 node 里跑；hooks 的 $.fs 兜底只用最终化的一小部分。

import {
  calculateCostAllModes,
  zeroCosts,
  addCosts,
  statsModelKey,
  modelLabel,
  modelDisplayName,
  getModelPricing,
  cacheSavingsFor,
  estimateWithModel,
  COMPARE_IDS,
  claudePricingRows,
  providerCatalog,
  USD_CNY,
  DEFAULT_COST_MODE,
  COST_MODES,
} from "./pricing.mjs";

export const FILE_BYTE_LIMIT = 4 * 1024 * 1024;
export const NODE_FILE_BYTE_LIMIT = 64 * 1024 * 1024;
export const SNAPSHOT_VERSION = 2;
export const COWORK_PROJECT_ID = "claude-desktop-cowork";
export const COWORK_PROJECT_NAME = "Cowork";
export const MESSAGE_TEXT_LIMIT = 500;

// ---- 设置与时间范围 -------------------------------------------------------

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function localDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayKey(now) {
  return localDateKey(now == null ? Date.now() : now);
}

export function daysAgoKey(days, now) {
  const d = new Date(now == null ? Date.now() : now);
  d.setDate(d.getDate() - days);
  return localDateKey(d.getTime());
}

export function monthKeyOf(dayKey) {
  return String(dayKey).slice(0, 7);
}

function parseDayParts(day) {
  const [y, m, d] = String(day).split("-").map(Number);
  return [y || 1970, (m || 1) - 1, d || 1];
}

/** 本地时间的毫秒边界：起始含、结束含（秒/毫秒补到最大）。 */
export function dayBoundaryMs(day, hour, minute, second, isEnd) {
  const [y, m, d] = parseDayParts(day);
  return new Date(y, m, d, hour, minute, second, isEnd ? 999 : 0).getTime();
}

export function normalizeSettings(raw, now) {
  const base = defaultSettings(now);
  if (!raw || typeof raw !== "object") return base;
  const out = { ...base };
  const r = raw.range && typeof raw.range === "object" ? raw.range : null;
  if (r) {
    const mode = r.mode === "all" || r.mode === "hour" || r.mode === "day" ? r.mode : "day";
    const day = r.day && typeof r.day === "object" ? r.day : {};
    const hour = r.hour && typeof r.hour === "object" ? r.hour : {};
    out.range = {
      mode,
      day: {
        dayFrom: validDay(day.dayFrom) || base.range.day.dayFrom,
        dayTo: validDay(day.dayTo) || base.range.day.dayTo,
        startHour: clampInt(day.startHour, 0, 23, 0),
        startMinute: clampInt(day.startMinute, 0, 59, 0),
        startSecond: clampInt(day.startSecond, 0, 59, 0),
        endHour: clampInt(day.endHour, 0, 23, 23),
        endMinute: clampInt(day.endMinute, 0, 59, 59),
        endSecond: clampInt(day.endSecond, 0, 59, 59),
      },
      hour: {
        date: validDay(hour.date) || todayKey(now),
        startHour: clampInt(hour.startHour, 0, 23, 0),
        endHour: clampInt(hour.endHour, 0, 23, 23),
      },
    };
  }
  out.costMode = COST_MODES.includes(raw.costMode) ? raw.costMode : base.costMode;
  out.currency = raw.currency === "USD" ? "USD" : "CNY";
  out.pricingSource = typeof raw.pricingSource === "string" ? raw.pricingSource : "auto";
  out.pricingEnabled = raw.pricingEnabled !== false;
  out.sections = raw.sections && typeof raw.sections === "object" ? { ...raw.sections } : {};
  return out;
}

function validDay(day) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function defaultSettings(now) {
  return {
    range: {
      mode: "day",
      day: {
        dayFrom: daysAgoKey(29, now),
        dayTo: todayKey(now),
        startHour: 0, startMinute: 0, startSecond: 0,
        endHour: 23, endMinute: 59, endSecond: 59,
      },
      hour: { date: todayKey(now), startHour: 0, endHour: 23 },
    },
    costMode: DEFAULT_COST_MODE,
    currency: "CNY",
    pricingSource: "auto",
    pricingEnabled: true,
    sections: {},
  };
}

/** 把设置里的时间筛选换算成毫秒范围和标签。 */
export function rangeBounds(settings, now) {
  const range = settings?.range ?? defaultSettings(now).range;
  if (range.mode === "all") {
    return { mode: "all", fromMs: 0, toMs: Number.MAX_SAFE_INTEGER, label: "全部时间", isFiltered: false };
  }
  if (range.mode === "hour") {
    const h = range.hour;
    const start = Math.min(h.startHour, h.endHour);
    const end = Math.max(h.startHour, h.endHour);
    const fromMs = dayBoundaryMs(h.date, start, 0, 0, false);
    const toMs = dayBoundaryMs(h.date, end, 59, 59, true);
    return {
      mode: "hour",
      fromMs,
      toMs,
      label: `${fmtDayKey(h.date)} ${pad2(start)}:00 – ${pad2(end)}:59`,
      isFiltered: true,
    };
  }
  const d = range.day;
  const fromMs = dayBoundaryMs(d.dayFrom, d.startHour, d.startMinute, d.startSecond, false);
  const toMs = dayBoundaryMs(d.dayTo, d.endHour, d.endMinute, d.endSecond, true);
  const dates = d.dayFrom === d.dayTo ? fmtDayKey(d.dayFrom) : `${fmtDayKey(d.dayFrom)} – ${fmtDayKey(d.dayTo)}`;
  return {
    mode: "day",
    fromMs,
    toMs,
    label: `${dates} ${pad2(d.startHour)}:${pad2(d.startMinute)}:${pad2(d.startSecond)} – ${pad2(d.endHour)}:${pad2(d.endMinute)}:${pad2(d.endSecond)}`,
    isFiltered: true,
  };
}

export function fmtDayKey(day) {
  const [y, m, d] = parseDayParts(day);
  return `${y}/${m + 1}/${d}`;
}

export function fmtDateTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function fmtDuration(ms) {
  const seconds = Math.floor((Number(ms) || 0) / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours} 小时 ${minutes % 60} 分`;
  if (minutes > 0) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${seconds} 秒`;
}

// ---- 转录解析 -------------------------------------------------------------

/** Claude Desktop 的 audit.jsonl 把时间写在 _audit_timestamp 下，统一成 timestamp。 */
function normalizeLine(msg) {
  if (!msg.timestamp && typeof msg._audit_timestamp === "string") {
    msg.timestamp = msg._audit_timestamp;
  }
  return msg;
}

function usageOf(msg) {
  const usage = msg.message?.usage;
  if (!usage) return null;
  return {
    input: usage.input_tokens || 0,
    output: usage.output_tokens || 0,
    cacheRead: usage.cache_read_input_tokens || 0,
    cacheWrite: usage.cache_creation_input_tokens || 0,
    cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens || 0,
  };
}

/** usage 增量：同一 message.id 的多行取每项最大值，只累加增量。 */
function takeUsage(msg, seen) {
  const current = usageOf(msg);
  if (!current) return null;
  const id = msg.message?.id;
  if (!id) return { tokens: current, isNewTurn: true };
  const prev = seen.get(id);
  if (!prev) {
    seen.set(id, current);
    return { tokens: current, isNewTurn: true };
  }
  seen.set(id, {
    input: Math.max(prev.input, current.input),
    output: Math.max(prev.output, current.output),
    cacheRead: Math.max(prev.cacheRead, current.cacheRead),
    cacheWrite: Math.max(prev.cacheWrite, current.cacheWrite),
    cacheWrite1h: Math.max(prev.cacheWrite1h, current.cacheWrite1h),
  });
  return {
    tokens: {
      input: Math.max(0, current.input - prev.input),
      output: Math.max(0, current.output - prev.output),
      cacheRead: Math.max(0, current.cacheRead - prev.cacheRead),
      cacheWrite: Math.max(0, current.cacheWrite - prev.cacheWrite),
      cacheWrite1h: Math.max(0, current.cacheWrite1h - prev.cacheWrite1h),
    },
    isNewTurn: false,
  };
}

function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addTokens(into, t) {
  into.input += t.input || 0;
  into.output += t.output || 0;
  into.cacheRead += t.cacheRead || 0;
  into.cacheWrite += t.cacheWrite || 0;
}

function addModelToken(map, model, tokens) {
  const key = model || "unknown";
  const row = map[key] ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  addTokens(row, tokens);
  map[key] = row;
}

function toolCallsIn(content) {
  const out = [];
  if (!Array.isArray(content)) return out;
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "tool_use") {
      out.push(typeof block.name === "string" ? block.name : "unknown");
    }
  }
  return out;
}

function bump(map, key, by) {
  map[key] = (map[key] || 0) + by;
}

function dayBucket(map, key) {
  let row = map[key];
  if (!row) {
    row = { messages: 0, tools: 0 };
    map[key] = row;
  }
  return row;
}

/**
 * 解析一个转录文件的全文，一次遍历同时算出：
 *   - whole：整段会话（会话列表 / 详情用）
 *   - ranged：时间范围内（按消息时间归属；opts.range 为 null 时不算）
 *   - supp：stats-cache 之后的补充统计（opts.suppSkip 为 '' 表示全算；null 表示不算）
 */
export function parseTranscript(text, opts = {}) {
  const range = opts.range ?? null;
  const suppSkip = opts.suppSkip === undefined ? null : opts.suppSkip;
  const whole = {
    firstMs: 0,
    lastMs: 0,
    users: 0,
    assistants: 0,
    tools: 0,
    tokens: emptyTokens(),
    costs: zeroCosts(),
    modelTokens: {},
    models: [],
    toolsUsed: {},
    entrypoint: "",
    cwd: "",
    gitBranch: "",
    version: "",
    customTitle: "",
    slug: "",
    compactions: 0,
    microcompactions: 0,
    tokensSaved: 0,
    compactionTs: [],
  };
  const ranged = range
    ? {
      counted: false,
      startMs: 0,
      endMs: 0,
      messages: 0,
      userMessages: 0,
      assistantMessages: 0,
      toolCalls: 0,
      toolsUsed: {},
      tokens: emptyTokens(),
      costs: zeroCosts(),
      modelUsage: {},
      daily: {},
      dailyModelTokens: {},
      dailyModelCosts: {},
      hours: {},
    }
    : null;
  const supp = suppSkip !== null
    ? {
      counted: false,
      firstDate: "",
      messages: 0,
      tokens: 0,
      costs: zeroCosts(),
      daily: {},
      dailyModelTokens: {},
      dailyModelCosts: {},
      modelUsage: {},
      hours: {},
    }
    : null;

  const seenWhole = new Map();
  const seenRange = new Map();
  const seenSupp = new Map();
  const modelSet = new Set();

  const lines = String(text).split("\n");
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (!msg || typeof msg !== "object") continue;
    normalizeLine(msg);

    const tsRaw = typeof msg.timestamp === "string" ? msg.timestamp : "";
    const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;

    if (tsRaw) {
      if (!whole.firstMs) whole.firstMs = tsMs;
      if (Number.isFinite(tsMs) && tsMs > whole.lastMs) whole.lastMs = tsMs;
    }
    if (!whole.gitBranch && typeof msg.gitBranch === "string") whole.gitBranch = msg.gitBranch;
    if (!whole.cwd && typeof msg.cwd === "string") whole.cwd = msg.cwd;
    if (!whole.version && typeof msg.version === "string") whole.version = msg.version;
    if (!whole.entrypoint && typeof msg.entrypoint === "string") whole.entrypoint = msg.entrypoint;
    if (typeof msg.customTitle === "string" && msg.customTitle) whole.customTitle = msg.customTitle;
    if (typeof msg.slug === "string" && msg.slug) whole.slug = msg.slug;
    if (msg.compactMetadata) {
      whole.compactions += 1;
      if (tsRaw) whole.compactionTs.push(tsRaw);
    }
    if (msg.microcompactMetadata) {
      whole.microcompactions += 1;
      whole.tokensSaved += msg.microcompactMetadata.tokensSaved || 0;
      if (tsRaw) whole.compactionTs.push(tsRaw);
    }

    const type = msg.type;
    if (type === "user") {
      if (msg.message?.role === "user") whole.users += 1;
    } else if (type === "assistant") {
      whole.assistants += 1;
      const model = typeof msg.message?.model === "string" ? msg.message.model : "";
      if (model) modelSet.add(model);
      const usage = takeUsage(msg, seenWhole);
      if (usage) {
        addTokens(whole.tokens, usage.tokens);
        whole.costs = addCosts(whole.costs, calculateCostAllModes(model, usage.tokens, tsRaw || undefined));
        addModelToken(whole.modelTokens, model, usage.tokens);
      }
      const tools = toolCallsIn(msg.message?.content);
      for (const name of tools) bump(whole.toolsUsed, name, 1);
      whole.tools += tools.length;
    }

    if (ranged && Number.isFinite(tsMs) && tsMs >= range.fromMs && tsMs <= range.toMs) {
      if (!ranged.counted) {
        ranged.counted = true;
        ranged.startMs = tsMs;
      }
      ranged.endMs = tsMs;
      const day = localDateKey(tsMs);
      const bucket = dayBucket(ranged.daily, day);
      if (type === "user") {
        ranged.userMessages += 1;
        ranged.messages += 1;
        bucket.messages += 1;
      } else if (type === "assistant") {
        ranged.assistantMessages += 1;
        ranged.messages += 1;
        bucket.messages += 1;
        const model = typeof msg.message?.model === "string" ? msg.message.model : "";
        const usage = takeUsage(msg, seenRange);
        if (usage) {
          const tokens = usage.tokens;
          const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
          addTokens(ranged.tokens, tokens);
          const costs = calculateCostAllModes(model, tokens, tsRaw || undefined);
          ranged.costs = addCosts(ranged.costs, costs);
          if (model) {
            const mu = ranged.modelUsage[model] ?? {
              input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costs: zeroCosts(),
            };
            addTokens(mu, tokens);
            mu.costs = addCosts(mu.costs, costs);
            ranged.modelUsage[model] = mu;
            const dayTokens = ranged.dailyModelTokens[day] ?? {};
            dayTokens[model] = (dayTokens[model] || 0) + total;
            ranged.dailyModelTokens[day] = dayTokens;
            const dayCosts = ranged.dailyModelCosts[day] ?? {};
            dayCosts[model] = dayCosts[model] ? addCosts(dayCosts[model], costs) : { ...costs };
            ranged.dailyModelCosts[day] = dayCosts;
          }
          if (usage.isNewTurn) {
            const hour = String(new Date(tsMs).getHours()).padStart(2, "0");
            ranged.hours[hour] = (ranged.hours[hour] || 0) + 1;
          }
        }
        const tools = toolCallsIn(msg.message?.content);
        for (const name of tools) {
          ranged.toolCalls += 1;
          bucket.tools += 1;
          bump(ranged.toolsUsed, name, 1);
        }
      }
    }

    if (supp && tsRaw) {
      const date = tsRaw.slice(0, 10);
      if (!(suppSkip && date <= suppSkip)) {
        if (!supp.counted) {
          supp.counted = true;
          supp.firstDate = date;
        }
        if (type === "user" || type === "assistant") {
          supp.messages += 1;
          dayBucket(supp.daily, date).messages += 1;
        }
        if (type === "assistant") {
          const model = typeof msg.message?.model === "string" ? msg.message.model : "";
          const usage = takeUsage(msg, seenSupp);
          if (usage) {
            const tokens = usage.tokens;
            const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
            const costs = calculateCostAllModes(model, tokens, tsRaw);
            supp.tokens += total;
            supp.costs = addCosts(supp.costs, costs);
            if (model) {
              const mu = supp.modelUsage[model] ?? {
                input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costs: zeroCosts(),
              };
              addTokens(mu, tokens);
              mu.costs = addCosts(mu.costs, costs);
              supp.modelUsage[model] = mu;
              const dayTokens = supp.dailyModelTokens[date] ?? {};
              dayTokens[model] = (dayTokens[model] || 0) + total;
              supp.dailyModelTokens[date] = dayTokens;
              const dayCosts = supp.dailyModelCosts[date] ?? {};
              dayCosts[model] = dayCosts[model] ? addCosts(dayCosts[model], costs) : { ...costs };
              supp.dailyModelCosts[date] = dayCosts;
            }
            if (usage.isNewTurn) {
              const hour = tsRaw.slice(11, 13);
              supp.hours[hour] = (supp.hours[hour] || 0) + 1;
            }
          }
          const tools = toolCallsIn(msg.message?.content);
          if (tools.length > 0 && supp.daily[date]) supp.daily[date].tools += tools.length;
        }
      }
    }
  }

  whole.models = [...modelSet];
  return { whole, ranged, supp };
}

// ---- 会话详情与搜索 -------------------------------------------------------

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "tool_result") parts.push("[Tool Result]");
  }
  return parts.join("\n");
}

function clipText(text) {
  if (text.length <= MESSAGE_TEXT_LIMIT) return text;
  return text.slice(0, MESSAGE_TEXT_LIMIT) + "...";
}

/** 会话详情里的对话（与 cn 版 readMessages 一致：用户文本 + Claude 文本/工具名）。 */
export function readMessages(text, range) {
  const out = [];
  const lines = String(text).split("\n");
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (!msg || typeof msg !== "object") continue;
    normalizeLine(msg);
    const tsRaw = typeof msg.timestamp === "string" ? msg.timestamp : "";
    const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
    if (range) {
      if (!Number.isFinite(tsMs) || tsMs < range.fromMs || tsMs > range.toMs) continue;
    }
    if (msg.type === "user" && msg.message?.role === "user") {
      const content = msg.message.content;
      let body = "";
      if (typeof content === "string") body = content;
      else if (Array.isArray(content)) {
        body = content
          .map((c) => {
            if (!c || typeof c !== "object") return "";
            if (c.type === "text") return typeof c.text === "string" ? c.text : "";
            if (c.type === "tool_result") return "[Tool Result]";
            return "";
          })
          .filter(Boolean)
          .join("\n");
      }
      if (body && !body.startsWith("[Tool Result]")) {
        out.push({ role: "user", content: clipText(body), ts: tsRaw, tsMs });
      }
    }
    if (msg.type === "assistant" && msg.message?.content) {
      const content = msg.message.content;
      const toolCalls = [];
      let body = "";
      if (Array.isArray(content)) {
        for (const c of content) {
          if (!c || typeof c !== "object") continue;
          if (c.type === "text" && typeof c.text === "string") body += c.text + "\n";
          if (c.type === "tool_use") toolCalls.push(typeof c.name === "string" ? c.name : "unknown");
        }
      }
      if (body.trim() || toolCalls.length > 0) {
        const usage = msg.message.usage;
        out.push({
          role: "assistant",
          content: clipText(body.trim() || `[Used ${toolCalls.length} tool(s): ${toolCalls.join(", ")}]`),
          ts: tsRaw,
          tsMs,
          model: typeof msg.message.model === "string" ? msg.message.model : "",
          usage: usage
            ? {
              input: usage.input_tokens || 0,
              output: usage.output_tokens || 0,
              cacheRead: usage.cache_read_input_tokens || 0,
              cacheWrite: usage.cache_creation_input_tokens || 0,
            }
            : null,
          tools: toolCalls.length > 0 ? toolCalls : null,
        });
      }
    }
  }
  return out;
}

/** 含引号/反斜杠/控制字符时不能直接对原文做预筛。 */
export function rawPrefilter(query) {
  if (/["\\\u0000-\u001f]/.test(query)) return null;
  return new RegExp(String(query).replace(/[.*+?^${}()|[\]\\]/g, "$&"), "i");
}

function textHasQuery(content, lowerQuery) {
  if (typeof content === "string") return content.toLowerCase().includes(lowerQuery);
  if (!Array.isArray(content)) return false;
  for (const c of content) {
    if (c && typeof c === "object" && c.type === "text" && typeof c.text === "string"
      && c.text.toLowerCase().includes(lowerQuery)) return true;
  }
  return false;
}

/** 会话文件里是否有用户提示或 Claude 文本命中查询。 */
export function textMatchesQuery(text, lowerQuery) {
  const lines = String(text).split("\n");
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (!msg || typeof msg !== "object") continue;
    if (msg.type === "user" && msg.message?.role === "user") {
      if (textHasQuery(msg.message.content, lowerQuery)) return true;
    } else if (msg.type === "assistant" && Array.isArray(msg.message?.content)) {
      if (textHasQuery(msg.message.content, lowerQuery)) return true;
    }
  }
  return false;
}

// ---- 聚合 ----------------------------------------------------------------

export function createAgg() {
  return {
    files: { read: 0, skipped: 0, errored: 0, total: 0 },
    sessions: [],
    totals: {
      sessions: 0,
      messages: 0,
      userMessages: 0,
      assistantMessages: 0,
      tools: 0,
      tokens: emptyTokens(),
      costs: zeroCosts(),
      firstMs: 0,
    },
    days: new Map(),
    dailyModels: new Map(),
    hours: new Array(24).fill(0),
    models: new Map(),
    sources: {
      "claude-code": emptySource(),
      "claude-desktop": emptySource(),
      cowork: emptySource(),
    },
    projects: new Map(),
    projectsBySource: { "claude-code": new Map(), "claude-desktop": new Map(), cowork: new Map() },
    dailyBySource: { "claude-code": new Map(), "claude-desktop": new Map(), cowork: new Map() },
    tools: new Map(),
    supp: {
      files: 0,
      messages: 0,
      tokens: 0,
      costs: zeroCosts(),
      firstDate: "",
      daily: new Map(),
      dailyModelTokens: new Map(),
      dailyModelCosts: new Map(),
      modelUsage: {},
      hours: new Array(24).fill(0),
    },
  };
}

function emptySource() {
  return {
    sessions: 0,
    messages: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cache: 0,
    tools: 0,
    costs: zeroCosts(),
  };
}

function topTools(map, limit) {
  return Object.entries(map || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function sourceOf(meta, whole) {
  if (meta.cowork) return "cowork";
  return /desktop/i.test(whole.entrypoint) ? "claude-desktop" : "claude-code";
}

/** 往聚合器里并入一个已解析的文件（mode=range 时只算范围内的数据）。 */
export function addParsed(agg, meta, parsed, opts) {
  const mode = opts.mode === "all" ? "all" : "range";
  const { whole, ranged, supp } = parsed;
  if (mode === "range" && (!ranged || !ranged.counted)) return;

  const src = sourceOf(meta, whole);
  const tokens = mode === "all" ? whole.tokens : ranged.tokens;
  const costs = mode === "all" ? whole.costs : ranged.costs;
  const messages = mode === "all" ? whole.users + whole.assistants : ranged.messages;
  const toolCalls = mode === "all" ? whole.tools : ranged.toolCalls;
  const startMs = mode === "all" ? whole.firstMs : ranged.startMs;
  const endMs = mode === "all" ? whole.lastMs : ranged.endMs;
  const modelsUsed = mode === "all" ? whole.modelTokens : ranged.modelUsage;

  agg.files.read += 1;

  // 总量
  agg.totals.sessions += 1;
  agg.totals.messages += messages;
  agg.totals.userMessages += mode === "all" ? whole.users : ranged.userMessages;
  agg.totals.assistantMessages += mode === "all" ? whole.assistants : ranged.assistantMessages;
  agg.totals.tools += toolCalls;
  addTokens(agg.totals.tokens, tokens);
  agg.totals.costs = addCosts(agg.totals.costs, costs);
  if (startMs && (!agg.totals.firstMs || startMs < agg.totals.firstMs)) agg.totals.firstMs = startMs;

  // 来源
  const sourceRow = agg.sources[src] ?? (agg.sources[src] = emptySource());
  sourceRow.sessions += 1;
  sourceRow.messages += messages;
  sourceRow.tokens += tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  sourceRow.input += tokens.input;
  sourceRow.output += tokens.output;
  sourceRow.cache += tokens.cacheRead + tokens.cacheWrite;
  sourceRow.tools += toolCalls;
  sourceRow.costs = addCosts(sourceRow.costs, costs);

  // 天 / 小时 / 模型（范围口径只有本地日；全部口径走 supp）
  if (mode === "range") {
    for (const [day, d] of Object.entries(ranged.daily)) {
      const row = agg.days.get(day) ?? { messages: 0, sessions: 0, tools: 0 };
      row.messages += d.messages;
      row.tools += d.tools;
      agg.days.set(day, row);
    }
    if (startMs) {
      const day = localDateKey(startMs);
      const row = agg.days.get(day) ?? { messages: 0, sessions: 0, tools: 0 };
      row.sessions += 1;
      agg.days.set(day, row);
    }
    for (const [hour, count] of Object.entries(ranged.hours)) {
      const idx = Number(hour);
      if (Number.isInteger(idx) && idx >= 0 && idx < 24) agg.hours[idx] += count;
    }
    for (const [rawModel, usage] of Object.entries(ranged.modelUsage)) {
      const key = statsModelKey(rawModel);
      const row = agg.models.get(key) ?? newModelRow(key);
      row.input += usage.input;
      row.output += usage.output;
      row.cacheRead += usage.cacheRead;
      row.cacheWrite += usage.cacheWrite;
      row.tokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      row.costs = addCosts(row.costs, usage.costs);
      agg.models.set(key, row);
    }
    for (const [day, byModel] of Object.entries(ranged.dailyModelTokens)) {
      const dayRow = agg.dailyModels.get(day) ?? { tokens: {}, costs: {} };
      for (const [rawModel, n] of Object.entries(byModel)) {
        const key = statsModelKey(rawModel);
        dayRow.tokens[key] = (dayRow.tokens[key] || 0) + n;
      }
      for (const [rawModel, c] of Object.entries(ranged.dailyModelCosts[day] ?? {})) {
        const key = statsModelKey(rawModel);
        dayRow.costs[key] = dayRow.costs[key] ? addCosts(dayRow.costs[key], c) : { ...c };
      }
      agg.dailyModels.set(day, dayRow);
    }
    // 每个来源的逐日 token（桌面版 Token 图）
    const srcDaily = agg.dailyBySource[src] ?? (agg.dailyBySource[src] = new Map());
    for (const [day, byModel] of Object.entries(ranged.dailyModelTokens)) {
      for (const n of Object.values(byModel)) {
        srcDaily.set(day, (srcDaily.get(day) || 0) + n);
      }
    }
    for (const [name, count] of Object.entries(ranged.toolsUsed)) bump(agg.tools, name, count);
  }
  else if (supp && supp.counted) {
    agg.supp.files += 1;
    agg.supp.messages += supp.messages;
    agg.supp.tokens += supp.tokens;
    agg.supp.costs = addCosts(agg.supp.costs, supp.costs);
    if (!agg.supp.firstDate || supp.firstDate < agg.supp.firstDate) agg.supp.firstDate = supp.firstDate;
    for (const [date, d] of Object.entries(supp.daily)) {
      const row = agg.supp.daily.get(date) ?? { messages: 0, tools: 0, sessions: 0 };
      row.messages += d.messages;
      row.tools += d.tools;
      agg.supp.daily.set(date, row);
    }
    const firstDay = agg.supp.daily.get(supp.firstDate);
    if (firstDay) firstDay.sessions += 1;
    for (const [date, byModel] of Object.entries(supp.dailyModelTokens)) {
      const row = agg.supp.dailyModelTokens.get(date) ?? {};
      for (const [rawModel, n] of Object.entries(byModel)) {
        row[rawModel] = (row[rawModel] || 0) + n;
      }
      agg.supp.dailyModelTokens.set(date, row);
    }
    for (const [date, byModel] of Object.entries(supp.dailyModelCosts)) {
      const row = agg.supp.dailyModelCosts.get(date) ?? {};
      for (const [rawModel, c] of Object.entries(byModel)) {
        row[rawModel] = row[rawModel] ? addCosts(row[rawModel], c) : { ...c };
      }
      agg.supp.dailyModelCosts.set(date, row);
    }
    for (const [rawModel, usage] of Object.entries(supp.modelUsage)) {
      const mu = agg.supp.modelUsage[rawModel] ?? {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costs: zeroCosts(),
      };
      addTokens(mu, usage);
      mu.costs = addCosts(mu.costs, usage.costs);
      agg.supp.modelUsage[rawModel] = mu;
    }
    for (const [hour, count] of Object.entries(supp.hours)) {
      const idx = Number(hour);
      if (Number.isInteger(idx) && idx >= 0 && idx < 24) agg.supp.hours[idx] += count;
    }
    const srcDaily = agg.dailyBySource[src] ?? (agg.dailyBySource[src] = new Map());
    for (const [date, byModel] of Object.entries(supp.dailyModelTokens)) {
      for (const n of Object.values(byModel)) srcDaily.set(date, (srcDaily.get(date) || 0) + n);
    }
  }

  // 项目（全部口径也按整段会话归属；范围口径按范围内消息）
  const tokTotal = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const updateProject = (map) => {
    let project = map.get(meta.projectId);
    if (!project) {
      project = {
        id: meta.projectId,
        name: meta.projectName,
        path: meta.projectPath,
        sessions: 0,
        messages: 0,
        tokens: 0,
        input: 0,
        output: 0,
        cache: 0,
        costs: zeroCosts(),
        lastMs: 0,
        models: new Set(),
      };
      map.set(meta.projectId, project);
    }
    project.sessions += 1;
    project.messages += messages;
    project.tokens += tokTotal;
    project.input += tokens.input;
    project.output += tokens.output;
    project.cache += tokens.cacheRead + tokens.cacheWrite;
    project.costs = addCosts(project.costs, costs);
    if (endMs > project.lastMs) project.lastMs = endMs;
    for (const rawModel of Object.keys(modelsUsed)) project.models.add(modelDisplayName(rawModel));
  };
  updateProject(agg.projects);
  const bySource = agg.projectsBySource[src];
  if (bySource) updateProject(bySource);

  // 会话
  const families = [];
  for (const rawModel of Object.keys(modelsUsed)) {
    const name = modelDisplayName(rawModel);
    if (!families.includes(name)) families.push(name);
    if (families.length >= 4) break;
  }
  const toolCallsWhole = topTools(whole.toolsUsed, 8);
  const rangeOverlay = mode === "range"
    ? {
      tok: tokTotal,
      cache: tokens.cacheRead + tokens.cacheWrite,
      msgs: ranged.messages,
      tools: ranged.toolCalls,
      startMs: ranged.startMs,
      endMs: ranged.endMs,
      costs: ranged.costs,
      tt: topTools(ranged.toolsUsed, 8),
    }
    : null;
  const session = {
    id: meta.id,
    pid: meta.projectId,
    proj: meta.projectName,
    title: meta.title || whole.customTitle || whole.slug || "",
    src,
    sub: meta.isSub === true,
    ts: startMs || meta.mtimeMs || 0,
    dur: Math.max(0, (endMs || 0) - (startMs || 0)),
    msgs: messages,
    users: mode === "all" ? whole.users : ranged.userMessages,
    assistants: mode === "all" ? whole.assistants : ranged.assistantMessages,
    tools: toolCalls,
    tok: tokTotal,
    cache: tokens.cacheRead + tokens.cacheWrite,
    costs: { ...costs },
    models: families,
    branch: whole.gitBranch,
    comp: whole.compactions + whole.microcompactions,
    ctoks: whole.tokensSaved,
    tt: toolCallsWhole,
    range: rangeOverlay,
  };
  agg.sessions.push(session);
}

function newModelRow(key) {
  return {
    id: key,
    label: modelLabel(key),
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tokens: 0,
    costs: zeroCosts(),
    matched: !!getModelPricing(key),
  };
}

// ---- 仪表盘汇总（范围 / 全部） -------------------------------------------

function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function modelsFromMap(map) {
  return [...map.values()]
    .sort((a, b) => b.tokens - a.tokens)
    .map((m) => ({
      id: m.id,
      label: m.label,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheWrite: m.cacheWrite,
      tokens: m.tokens,
      costs: { api: round4(m.costs.api), conservative: round4(m.costs.conservative), subscription: round4(m.costs.subscription) },
      matched: m.matched === true,
    }));
}

function familiesFromModels(models) {
  const map = new Map();
  for (const m of models) {
    const name = modelDisplayName(m.id);
    const row = map.get(name) ?? {
      name,
      tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      costs: zeroCosts(),
    };
    row.tokens += m.tokens;
    row.input += m.input;
    row.output += m.output;
    row.cacheRead += m.cacheRead;
    row.cacheWrite += m.cacheWrite;
    row.costs = addCosts(row.costs, m.costs);
    map.set(name, row);
  }
  return [...map.values()]
    .sort((a, b) => b.tokens - a.tokens)
    .map((r) => ({ ...r, costs: { api: round4(r.costs.api), conservative: round4(r.costs.conservative), subscription: round4(r.costs.subscription) } }));
}

/** 月度支出：从最早有数据的月份到当前月；>31 天的数据断档标记为不完整。 */
export function monthlyRows(points, now) {
  const byMonth = new Map();
  const dates = [];
  for (const p of points) {
    if (!(p.tokens > 0)) continue;
    dates.push(p.date);
    const month = p.date.slice(0, 7);
    const row = byMonth.get(month) ?? zeroCosts();
    byMonth.set(month, addCosts(row, p.costs));
  }
  if (byMonth.size === 0) return [];
  dates.sort();
  const gaps = [];
  for (let i = 1; i < dates.length; i++) {
    const a = new Date(`${dates[i - 1]}T00:00:00`).getTime();
    const b = new Date(`${dates[i]}T00:00:00`).getTime();
    if (Math.round((b - a) / 86400000) > 31) gaps.push({ from: dates[i - 1], to: dates[i] });
  }
  const months = [...byMonth.keys()].sort();
  const current = localDateKey(now == null ? Date.now() : now).slice(0, 7);
  const [fy, fm] = months[0].split("-").map(Number);
  const rows = [];
  let cursor = new Date(fy, fm - 1, 1);
  for (let guard = 0; guard < 600; guard++) {
    const key = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}`;
    if (key > current) break;
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
    const startKey = `${key}-01`;
    const endKey = `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-01`;
    const costs = byMonth.get(key) ?? zeroCosts();
    rows.push({
      m: key,
      label: key.replace("-", "/"),
      costs: { api: round4(costs.api), conservative: round4(costs.conservative), subscription: round4(costs.subscription) },
      incomplete: gaps.some((g) => g.from < endKey && g.to > startKey),
      current: key === current,
    });
    cursor = next;
  }
  return rows;
}

function costsAndTokensPerDay(dayMap) {
  const dates = [...dayMap.keys()].sort();
  const costDaily = { api: [], conservative: [], subscription: [] };
  const dayTokens = [];
  for (const date of dates) {
    const row = dayMap.get(date) ?? { tokens: {}, costs: {} };
    let tokens = 0;
    const costs = zeroCosts();
    for (const n of Object.values(row.tokens)) tokens += n;
    for (const c of Object.values(row.costs)) {
      costs.api += c.api;
      costs.conservative += c.conservative;
      costs.subscription += c.subscription;
    }
    dayTokens.push(tokens);
    costDaily.api.push(round4(costs.api));
    costDaily.conservative.push(round4(costs.conservative));
    costDaily.subscription.push(round4(costs.subscription));
  }
  return { dates, costDaily, dayTokens };
}

function dashFromRange(agg) {
  const days = [...agg.days.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([d, row]) => ({ d, m: row.messages, s: row.sessions, t: row.tools }));
  const dayModelMap = new Map();
  for (const [d, row] of agg.dailyModels) dayModelMap.set(d, row);
  const series = costsAndTokensPerDay(dayModelMap);
  const models = modelsFromMap(agg.models);
  const totals = {
    sessions: agg.totals.sessions,
    messages: agg.totals.messages,
    userMessages: agg.totals.userMessages,
    assistantMessages: agg.totals.assistantMessages,
    tools: agg.totals.tools,
    tokens: { ...agg.totals.tokens, total: agg.totals.tokens.input + agg.totals.tokens.output + agg.totals.tokens.cacheRead + agg.totals.tokens.cacheWrite },
    costs: { api: round4(agg.totals.costs.api), conservative: round4(agg.totals.costs.conservative), subscription: round4(agg.totals.costs.subscription) },
    firstSessionDate: agg.totals.firstMs ? localDateKey(agg.totals.firstMs) : "",
  };
  const monthly = monthlyRows(series.dates.map((date, i) => ({
    date,
    tokens: series.dayTokens[i],
    costs: { api: series.costDaily.api[i], conservative: series.costDaily.conservative[i], subscription: series.costDaily.subscription[i] },
  })));
  const aligned = { api: [], conservative: [], subscription: [] };
  const alignedTokens = [];
  for (const day of days) {
    const row = agg.dailyModels.get(day.d) || { tokens: {}, costs: {} };
    let tokens = 0;
    const costs = zeroCosts();
    for (const n of Object.values(row.tokens)) tokens += n;
    for (const c of Object.values(row.costs)) {
      costs.api += c.api;
      costs.conservative += c.conservative;
      costs.subscription += c.subscription;
    }
    alignedTokens.push(tokens);
    aligned.api.push(round4(costs.api));
    aligned.conservative.push(round4(costs.conservative));
    aligned.subscription.push(round4(costs.subscription));
  }
  return {
    merged: false,
    history: null,
    totals,
    days,
    hours: [...agg.hours],
    models,
    families: familiesFromModels(models),
    costDaily: aligned,
    dayTokens: alignedTokens,
    monthly,
  };
}

/** 全部口径：stats-cache.json（历史）+ 转录补充统计（cache 日期之后）。 */
function dashFromAll(supp, cache) {
  const dayMap = new Map();
  const ensureDay = (date) => {
    let row = dayMap.get(date);
    if (!row) {
      row = { m: 0, s: 0, t: 0, tokens: {}, costs: {} };
      dayMap.set(date, row);
    }
    return row;
  };
  const modelMap = new Map();
  const addModel = (rawModel, usage) => {
    const key = statsModelKey(rawModel);
    const row = modelMap.get(key) ?? newModelRow(key);
    row.input += usage.input || 0;
    row.output += usage.output || 0;
    row.cacheRead += usage.cacheRead || 0;
    row.cacheWrite += usage.cacheWrite || 0;
    row.tokens += (usage.input || 0) + (usage.output || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
    row.costs = addCosts(row.costs, usage.costs || zeroCosts());
    modelMap.set(key, row);
  };

  let baseTokens = 0;
  let baseCosts = zeroCosts();
  let baseSessions = 0;
  let baseMessages = 0;
  const hours = new Array(24).fill(0);

  if (cache) {
    baseSessions = Number(cache.totalSessions) || 0;
    baseMessages = Number(cache.totalMessages) || 0;
    const ratios = {};
    for (const [rawModel, usage] of Object.entries(cache.modelUsage || {})) {
      const input = usage.inputTokens || 0;
      const output = usage.outputTokens || 0;
      const cacheRead = usage.cacheReadInputTokens || 0;
      const cacheWrite = usage.cacheCreationInputTokens || 0;
      const costs = calculateCostAllModes(rawModel, { input, output, cacheRead, cacheWrite });
      baseTokens += input + output + cacheRead + cacheWrite;
      baseCosts = addCosts(baseCosts, costs);
      addModel(rawModel, { input, output, cacheRead, cacheWrite, costs });
      const io = input + output;
      if (io > 0) {
        ratios[rawModel] = {
          api: costs.api / io,
          conservative: costs.conservative / io,
          subscription: costs.subscription / io,
        };
      }
    }
    for (const d of cache.dailyActivity || []) {
      if (!d || typeof d.date !== "string") continue;
      const row = ensureDay(d.date);
      row.m += Number(d.messageCount) || 0;
      row.s += Number(d.sessionCount) || 0;
      row.t += Number(d.toolCallCount) || 0;
    }
    for (const d of cache.dailyModelTokens || []) {
      if (!d || typeof d.date !== "string") continue;
      const row = ensureDay(d.date);
      for (const [rawModel, n] of Object.entries(d.tokensByModel || {})) {
        row.tokens[rawModel] = (row.tokens[rawModel] || 0) + (Number(n) || 0);
        const ratio = ratios[rawModel];
        if (ratio) {
          const prev = row.costs[rawModel] ?? zeroCosts();
          row.costs[rawModel] = {
            api: prev.api + (Number(n) || 0) * ratio.api,
            conservative: prev.conservative + (Number(n) || 0) * ratio.conservative,
            subscription: prev.subscription + (Number(n) || 0) * ratio.subscription,
          };
        }
      }
    }
    for (const [hour, count] of Object.entries(cache.hourCounts || {})) {
      const idx = Number(hour);
      if (Number.isInteger(idx) && idx >= 0 && idx < 24) hours[idx] += Number(count) || 0;
    }
  }

  for (const [date, row] of supp.daily) {
    const day = ensureDay(date);
    day.m += row.messages;
    day.s += row.sessions;
    day.t += row.tools;
  }
  for (const [date, byModel] of supp.dailyModelTokens) {
    const day = ensureDay(date);
    for (const [rawModel, n] of Object.entries(byModel)) {
      day.tokens[rawModel] = (day.tokens[rawModel] || 0) + n;
    }
  }
  for (const [date, byModel] of supp.dailyModelCosts) {
    const day = ensureDay(date);
    for (const [rawModel, c] of Object.entries(byModel)) {
      day.costs[rawModel] = day.costs[rawModel] ? addCosts(day.costs[rawModel], c) : { ...c };
    }
  }
  for (const [rawModel, usage] of Object.entries(supp.modelUsage)) addModel(rawModel, usage);
  for (let i = 0; i < 24; i++) hours[i] += supp.hours[i] || 0;

  const totals = {
    sessions: baseSessions + supp.files,
    messages: baseMessages + supp.messages,
    userMessages: 0,
    assistantMessages: 0,
    tools: 0,
    tokens: { ...emptyTokens(), total: baseTokens + supp.tokens },
    costs: {
      api: round4(baseCosts.api + supp.costs.api),
      conservative: round4(baseCosts.conservative + supp.costs.conservative),
      subscription: round4(baseCosts.subscription + supp.costs.subscription),
    },
    firstSessionDate: cache?.firstSessionDate || supp.firstDate || "",
  };
  const days = [...dayMap.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([d, row]) => ({ d, m: row.m, s: row.s, t: row.t }));
  const series = costsAndTokensPerDay(dayMap);
  const models = modelsFromMap(modelMap);
  const monthly = monthlyRows(series.dates.map((date, i) => ({
    date,
    tokens: series.dayTokens[i],
    costs: { api: series.costDaily.api[i], conservative: series.costDaily.conservative[i], subscription: series.costDaily.subscription[i] },
  })));
  return {
    merged: !!cache,
    history: cache ? {
      through: cache.lastComputedDate || "",
      tokens: baseTokens,
      costs: {
        api: round4(baseCosts.api),
        conservative: round4(baseCosts.conservative),
        subscription: round4(baseCosts.subscription),
      },
    } : null,
    totals,
    days,
    hours,
    models,
    families: familiesFromModels(models),
    costDaily: series.costDaily,
    dayTokens: series.dayTokens,
    monthly,
  };
}

// ---- 最终化 --------------------------------------------------------------

function roundCosts(c) {
  return { api: round4(c.api), conservative: round4(c.conservative), subscription: round4(c.subscription) };
}

function buildPricing(dash) {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cacheSavings = 0;
  const modelList = [];
  for (const m of dash.models) {
    usage.input += m.input;
    usage.output += m.output;
    usage.cacheRead += m.cacheRead;
    usage.cacheWrite += m.cacheWrite;
    cacheSavings += cacheSavingsFor(m.id, m.cacheRead);
    modelList.push({ id: m.id, label: m.label, matched: m.matched });
  }
  const catalog = providerCatalog();
  const byModelId = new Map();
  for (const provider of catalog) {
    for (const model of provider.models) byModelId.set(model.id, { model, provider });
  }
  const current = dash.totals.costs.api;
  const compare = COMPARE_IDS.map((id) => {
    const found = byModelId.get(id);
    const estimate = estimateWithModel(id, usage);
    return {
      id,
      name: found?.model?.name || id,
      provider: found?.provider?.name || "",
      estimate: round4(estimate),
      usd: round4(estimate / USD_CNY),
      ratio: current > 0 ? Math.round((estimate / current) * 100) / 100 : 0,
    };
  });
  return {
    usage,
    current: round4(current),
    cacheSavings: round4(cacheSavings),
    compare,
    catalog,
    claudePricing: claudePricingRows(),
    models: modelList,
  };
}

/** 把聚合器整理成给页面用的完整 JSON（v2）。 */
export function finalizeStats(agg, opts = {}) {
  const mode = opts.mode === "all" ? "all" : "range";
  const cache = opts.cache || null;
  const dash = mode === "all" ? dashFromAll(agg.supp, cache) : dashFromRange(agg);

  const sessions = [...agg.sessions]
    .sort((a, b) => b.ts - a.ts)
    .map((s) => ({
      ...s,
      costs: roundCosts(s.costs),
      range: s.range ? { ...s.range, costs: roundCosts(s.range.costs) } : null,
    }));

  const projectList = (map) => [...map.values()]
    .sort((a, b) => b.lastMs - a.lastMs)
    .map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path,
      sessions: p.sessions,
      messages: p.messages,
      tokens: p.tokens,
      input: p.input,
      output: p.output,
      cache: p.cache,
      costs: roundCosts(p.costs),
      lastMs: p.lastMs,
      models: [...p.models],
    }));

  const sources = {};
  for (const [key, row] of Object.entries(agg.sources)) {
    sources[key] = {
      sessions: row.sessions,
      messages: row.messages,
      tokens: row.tokens,
      input: row.input,
      output: row.output,
      cache: row.cache,
      tools: row.tools,
      costs: roundCosts(row.costs),
    };
  }

  const desktopDates = new Set([
    ...agg.dailyBySource.cowork.keys(),
    ...agg.dailyBySource["claude-desktop"].keys(),
  ]);
  const desktopDaily = [...desktopDates].sort().map((d) => ({
    d,
    cw: agg.dailyBySource.cowork.get(d) || 0,
    dc: agg.dailyBySource["claude-desktop"].get(d) || 0,
  }));

  return {
    v: SNAPSHOT_VERSION,
    generatedAt: opts.generatedAt ?? Date.now(),
    mode,
    range: opts.range
      ? { label: opts.range.label, isFiltered: opts.range.isFiltered === true, fromMs: opts.range.fromMs, toMs: opts.range.toMs }
      : null,
    fx: USD_CNY,
    files: { ...agg.files, total: opts.totalFiles ?? agg.files.total },
    dataSource: opts.dataSource || { active: "live", hasImported: false, importMeta: null },
    desktop: opts.desktop || { available: false, dataDir: "", mcpServers: [], extensions: [] },
    totals: {
      sessions: agg.totals.sessions,
      messages: agg.totals.messages,
      userMessages: agg.totals.userMessages,
      assistantMessages: agg.totals.assistantMessages,
      tools: agg.totals.tools,
      tokens: {
        ...agg.totals.tokens,
        total: agg.totals.tokens.input + agg.totals.tokens.output + agg.totals.tokens.cacheRead + agg.totals.tokens.cacheWrite,
      },
      costs: roundCosts(agg.totals.costs),
      firstSessionDate: agg.totals.firstMs ? localDateKey(agg.totals.firstMs) : "",
    },
    sources,
    projects: projectList(agg.projects),
    projectsBySource: {
      "claude-code": projectList(agg.projectsBySource["claude-code"]),
      "claude-desktop": projectList(agg.projectsBySource["claude-desktop"]),
      cowork: projectList(agg.projectsBySource.cowork),
    },
    desktopDaily,
    tools: [...agg.tools.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([name, count]) => ({ name, count })),
    sessions,
    dashboard: dash,
    pricing: buildPricing(dash),
  };
}
