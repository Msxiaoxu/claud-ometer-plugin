// Claud-ometer 面板页面（surface module）——完整移植 Claud-ometer-cn 的功能。
// 由 hooks 模块用 Client({ module: "./page.mjs" }) 挂载，在 Claude Code 的
// Pane 里本地运行：自己画界面、自己处理按钮，不用每次交互都过一遍 hook。
//
// 页面覆盖：总览 / 项目 / 会话 / 桌面版 / 费用 / 价格 / 数据 七个页面，
// 以及项目详情与会话详情、搜索、分页、时间筛选（按日 / 按小时 / 全部 + 快捷范围）、
// 三种计费口径、人民币 / 美元切换、定价来源选择、价格显示开关（整体 / 分段 / 单项）、
// Cowork 与连接器概览、ZIP 导出与导入。
//
// 宿主约定：导出（唯一的大写导出）即组件，签名 (props, surface)。
// 绘制用 surface.elements 的 Box / Text / Button / Input / Select（Ink 风格）；
// surface.state / setState 保存输入框与图表指标等界面本地状态；
// surface.onKey 只注册一次；surface.post(...) 把动作交给 hooks 模块处理并回推 props。

const FX = 7.2;
const SPARK = "▁▂▃▄▅▆▇█";
const LEVELS = " ░▒▓█";

const TABS = [
  { id: "overview", n: "1", label: "总览" },
  { id: "projects", n: "2", label: "项目" },
  { id: "sessions", n: "3", label: "会话" },
  { id: "desktop", n: "4", label: "桌面版" },
  { id: "costs", n: "5", label: "费用" },
  { id: "pricing", n: "6", label: "价格" },
  { id: "data", n: "7", label: "数据" },
];

const COST_MODES = ["api", "conservative", "subscription"];
const COST_MODE_LABELS = { api: "API 等效", conservative: "保守估算", subscription: "订阅套餐" };
const COST_MODE_SHORT = { api: "API", conservative: "保守", subscription: "订阅" };

const PRICING_SOURCES = [
  { value: "auto", label: "自动（官方价）" },
  { value: "qwen", label: "阿里云百炼" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "zhipu", label: "智谱 GLM" },
  { value: "moonshot", label: "月之暗面 Kimi" },
  { value: "doubao", label: "豆包" },
];

const SOURCE_NAMES = {
  "claude-code": "Claude Code（CLI）",
  "claude-desktop": "Claude Desktop · Code",
  cowork: "Cowork 本地会话",
};

const SECTIONS = [
  { id: "overview", label: "总览" },
  { id: "projects", label: "项目" },
  { id: "sessions", label: "会话" },
  { id: "desktop", label: "桌面版" },
  { id: "costs", label: "费用" },
  { id: "pricing", label: "价格表" },
];

const wired = new WeakSet();
const latestProps = new WeakMap();

export function Board(props, surface) {
  latestProps.set(surface, props);

  if (!wired.has(surface)) {
    wired.add(surface);
    surface.onKey((event) => {
      const key = String(event?.key ?? event?.name ?? "").toLowerCase();
      if (!key) return;
      const p = latestProps.get(surface) || {};
      const tab = TABS.find((t) => t.n === key);
      if (tab) {
        surface.post({ op: "view", view: tab.id });
        return;
      }
      if (key === "r") surface.post({ op: "refresh" });
      else if (key === "c") {
        surface.post({ op: "currency", currency: p.settings?.currency === "USD" ? "CNY" : "USD" });
      } else if (key === "m") {
        const idx = COST_MODES.indexOf(p.settings?.costMode);
        surface.post({ op: "costMode", mode: COST_MODES[(idx + 1) % COST_MODES.length] });
      } else if (key === "p") {
        surface.post({ op: "pricing", enabled: p.price?.enabled === false });
      }
    });
  }

  const el = surface.elements;
  const { Box, Text } = el;
  const columns = surface.columns > 0 ? surface.columns : 100;

  if (!props) {
    return Box({
      key: "boot",
      flexDirection: "column",
      children: [
        Text({ key: "t", bold: true, color: "cyan", children: "Claud-ometer" }),
        Text({ key: "m", dimColor: true, children: "正在读取本机 Claude Code 数据…" }),
      ],
    });
  }

  if (props.error) {
    return Box({
      key: "page",
      flexDirection: "column",
      paddingX: 1,
      children: [
        Text({ key: "t", bold: true, color: "red", children: "Claud-ometer 读取失败" }),
        Text({ key: "e", dimColor: true, children: String(props.error) }),
        Text({ key: "h", dimColor: true, children: "按 r 重试；如果 node 不可用，会退回内置只读扫描（不含 Cowork / 导入导出）。" }),
      ],
    });
  }

  const settings = props.settings || {};
  const view = String(props.view || props.kind || "overview");
  const ui = uiState(surface.state || {}, settings);
  const currency = settings.currency === "USD" ? "USD" : "CNY";
  const costMode = COST_MODES.includes(settings.costMode) ? settings.costMode : "api";
  const ctx = {
    el, Box, Text, surface, props, settings, ui, columns, view, currency, costMode,
    money: (cny) => formatCost(cny, currency),
    modeCost: (costs) => (costs && Number(costs[costMode])) || 0,
    priceOn: (section, item) => priceVisible(props, section, item),
    setUi: (patch) => surface.setState({ ...ui, ...patch }),
    post: (data) => surface.post(data),
  };

  const rootView = view === "project" ? "projects" : view === "session" ? "sessions" : view;

  const header = Box({
    key: "header",
    flexDirection: "row",
    children: [
      Text({ key: "title", bold: true, color: "cyan", children: "Claud-ometer" }),
      Text({ key: "range", dimColor: true, children: `  ${settings.rangeLabel || ""}` }),
      Text({ key: "src", dimColor: true, children: ` · ${dataSourceLabel(props.dataSource)}` }),
      Text({ key: "gap1", children: "   " }),
      button(el, "currency", currency === "CNY" ? "¥ 人民币" : "$ 美元", () =>
        surface.post({ op: "currency", currency: currency === "CNY" ? "USD" : "CNY" })),
      Text({ key: "gap2", children: " " }),
      ...COST_MODES.map((mode) => button(
        el,
        "cost-" + mode,
        (mode === costMode ? "● " : "") + COST_MODE_SHORT[mode],
        () => surface.post({ op: "costMode", mode })
      )),
      Text({ key: "gap3", children: " " }),
      button(el, "refresh", "⟳ 刷新", () => surface.post({ op: "refresh" })),
      Text({ key: "gap4", children: " " }),
      button(el, "open-web", "网页版", () => surface.post({ op: "openWeb" })),
    ],
  });

  const sep = Text({
    key: "sep",
    dimColor: true,
    children: "─".repeat(Math.max(20, Math.min(columns - 4, 140))),
  });

  const tabRow = Box({
    key: "tabs",
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: TABS.map((tab) => button(
      el,
      "tab-" + tab.id,
      (rootView === tab.id ? "▸ " : "") + tab.n + " " + tab.label,
      () => surface.post({ op: "view", view: tab.id })
    )),
  });

  const children = [header, sep, tabRow];
  const sub = subHeader(ctx);
  if (sub) children.push(sub);
  const filter = filterBar(ctx);
  if (filter) children.push(filter);
  const price = priceControls(ctx);
  if (price) children.push(price);
  children.push(renderView(ctx, view));
  children.push(footerLine(ctx));

  return Box({ key: "page", flexDirection: "column", paddingX: 1, children });
}

// ---- 顶部：子页导航 / 时间筛选 / 价格开关 ---------------------------------

function subHeader(ctx) {
  const { el, Box, Text, surface, view, props } = ctx;
  if (view !== "project" && view !== "session") return null;
  const crumb = view === "project"
    ? `项目 · ${props.project?.name || "未找到"}`
    : `会话 · ${props.detail?.info?.title || props.detail?.info?.id?.slice(0, 8) || ""}`;
  return Box({
    key: "sub",
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      button(el, "back", "‹ 返回", () => surface.post({ op: "back" })),
      Text({ key: "crumb", dimColor: true, children: crumb }),
    ],
  });
}

function filterBar(ctx) {
  const { el, Box, Text, surface, settings, ui, view, setUi } = ctx;
  if (view === "data") return null;
  const mode = settings.mode || "day";
  const preset = (name, label) => button(el, "preset-" + name, label, () =>
    surface.post({ op: "preset", name }));
  const modeBtn = (id, label) => button(el, "rmode-" + id, (mode === id ? "● " : "") + label, () =>
    surface.post({ op: "range", patch: { mode: id } }));
  const applyDay = (patchUi) => {
    const m = { ...ui, ...patchUi };
    surface.post({
      op: "range",
      patch: {
        mode: "day",
        day: {
          dayFrom: m.dayFrom,
          dayTo: m.dayTo,
          ...parseHms(m.startTime, "start"),
          ...parseHms(m.endTime, "end"),
        },
      },
    });
  };
  const applyHour = (patchUi) => {
    const m = { ...ui, ...patchUi };
    surface.post({
      op: "range",
      patch: {
        mode: "hour",
        hour: { date: m.hourDate, startHour: Number(m.hourFrom), endHour: Number(m.hourTo) },
      },
    });
  };

  const rows = [
    Box({
      key: "f1",
      flexDirection: "row",
      marginTop: 1,
      gap: 1,
      children: [
        Text({ key: "l", dimColor: true, children: "范围" }),
        preset("7d", "近 7 天"),
        preset("30d", "近 30 天"),
        preset("60d", "近 60 天"),
        preset("month", "本月"),
        preset("all", "全部"),
        Text({ key: "l2", dimColor: true, children: "  方式" }),
        modeBtn("day", "按日"),
        modeBtn("hour", "按小时"),
        modeBtn("all", "全部时间"),
      ],
    }),
  ];

  if (mode === "day") {
    rows.push(Box({
      key: "f2",
      flexDirection: "row",
      gap: 1,
      children: [
        input(el, "dayFrom", "开始", "YYYY-MM-DD", ui.dayFrom,
          (v) => setUi({ dayFrom: v }), (v) => applyDay({ dayFrom: v })),
        input(el, "dayTo", "结束", "YYYY-MM-DD", ui.dayTo,
          (v) => setUi({ dayTo: v }), (v) => applyDay({ dayTo: v })),
        input(el, "startTime", "起", "HH:MM:SS", ui.startTime,
          (v) => setUi({ startTime: v }), (v) => applyDay({ startTime: v })),
        input(el, "endTime", "止", "HH:MM:SS", ui.endTime,
          (v) => setUi({ endTime: v }), (v) => applyDay({ endTime: v })),
        button(el, "apply-day", "应用", () => applyDay({})),
      ],
    }));
  } else if (mode === "hour") {
    rows.push(Box({
      key: "f2",
      flexDirection: "row",
      gap: 1,
      children: [
        input(el, "hourDate", "日期", "YYYY-MM-DD", ui.hourDate,
          (v) => setUi({ hourDate: v }), (v) => applyHour({ hourDate: v })),
        input(el, "hourFrom", "起", "0-23", ui.hourFrom,
          (v) => setUi({ hourFrom: v }), (v) => applyHour({ hourFrom: v })),
        input(el, "hourTo", "止", "0-23", ui.hourTo,
          (v) => setUi({ hourTo: v }), (v) => applyHour({ hourTo: v })),
        button(el, "apply-hour", "应用", () => applyHour({})),
      ],
    }));
  }

  return Box({ key: "filter", flexDirection: "column", children: rows });
}

function priceControls(ctx) {
  const { el, Box, Text, surface, props } = ctx;
  if (ctx.view === "data") return null;
  const enabled = props.price?.enabled !== false;
  const sections = props.price?.sections || {};
  return Box({
    key: "pricebar",
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "价格显示" }),
      button(el, "price-master", enabled ? "整体 开" : "整体 关", () =>
        surface.post({ op: "pricing", enabled: !enabled })),
      ...SECTIONS.map((sec) => {
        const on = Object.prototype.hasOwnProperty.call(sections, sec.id)
          ? sections[sec.id] !== false
          : enabled;
        return button(el, "price-" + sec.id, sec.label + (on ? "✓" : "✗"), () =>
          surface.post({ op: "sectionPricing", section: sec.id, enabled: !on }));
      }),
    ],
  });
}

// ---- 总览 -----------------------------------------------------------------

function overviewView(ctx) {
  const { el, Box, Text, props, money, modeCost, priceOn, costMode, columns, ui, setUi } = ctx;
  const stats = props.stats || {};
  const totals = stats.totals || {};
  const tokens = totals.tokens || {};
  const costs = totals.costs || {};
  const days = decodeDays(stats.daysText);
  const dayTokens = Array.isArray(stats.dayTokens) ? stats.dayTokens : [];
  const daily = decodeCosts(stats.costText);
  const metric = ui.metric || "tokens";

  const metricValues = metric === "tokens"
    ? dayTokens
    : metric === "cost"
      ? daily[costMode]
      : metric === "messages"
        ? days.map((d) => d.m)
        : days.map((d) => d.t);
  const metricLabel = metric === "tokens" ? "Token" : metric === "cost" ? "成本" : metric === "messages" ? "消息" : "工具调用";
  const fmtMetric = (value) => {
    if (metric === "tokens") return formatTokens(value);
    if (metric === "cost") return money(value);
    return formatNumber(value);
  };

  const width = Math.max(20, Math.min(90, columns - 24));
  const spark = sparkline(metricValues, width);
  const peakValue = metricValues.reduce((m, v) => Math.max(m, v), 0);
  const peakIndex = metricValues.findIndex((v) => v === peakValue);
  const peakDay = peakIndex >= 0 ? days[peakIndex]?.d : "";
  const firstDay = days[0]?.d || "";
  const lastDay = days[days.length - 1]?.d || "";

  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "sessions", "会话", formatNumber(totals.sessions), `CLI ${formatNumber(props.sources?.["claude-code"]?.sessions || 0)} · 桌面 ${formatNumber(props.sources?.["claude-desktop"]?.sessions || 0)}`),
      statCard(el, "messages", "消息", formatNumber(totals.messages), `你 ${formatNumber(totals.userMessages)} · AI ${formatNumber(totals.assistantMessages)}`),
      statCard(el, "tokens", "Token", formatTokens(tokens.total || 0), `入 ${formatTokens(tokens.input)} · 出 ${formatTokens(tokens.output)}`),
      statCard(el, "cost", "成本 · " + COST_MODE_SHORT[costMode],
        priceOn("overview", "totalCost") ? money(modeCost(costs)) : "—",
        priceOn("overview", "totalCost") ? `缓存读 ${formatTokens(tokens.cacheRead || 0)}` : "价格已隐藏"),
      statCard(el, "tools", "工具调用", formatNumber(totals.tools), totals.firstSessionDate ? `始于 ${totals.firstSessionDate}` : ""),
    ],
  });

  const notes = [];
  if (stats.merged) {
    notes.push(`全部时间口径：已合并 stats-cache 历史${stats.history?.through ? `（截至 ${stats.history.through}）` : ""}，历史成本按模型 IO 比例分摊到天。`);
  }
  if (props.fallback) {
    notes.push(`node 不可用，已退回内置只读扫描（≤80 个文件、≤4MB/个，不含 Cowork）：${props.fallbackReason || "未知原因"}`);
  }

  const trend = Box({
    key: "trend",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Box({
        key: "trendTitle",
        flexDirection: "row",
        gap: 1,
        children: [
          Text({ key: "l", dimColor: true, children: `每日${metricLabel} · ${spark ? fmtDay(firstDay) + " → " + fmtDay(lastDay) : "暂无数据"}` }),
          button(el, "metric-tokens", (metric === "tokens" ? "● " : "") + "Token", () => setUi({ metric: "tokens" })),
          button(el, "metric-cost", (metric === "cost" ? "● " : "") + "成本", () => setUi({ metric: "cost" })),
          button(el, "metric-messages", (metric === "messages" ? "● " : "") + "消息", () => setUi({ metric: "messages" })),
          button(el, "metric-tools", (metric === "tools" ? "● " : "") + "工具", () => setUi({ metric: "tools" })),
        ],
      }),
      Text({ key: "spark", color: "cyan", children: spark || "（窗口内没有记录）" }),
      Text({ key: "peak", dimColor: true, children: peakValue > 0
        ? `峰值 ${fmtDay(peakDay)} · ${fmtMetric(peakValue)} · 窗口内 ${days.length} 天有记录`
        : "" }),
    ],
  });

  const monthly = stats.monthly || [];
  const monthlyBlockBox = Box({
    key: "monthly",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "月度支出 · " + COST_MODE_LABELS[costMode], "overview", "monthlyCost"),
      ...monthlyRowsBox(ctx, monthly, "overview", "monthlyCost"),
    ],
  });

  const families = (stats.families || []).slice(0, 6);
  const familyMax = families.reduce((m, f) => Math.max(m, f.tokens), 0);
  const familyBlock = Box({
    key: "families",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "模型用量 Top " + families.length, "overview", "modelCost"),
      ...(families.length === 0
        ? [Text({ key: "empty", dimColor: true, children: "窗口内没有模型用量" })]
        : families.map((f, i) => Box({
          key: "fam" + i,
          flexDirection: "row",
          children: [
            Text({ key: "n", children: padRight(truncate(f.name, 18), 18) }),
            Text({ key: "b", color: i === 0 ? "cyan" : "blue", children: bar(familyMax > 0 ? f.tokens / familyMax : 0, 18) }),
            Text({ key: "t", dimColor: true, children: padLeft(formatTokens(f.tokens), 9) }),
            Text({ key: "s", dimColor: true, children: padLeft(pct(f.tokens, tokens.total), 7) }),
            Text({ key: "c", color: "green", children: padLeft(priceOn("overview", "modelCost") ? money(modeCost(f.costs)) : "—", 10) }),
          ],
        }))),
    ],
  });

  const heat = calendarHeat(days, dayTokens);
  const heatBlock = heat
    ? Box({
      key: "heatmap",
      flexDirection: "column",
      marginTop: 1,
      children: [
        Text({ key: "l", dimColor: true, children: `活动热力图 · 每日 Token（每列一周，周一→周日 · ${fmtDay(firstDay) || "…"} → ${fmtDay(lastDay) || "…"}）` }),
        ...heat.map((row, i) => Text({ key: "h" + i, color: "cyan", children: row })),
        Text({ key: "legend", dimColor: true, children: "少 ░▒▓█ 多" }),
      ],
    })
    : null;

  const hours = Array.isArray(stats.hours) ? stats.hours : new Array(24).fill(0);
  const hourMax = hours.reduce((m, v) => Math.max(m, v), 0);
  const peakHour = hours.indexOf(hourMax);
  const hourBlock = Box({
    key: "hours",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "时段分布（本地时间 · 轮次）" }),
      Text({ key: "bars", color: "cyan", children: heatChars(hours) || "（暂无）" }),
      Text({ key: "axis", dimColor: true, children: "0    3    6    9    12   15   18   21  23" }),
      Text({ key: "peak", dimColor: true, children: hourMax > 0
        ? `峰值 ${pad2(peakHour)}:00–${pad2(peakHour)}:59 · ${formatNumber(hourMax)} 次轮次`
        : "" }),
    ],
  });

  const sourceBlock = Box({
    key: "sources",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "数据来源", "overview", "sourceCost"),
      ...["claude-code", "claude-desktop", "cowork"].map((key) => {
        const row = props.sources?.[key] || {};
        return Box({
          key: "src-" + key,
          flexDirection: "row",
          children: [
            Text({ key: "n", children: padRight(SOURCE_NAMES[key], 22) }),
            Text({ key: "s", dimColor: true, children: padLeft(formatNumber(row.sessions || 0) + " 会话", 9) }),
            Text({ key: "m", dimColor: true, children: padLeft(formatNumber(row.messages || 0) + " 条", 9) }),
            Text({ key: "t", color: "cyan", children: padLeft(formatTokens(row.tokens || 0), 9) }),
            Text({ key: "c", color: "green", children: padLeft(priceOn("overview", "sourceCost") ? money(modeCost(row.costs)) : "—", 10) }),
          ],
        });
      }),
    ],
  });

  const recent = (props.recent || []).map((s, i) => sessionRow(ctx, s, "ov" + i, "overview"));
  const recentBlock = Box({
    key: "recent",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "最近会话", "overview", "sessionCost"),
      ...(recent.length === 0 ? [Text({ key: "empty", dimColor: true, children: "窗口内没有会话" })] : recent),
    ],
  });

  return Box({
    key: "overview",
    flexDirection: "column",
    children: [
      cards,
      ...notes.map((note, i) => Text({ key: "note" + i, color: "yellow", children: note })),
      trend,
      monthlyBlockBox,
      familyBlock,
      heatBlock,
      hourBlock,
      sourceBlock,
      recentBlock,
    ],
  });
}

// ---- 项目 -----------------------------------------------------------------

function projectsView(ctx) {
  const { el, Box, Text, props } = ctx;
  const projects = props.projects || [];
  return Box({
    key: "projectsView",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, `共 ${props.count || projects.length} 个项目 · 按最近活跃排序`, "projects", "projectCost"),
      ...(projects.length === 0
        ? [Text({ key: "empty", dimColor: true, children: "窗口内没有项目记录" })]
        : projects.map((p, i) => projectRow(ctx, p, "pr" + i, "projects"))),
    ],
  });
}

function projectView(ctx) {
  const { el, Box, Text, props, money, modeCost, priceOn } = ctx;
  const project = props.project;
  if (!project) {
    return Box({
      key: "projectView",
      flexDirection: "column",
      marginTop: 1,
      children: [Text({ key: "empty", color: "red", children: "没有找到该项目（可能已不在当前时间范围内）" })],
    });
  }
  const sessions = props.sessions || [];
  const tools = props.tools || [];
  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "sessions", "会话", formatNumber(project.sessions), ""),
      statCard(el, "messages", "消息", formatNumber(project.messages), ""),
      statCard(el, "tokens", "Token", formatTokens(project.tokens), `缓存 ${formatTokens(project.cache)}`),
      statCard(el, "cost", "成本 · " + COST_MODE_SHORT[ctx.costMode],
        priceOn("projects", "projectCost") ? money(modeCost(project.costs)) : "—", ""),
      statCard(el, "last", "最近活跃", fmtDayTime(project.lastMs), fmtDay(project.lastMs) || ""),
    ],
  });
  const toolRows = tools.map((t, i) => Box({
    key: "pt" + i,
    flexDirection: "row",
    children: [
      Text({ key: "n", children: padRight(truncate(t.name, 20), 20) }),
      Text({ key: "b", color: "magenta", children: bar(tools[0]?.count > 0 ? t.count / tools[0].count : 0, 16) }),
      Text({ key: "c", dimColor: true, children: padLeft(formatNumber(t.count), 8) }),
    ],
  }));
  return Box({
    key: "projectView",
    flexDirection: "column",
    children: [
      cards,
      Text({ key: "path", dimColor: true, children: `路径 ${project.path || project.id}` }),
      Text({ key: "models", dimColor: true, children: `模型 ${(project.models || []).join("、") || "—"}` }),
      Box({
        key: "tools",
        flexDirection: "column",
        marginTop: 1,
        children: [
          Text({ key: "l", dimColor: true, children: "工具调用" }),
          ...(toolRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有工具调用记录" })] : toolRows),
        ],
      }),
      Box({
        key: "sessions",
        flexDirection: "column",
        marginTop: 1,
        children: [
          titledRow(ctx, `会话（${props.total} 个）`, "projects", "sessionCost"),
          ...sessions.map((s, i) => sessionRow(ctx, s, "pj" + i, "projects")),
          sessions.length === 0 ? Text({ key: "empty", dimColor: true, children: "窗口内没有会话" }) : null,
          pager(ctx, "projectPage", props.page, props.pageCount),
        ],
      }),
    ],
  });
}

// ---- 会话 -----------------------------------------------------------------

function sessionsView(ctx) {
  const { el, Box, Text, props, ui, surface, setUi } = ctx;
  const sessions = props.sessions || [];
  const searchBox = Box({
    key: "search",
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      input(el, "search", "搜索", "标题或消息内容", ui.searchText,
        (v) => setUi({ searchText: v }), (v) => surface.post({ op: "search", q: v })),
      button(el, "search-go", "搜索", () => surface.post({ op: "search", q: ui.searchText })),
      props.query
        ? button(el, "search-clear", "清除搜索", () => {
          setUi({ searchText: "" });
          surface.post({ op: "clearSearch" });
        })
        : null,
    ],
  });
  const hint = props.searchError
    ? `搜索失败：${props.searchError}`
    : props.searched
      ? `搜索「${props.query}」命中 ${props.total} 个会话`
      : `共 ${props.total} 个会话 · 按最近时间排序 · ⚑ 表示发生过上下文压缩`;
  return Box({
    key: "sessionsView",
    flexDirection: "column",
    children: [
      searchBox,
      Text({ key: "hint", dimColor: true, children: hint }),
      ...sessions.map((s, i) => sessionRow(ctx, s, "ss" + i, "sessions")),
      sessions.length === 0 ? Text({ key: "empty", dimColor: true, children: "没有匹配的会话" }) : null,
      pager(ctx, "page", props.page, props.pageCount),
    ],
  });
}

function sessionView(ctx) {
  const { el, Box, Text, props, money, modeCost, priceOn } = ctx;
  const det = props.detail;
  if (!det) {
    return Box({
      key: "sessionView",
      flexDirection: "column",
      marginTop: 1,
      children: [
        Text({ key: "err", color: "red", children: `读取会话失败：${props.detailError || "未知错误"}` }),
      ],
    });
  }
  const info = det.info || {};
  const io = info.io || {};
  const costs = info.costs || {};
  const tools = info.rt || info.tt || [];
  const messages = det.messages || [];
  const comp = info.compaction || {};
  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "msgs", "消息", formatNumber(info.msgs), `你 ${formatNumber(info.users)} · AI ${formatNumber(info.assistants)}`),
      statCard(el, "tokens", "Token", formatTokens(info.tok), `缓存 ${formatTokens(info.cache)}`),
      statCard(el, "cost", "成本 · " + COST_MODE_SHORT[ctx.costMode],
        priceOn("sessions", "detailCost") ? money(modeCost(costs)) : "—", ""),
      statCard(el, "tools", "工具调用", formatNumber(info.tools), ""),
      statCard(el, "dur", "时长", fmtDuration(info.dur), fmtDayTime(info.ts)),
    ],
  });
  const toolRows = tools.map((t, i) => Box({
    key: "st" + i,
    flexDirection: "row",
    children: [
      Text({ key: "n", children: padRight(truncate(t.name, 20), 20) }),
      Text({ key: "b", color: "magenta", children: bar(tools[0]?.count > 0 ? t.count / tools[0].count : 0, 16) }),
      Text({ key: "c", dimColor: true, children: padLeft(formatNumber(t.count), 8) }),
    ],
  }));
  const lastComp = comp.ts && comp.ts.length > 0 ? Date.parse(comp.ts[comp.ts.length - 1]) : NaN;
  const metaLines = [
    `项目 ${info.proj || ""}${info.branch ? " · 分支 " + info.branch : ""}${info.sub ? " · 子代理会话" : ""}`,
    `IO 入 ${formatTokens(io.input)} · 出 ${formatTokens(io.output)} · 缓存读 ${formatTokens(io.cacheRead)} · 缓存写 ${formatTokens(io.cacheWrite)}`,
    info.models && info.models.length ? `模型 ${info.models.join("、")}` : "",
    info.comp !== undefined ? `上下文压缩 ${info.comp} 次${info.ctoks ? ` · 节省 ${formatTokens(info.ctoks)} Token` : ""}${Number.isFinite(lastComp) ? ` · 最近 ${fmtDayTime(lastComp)}` : ""}` : "",
    info.cwd ? `目录 ${info.cwd}` : "",
    info.entrypoint ? `入口 ${info.entrypoint}${info.version ? " · v" + info.version : ""}` : "",
  ].filter(Boolean);

  const messageRows = messages.map((m, i) => {
    const isUser = m.role === "user";
    const label = isUser ? "你" : `AI${m.model ? " · " + shortModel(m.model) : ""}`;
    const usage = m.usage
      ? `  [入 ${formatTokens(m.usage.input)} · 出 ${formatTokens(m.usage.output)} · 缓读 ${formatTokens(m.usage.cacheRead)}]`
      : "";
    return Box({
      key: "msg" + i,
      flexDirection: "column",
      marginTop: 1,
      children: [
        Text({
          key: "body",
          color: isUser ? "cyan" : "blue",
          children: `${label}  ${fmtTime(m.ts)}  ${clipText(oneLine(m.content), 320)}`,
        }),
        usage ? Text({ key: "u", dimColor: true, children: usage }) : null,
      ],
    });
  });

  return Box({
    key: "sessionView",
    flexDirection: "column",
    children: [
      cards,
      ...metaLines.map((line, i) => Text({ key: "meta" + i, dimColor: true, children: line })),
      Box({
        key: "tools",
        flexDirection: "column",
        marginTop: 1,
        children: [
          Text({ key: "l", dimColor: true, children: "工具调用" }),
          ...(toolRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有工具调用记录" })] : toolRows),
        ],
      }),
      Box({
        key: "messages",
        flexDirection: "column",
        marginTop: 1,
        children: [
          Text({ key: "l", dimColor: true, children: `对话（第 ${det.page} / ${det.pageCount} 页 · 共 ${det.messageTotal} 条）` }),
          ...(messageRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "窗口内没有可显示的消息" })] : messageRows),
          pager(ctx, "sessionPage", det.page, det.pageCount),
        ],
      }),
    ],
  });
}

// ---- 桌面版 ---------------------------------------------------------------

function desktopView(ctx) {
  const { el, Box, Text, props, ui, setUi, money, modeCost, priceOn } = ctx;
  if (!props.available) {
    return Box({
      key: "desktopView",
      flexDirection: "column",
      marginTop: 1,
      children: [
        Text({ key: "t", bold: true, color: "yellow", children: "没有找到 Claude Desktop 数据" }),
        Text({ key: "d", dimColor: true, children: `数据目录：${props.dataDir || "（未检测到）"}` }),
        Text({ key: "h", dimColor: true, children: "桌面版页面需要本机安装 Claude Desktop 并有 Cowork / Code 会话记录。" }),
      ],
    });
  }
  const summary = props.summary || {};
  const costs = summary.costs || {};
  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "sessions", "会话", formatNumber(summary.sessions), `Cowork ${formatNumber(props.counts?.cowork || 0)} · Code ${formatNumber(props.counts?.code || 0)}`),
      statCard(el, "messages", "消息", formatNumber(summary.messages), ""),
      statCard(el, "tokens", "Token", formatTokens(summary.tokens), `入 ${formatTokens(summary.input)} · 出 ${formatTokens(summary.output)}`),
      statCard(el, "cost", "成本 · " + COST_MODE_SHORT[ctx.costMode],
        priceOn("desktop", "desktopCost") ? money(modeCost(costs)) : "—", ""),
      statCard(el, "tools", "工具调用", formatNumber(summary.tools), ""),
    ],
  });

  const daily = decodeDesktopDaily(props.dailyText);
  const windowKey = ui.desktopWindow || "30";
  const rows = windowKey === "all" ? daily : daily.slice(-Number(windowKey || 30));
  const width = Math.max(20, Math.min(80, ctx.columns - 24));
  const cw = rows.map((r) => r.cw);
  const dc = rows.map((r) => r.dc);
  const chart = Box({
    key: "chart",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Box({
        key: "title",
        flexDirection: "row",
        gap: 1,
        children: [
          Text({ key: "l", dimColor: true, children: `桌面版每日 Token · ${rows.length > 0 ? fmtDay(rows[0].d) + " → " + fmtDay(rows[rows.length - 1].d) : "暂无数据"}` }),
          button(el, "dw-30", (windowKey === "30" ? "● " : "") + "30 天", () => setUi({ desktopWindow: "30" })),
          button(el, "dw-90", (windowKey === "90" ? "● " : "") + "90 天", () => setUi({ desktopWindow: "90" })),
          button(el, "dw-all", (windowKey === "all" ? "● " : "") + "全部", () => setUi({ desktopWindow: "all" })),
        ],
      }),
      Text({ key: "cw", color: "cyan", children: `Cowork  ${sparkline(cw, width) || "（暂无）"}` }),
      Text({ key: "dc", color: "blue", children: `Code    ${sparkline(dc, width) || "（暂无）"}` }),
      Text({ key: "sum", dimColor: true, children: `窗口内 Cowork ${formatTokens(sum(cw))} · Code ${formatTokens(sum(dc))}` }),
    ],
  });

  const connectors = Box({
    key: "connectors",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "连接器（只读名称）" }),
      Text({ key: "mcp", dimColor: true, children: `MCP 服务器（${(props.mcpServers || []).length}）：${(props.mcpServers || []).join("、") || "无"}` }),
      Text({ key: "ext", dimColor: true, children: `扩展（${(props.extensions || []).length}）：${(props.extensions || []).join("、") || "无"}` }),
      Text({ key: "dir", dimColor: true, children: `数据目录：${props.dataDir}` }),
    ],
  });

  const projectRows = (props.projects || []).slice(0, 12).map((p, i) => projectRow(ctx, p, "dp" + i, "desktop"));
  const coworkRows = (props.cowork || []).map((s, i) => sessionRow(ctx, s, "cw" + i, "desktop"));
  const codeRows = (props.code || []).map((s, i) => sessionRow(ctx, s, "dc" + i, "desktop"));

  return Box({
    key: "desktopView",
    flexDirection: "column",
    children: [
      cards,
      chart,
      connectors,
      Box({
        key: "projects",
        flexDirection: "column",
        marginTop: 1,
        children: [
          titledRow(ctx, `桌面版项目（合并 Cowork / Code）`, "desktop", "projectCost"),
          ...(projectRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有项目记录" })] : projectRows),
        ],
      }),
      Box({
        key: "cowork",
        flexDirection: "column",
        marginTop: 1,
        children: [
          titledRow(ctx, `Cowork 会话（最近 ${Math.min(50, props.counts?.cowork || 0)} 个）`, "desktop", "sessionCost"),
          ...(coworkRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有 Cowork 会话" })] : coworkRows),
        ],
      }),
      Box({
        key: "code",
        flexDirection: "column",
        marginTop: 1,
        children: [
          titledRow(ctx, `桌面 Code 会话（最近 ${Math.min(20, props.counts?.code || 0)} 个）`, "desktop", "sessionCost"),
          ...(codeRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有桌面 Code 会话" })] : codeRows),
        ],
      }),
    ],
  });
}

// ---- 费用 -----------------------------------------------------------------

function costsView(ctx) {
  const { el, Box, Text, props, money, modeCost, priceOn, costMode, columns } = ctx;
  const totals = props.totals || {};
  const costs = totals.costs || {};
  const days = decodeDays(props.daysText);
  const daily = decodeCosts(props.costText);
  const active = daily[costMode];
  const width = Math.max(20, Math.min(80, columns - 24));
  const spark = sparkline(active, width);
  const totalActive = active.reduce((m, v) => m + v, 0);
  const families = props.families || [];
  const models = props.models || [];
  const projects = (props.projects || []).slice().sort((a, b) => modeCost(b.costs) - modeCost(a.costs));

  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "api", "API 等效", priceOn("costs", "totals") ? money(costs.api) : "—", costMode === "api" ? "当前口径" : ""),
      statCard(el, "con", "保守估算", priceOn("costs", "totals") ? money(costs.conservative) : "—", costMode === "conservative" ? "当前口径" : ""),
      statCard(el, "sub", "订阅套餐", priceOn("costs", "totals") ? money(costs.subscription) : "—", costMode === "subscription" ? "当前口径" : ""),
      statCard(el, "savings", "缓存节省", priceOn("costs", "totals") ? money(props.cacheSavings || 0) : "—", "缓存读按 0.1× 输入价"),
      statCard(el, "tokens", "Token", formatTokens(totals.tokens?.total || 0), `缓存读 ${formatTokens(totals.tokens?.cacheRead || 0)}`),
    ],
  });

  const trend = Box({
    key: "trend",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Box({
        key: "title",
        flexDirection: "row",
        gap: 1,
        children: [
          Text({ key: "l", dimColor: true, children: `每日成本 · ${COST_MODE_LABELS[costMode]}${spark ? " · " + fmtDay(days[0]?.d) + " → " + fmtDay(days[days.length - 1]?.d) : ""}` }),
          priceChip(ctx, "costs", "trendCost"),
        ],
      }),
      Text({ key: "spark", color: "cyan", children: spark || "（窗口内没有成本记录）" }),
      Text({ key: "sum", dimColor: true, children: totalActive > 0
        ? `窗口内合计 ${money(totalActive)} · 日均 ${money(totalActive / Math.max(1, active.length))}`
        : "" }),
    ],
  });

  const monthly = props.monthly || [];
  const monthlyBlockBox = Box({
    key: "monthly",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "月度支出 · " + COST_MODE_LABELS[costMode], "costs", "monthlyCost"),
      ...monthlyRowsBox(ctx, monthly, "costs", "monthlyCost"),
    ],
  });

  const familyMax = families.reduce((m, f) => Math.max(m, f.tokens), 0);
  const familyRows = families.map((f, i) => Box({
    key: "fam" + i,
    flexDirection: "row",
    children: [
      Text({ key: "n", children: padRight(truncate(f.name, 18), 18) }),
      Text({ key: "b", color: i === 0 ? "cyan" : "blue", children: bar(familyMax > 0 ? f.tokens / familyMax : 0, 18) }),
      Text({ key: "t", dimColor: true, children: padLeft(formatTokens(f.tokens), 9) }),
      Text({ key: "s", dimColor: true, children: padLeft(pct(f.tokens, totals.tokens?.total || 0), 7) }),
      Text({ key: "c", color: "green", children: padLeft(priceOn("costs", "modelCost") ? money(modeCost(f.costs)) : "—", 10) }),
    ],
  }));
  const familyBlock = Box({
    key: "families",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "模型成本（按家族）", "costs", "modelCost"),
      ...(familyRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "窗口内没有模型用量" })] : familyRows),
      ...models.slice(0, 10).map((m, i) => Text({
        key: "model" + i,
        dimColor: true,
        children: `  ${padRight(truncate(m.label, 20), 20)} 入 ${formatTokens(m.input)} · 出 ${formatTokens(m.output)} · 缓读 ${formatTokens(m.cacheRead)} · 写 ${formatTokens(m.cacheWrite)}${priceOn("costs", "modelCost") ? " · " + money(modeCost(m.costs)) : ""}${m.matched ? "" : " · 未收录价目"}`,
      })),
    ],
  });

  const projectMax = projects.reduce((m, p) => Math.max(m, modeCost(p.costs)), 0);
  const projectRows = projects.slice(0, 12).map((p, i) => Box({
    key: "cp" + i,
    flexDirection: "row",
    children: [
      Text({ key: "n", children: padRight(truncate(p.name, 22), 22) }),
      Text({ key: "b", color: "blue", children: bar(projectMax > 0 ? modeCost(p.costs) / projectMax : 0, 16) }),
      Text({ key: "t", color: "cyan", children: padLeft(formatTokens(p.tokens), 9) }),
      Text({ key: "c", color: "green", children: padLeft(priceOn("costs", "projectCost") ? money(modeCost(p.costs)) : "—", 10) }),
    ],
  }));
  const projectBlock = Box({
    key: "projects",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "项目成本", "costs", "projectCost"),
      ...(projectRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有项目记录" })] : projectRows),
    ],
  });

  const claude = props.claudePricing || [];
  const claudeBlock = Box({
    key: "claudePricing",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "Claude 官方价（元 / 百万 Token，按 USD 7.2 折算）", "costs", "pricingTable"),
      ...claude.map((row, i) => Text({
        key: "cl" + i,
        dimColor: !priceOn("costs", "pricingTable"),
        children: priceOn("costs", "pricingTable")
          ? `${padRight(truncate(row.label, 18), 18)} 入 ¥${rateText(row.input)} · 出 ¥${rateText(row.output)} · 缓存写5m ¥${rateText(row.cacheWrite5m)} · 写1h ¥${rateText(row.cacheWrite1h)} · 读 ¥${rateText(row.cacheRead)}`
          : `${padRight(truncate(row.label, 18), 18)} 价格已隐藏`,
      })),
    ],
  });

  return Box({
    key: "costsView",
    flexDirection: "column",
    children: [cards, trend, monthlyBlockBox, familyBlock, projectBlock, claudeBlock],
  });
}

// ---- 价格 -----------------------------------------------------------------

function pricingView(ctx) {
  const { el, Box, Text, props, money, surface, settings } = ctx;
  const usage = props.usage || {};
  const compare = props.compare || [];
  const catalog = props.catalog || [];
  const claude = props.claudePricing || [];
  const models = props.modelMatch || [];
  const matched = models.filter((m) => m.matched).length;

  const sourceRow = Box({
    key: "source",
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "定价来源" }),
      el.Select({
        key: "sourceSelect",
        options: PRICING_SOURCES,
        onSelect: (v) => surface.post({ op: "pricingSource", source: valueOf(v) }),
      }),
      Text({ key: "cur", dimColor: true, children: `当前：${sourceLabel(settings.pricingSource)}` }),
    ],
  });

  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "cost", "本期 API 成本", priceVisible(props, "pricing", "compare") ? money(props.current || 0) : "—", "按当前价目计算"),
      statCard(el, "savings", "缓存节省", priceVisible(props, "pricing", "compare") ? money(props.cacheSavings || 0) : "—", "缓存读 vs 输入价"),
      statCard(el, "tokens", "统计 Token", formatTokens(tokTotal(usage)), `入 ${formatTokens(usage.input)} · 出 ${formatTokens(usage.output)}`),
      statCard(el, "match", "模型命中", `${matched} / ${models.length}`, "未命中的模型按 0 成本计"),
    ],
  });

  const compareRows = compare.map((row, i) => Text({
    key: "cmp" + i,
    children: priceVisible(props, "pricing", "compare")
      ? `${padRight(truncate(row.name, 22), 22)} ${padLeft("≈ " + money(row.estimate), 12)}  $${rateText(row.usd)}  相对当前 ${row.ratio ? row.ratio + "×" : "—"}  ${row.provider ? "· " + row.provider : ""}`
      : `${padRight(truncate(row.name, 22), 22)} 价格已隐藏`,
  }));
  const compareBlock = Box({
    key: "compare",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "同用量换用其它模型（本期）", "pricing", "compare"),
      ...(compareRows.length === 0 ? [Text({ key: "empty", dimColor: true, children: "没有模型用量" })] : compareRows),
    ],
  });

  const matchBlock = Box({
    key: "match",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "模型价目命中" }),
      ...models.map((m, i) => Text({
        key: "mm" + i,
        color: m.matched ? "green" : "red",
        children: `${m.matched ? "✓" : "✗"} ${m.label}${m.matched ? "" : "  （价目表未收录，按 0 成本计算）"}`,
      })),
    ],
  });

  const claudeBlock = Box({
    key: "claudePricing",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "Claude 官方价（元 / 百万 Token）", "pricing", "claudeTable"),
      ...claude.map((row, i) => Text({
        key: "cl" + i,
        dimColor: !priceVisible(props, "pricing", "claudeTable"),
        children: priceVisible(props, "pricing", "claudeTable")
          ? `${padRight(truncate(row.label, 18), 18)} 入 ¥${rateText(row.input)} · 出 ¥${rateText(row.output)} · 缓存写5m ¥${rateText(row.cacheWrite5m)} · 写1h ¥${rateText(row.cacheWrite1h)} · 读 ¥${rateText(row.cacheRead)}`
          : `${padRight(truncate(row.label, 18), 18)} 价格已隐藏`,
      })),
    ],
  });

  const catalogBlock = Box({
    key: "catalog",
    flexDirection: "column",
    marginTop: 1,
    children: [
      titledRow(ctx, "国产模型价目（人民币 / 百万 Token）", "pricing", "catalog"),
      ...(priceVisible(props, "pricing", "catalog")
        ? catalog.map((provider, pi) => Box({
          key: "prov" + pi,
          flexDirection: "column",
          marginTop: 1,
          children: [
            Text({ key: "n", bold: true, color: "cyan", children: provider.name + (provider.checkedAt ? `  （核对于 ${provider.checkedAt}）` : "") }),
            provider.docsUrl ? Text({ key: "d", dimColor: true, children: "文档 " + provider.docsUrl }) : null,
            provider.plansUrl ? Text({ key: "p", dimColor: true, children: "套餐 " + provider.plansUrl }) : null,
            ...(provider.notes || []).map((note, ni) => Text({ key: "nt" + ni, dimColor: true, children: "· " + note })),
            ...(provider.models || []).map((m, mi) => Text({
              key: "m" + mi,
              children: `  ${padRight(truncate(m.name, 24), 24)} 入 ¥${rateText(m.input)} · 出 ¥${rateText(m.output)} · 缓存读 ¥${rateText(m.cacheRead)} · 写 ¥${rateText(m.cacheWrite)}${m.peakOffPeak ? " · 峰谷价" : ""}${m.tiers && m.tiers.length > 0 ? ` · ${m.tiers.length} 档阶梯` : ""}${m.note ? " · " + m.note : ""}`,
            })),
            ...(provider.plans || []).map((plan, xi) => Text({
              key: "pl" + xi,
              dimColor: true,
              children: `  [套餐] ${plan.name}${plan.price ? " · " + plan.price : ""}${plan.quota ? " · " + plan.quota : ""}${plan.note ? " · " + plan.note : ""}`,
            })),
          ],
        }))
        : [Text({ key: "hidden", dimColor: true, children: "价格已隐藏（在上方「价格显示」里打开）" })]),
    ],
  });

  return Box({
    key: "pricingView",
    flexDirection: "column",
    children: [sourceRow, cards, compareBlock, matchBlock, claudeBlock, catalogBlock],
  });
}

// ---- 数据 -----------------------------------------------------------------

function dataView(ctx) {
  const { el, Box, Text, props, ui, setUi, surface } = ctx;
  const ds = props.dataSource || {};
  const meta = ds.importMeta || null;
  const active = ds.active === "imported" ? "imported" : "live";
  const exportInfo = props.lastExport
    ? `${props.lastExport.path} · ${formatNumber(props.lastExport.files)} 个文件 · ${fmtBytes(props.lastExport.bytes)}`
    : "还没有导出过（导出会写到系统下载目录）";
  const confirmClear = ui.confirmClear === true;

  const cards = Box({
    key: "cards",
    flexDirection: "row",
    marginTop: 1,
    gap: 3,
    children: [
      statCard(el, "src", "当前数据源", active === "imported" ? "导入快照" : "实时本机", active === "imported" ? "读取导入目录" : "读取 ~/.claude"),
      statCard(el, "imported", "已导入", ds.hasImported ? "是" : "否", meta ? `会话 ${formatNumber(meta.sessionCount)} · 项目 ${formatNumber(meta.projectCount)}` : ""),
      statCard(el, "files", "导入文件", meta ? formatNumber(meta.fileCount) : "—", meta ? fmtBytes(meta.totalSize) : ""),
      statCard(el, "export", "最近导出", props.lastExport ? formatNumber(props.lastExport.files) + " 个文件" : "—", ""),
    ],
  });

  const sourceBlock = Box({
    key: "source",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "数据源切换" }),
      Text({ key: "live", dimColor: true, children: "实时本机：~/.claude（CLAUDE_CONFIG_DIR 优先）" }),
      Text({ key: "imp", dimColor: true, children: `导入目录：${props.importDir || "—"}` }),
      Box({
        key: "btns",
        flexDirection: "row",
        gap: 1,
        children: [
          button(el, "use-live", (active === "live" ? "● " : "") + "使用实时数据", () => surface.post({ op: "switchSource", source: "live" })),
          button(el, "use-imported", (active === "imported" ? "● " : "") + "使用导入数据", () => surface.post({ op: "switchSource", source: "imported" })),
          Text({ key: "gap", children: "  " }),
          button(el, "clear-import", confirmClear ? "再次点击确认清除导入" : "清除导入数据", () => {
            if (!confirmClear) {
              setUi({ confirmClear: true });
            } else {
              setUi({ confirmClear: false });
              surface.post({ op: "clearImport" });
            }
          }),
        ],
      }),
      meta
        ? Text({ key: "meta", dimColor: true, children: `导入信息：${meta.importedAt || "?"} 导入 · 导出于 ${meta.exportedAt || "?"} · 来自 ${meta.exportedFrom || "?"}` })
        : null,
    ],
  });

  const web = props.web || null;
  const webBlock = Box({
    key: "web",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "本地网页版（原网页应用的独立窗口）" }),
      Text({ key: "s", dimColor: true, children: web?.running
        ? `运行中 · ${web.url || "http://127.0.0.1:" + web.port + "/overview"}`
        : "未运行 · 运行 /claud-ometer 或点下方按钮启动" }),
      Box({
        key: "row",
        flexDirection: "row",
        gap: 1,
        children: [
          button(el, "web-open", "打开网页版", () => surface.post({ op: "openWeb" })),
          button(el, "web-stop", "停止网页服务", () => surface.post({ op: "stopWeb" })),
        ],
      }),
    ],
  });

  const exportBlock = Box({
    key: "export",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "导出" }),
      Text({ key: "hint", dimColor: true, children: "打包 ~/.claude 的转录（含子代理）、memory、plans/todos、stats-cache 与历史，输出 ZIP 到系统下载目录；文件名 claude-code-data-<时间>.zip。" }),
      Box({
        key: "row",
        flexDirection: "row",
        gap: 1,
        children: [
          button(el, "do-export", "导出 ZIP", () => surface.post({ op: "export" })),
          Text({ key: "last", dimColor: true, children: exportInfo }),
        ],
      }),
    ],
  });

  const importBlock = Box({
    key: "import",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "导入" }),
      Text({ key: "hint", dimColor: true, children: "输入 ZIP 路径后导入；导入完成后会自动切换到「导入数据」作为数据源（可随时切回实时）。" }),
      Box({
        key: "row",
        flexDirection: "row",
        gap: 1,
        children: [
          input(el, "importPath", "ZIP 路径", "D:/Downloads/claude-code-data-....zip", ui.importPath,
            (v) => setUi({ importPath: v }), (v) => surface.post({ op: "import", path: v })),
          button(el, "do-import", "导入", () => surface.post({ op: "import", path: ui.importPath })),
        ],
      }),
    ],
  });

  const settingsBlock = Box({
    key: "settings",
    flexDirection: "column",
    marginTop: 1,
    children: [
      Text({ key: "l", dimColor: true, children: "设置文件" }),
      Text({ key: "f", dimColor: true, children: props.settingsFile || "~/.claud-ometer/settings.json" }),
      Text({ key: "n", dimColor: true, children: "时间范围、计费口径、币种、定价来源与价格显示设置都会保存在这里。" }),
    ],
  });

  const errorBlock = props.lastError
    ? Text({ key: "err", color: "red", children: `最近一次操作失败：${props.lastError}` })
    : null;

  return Box({
    key: "dataView",
    flexDirection: "column",
    children: [cards, sourceBlock, webBlock, exportBlock, importBlock, settingsBlock, errorBlock].filter(Boolean),
  });
}

// ---- 组件与行 -------------------------------------------------------------

function renderView(ctx, view) {
  if (view === "overview") return overviewView(ctx);
  if (view === "projects") return projectsView(ctx);
  if (view === "project") return projectView(ctx);
  if (view === "sessions") return sessionsView(ctx);
  if (view === "session") return sessionView(ctx);
  if (view === "desktop") return desktopView(ctx);
  if (view === "costs") return costsView(ctx);
  if (view === "pricing") return pricingView(ctx);
  if (view === "data") return dataView(ctx);
  return ctx.Text({ key: "unknown", dimColor: true, children: `未知页面：${view}` });
}

function statCard(el, key, label, value, extra) {
  return el.Box({
    key: "card-" + key,
    flexDirection: "column",
    children: [
      el.Text({ key: "l", dimColor: true, children: label }),
      el.Text({ key: "v", bold: true, children: value }),
      extra ? el.Text({ key: "x", dimColor: true, children: extra }) : null,
    ],
  });
}

function titledRow(ctx, title, section, item) {
  const { el, Box, Text } = ctx;
  return Box({
    key: "title-" + section + "-" + item,
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      Text({ key: "t", dimColor: true, children: title }),
      item ? priceChip(ctx, section, item) : null,
    ],
  });
}

function priceChip(ctx, section, item) {
  const { el, surface, priceOn } = ctx;
  const on = priceOn(section, item);
  return button(el, "chip-" + section + "-" + item, on ? "价格✓" : "价格✕", () =>
    surface.post({ op: "itemPricing", key: section + ":" + item, enabled: !on }));
}

function button(el, key, label, onPress) {
  return el.Button({ key, label, plain: true, onPress });
}

function input(el, key, label, placeholder, value, onInput, onSubmit) {
  return el.Input({
    key,
    label,
    placeholder,
    value,
    onInput: (v) => onInput(valueOf(v)),
    onSubmit: (v) => onSubmit(valueOf(v)),
  });
}

function projectRow(ctx, project, index, section) {
  const { el, Box, Text, surface, money, modeCost } = ctx;
  const rowKey = "project:" + project.id;
  const rowOn = rowPriceOn(ctx, section, rowKey, "projectCost");
  return Box({
    key: "p" + index,
    flexDirection: "row",
    children: [
      Text({ key: "n", children: padRight(truncate(project.name, 26), 26) }),
      Text({ key: "s", dimColor: true, children: padLeft(formatNumber(project.sessions) + " 会话", 9) }),
      Text({ key: "m", dimColor: true, children: padLeft(formatNumber(project.messages) + " 条", 9) }),
      Text({ key: "t", color: "cyan", children: padLeft(formatTokens(project.tokens), 9) }),
      Text({ key: "c", color: "green", children: padLeft(rowOn ? money(modeCost(project.costs)) : "—", 10) }),
      Text({ key: "d", dimColor: true, children: "  " + fmtDayTime(project.lastMs) }),
      Text({ key: "gap", children: " " }),
      button(el, "row-price-" + section + "-" + index, rowOn ? "价✓" : "价✕", () =>
        surface.post({ op: "itemPricing", key: section + ":" + rowKey, enabled: !rowOn })),
      button(el, "open-proj-" + index, "打开", () => surface.post({ op: "openProject", id: project.id })),
    ],
  });
}

function sessionRow(ctx, session, index, section) {
  const { el, Box, Text, surface, money, modeCost } = ctx;
  const rowKey = "session:" + (session.id ?? index);
  const rowOn = rowPriceOn(ctx, section, rowKey, "sessionCost");
  const badge = session.sub ? "子" : session.src === "claude-desktop" ? "桌面" : session.src === "cowork" ? "CW" : "CLI";
  const badgeColor = session.sub ? "gray" : session.src === "claude-desktop" ? "magenta" : session.src === "cowork" ? "yellow" : "blue";
  return Box({
    key: "s" + index,
    flexDirection: "row",
    children: [
      Text({ key: "b", color: badgeColor, children: "[" + badge + "]" }),
      Text({ key: "t", children: " " + padRight(truncate(session.title || String(session.id || "").slice(0, 8), 30), 30) }),
      Text({ key: "p", dimColor: true, children: " " + padRight(truncate(session.proj || session.pid || "", 14), 14) }),
      Text({ key: "m", dimColor: true, children: padLeft(formatNumber(sessMsgs(session)) + " 条", 9) }),
      Text({ key: "k", color: "cyan", children: padLeft(formatTokens(sessTokens(session)), 9) }),
      Text({ key: "c", color: "green", children: padLeft(rowOn ? money(modeCost(sessCosts(session))) : "—", 9) }),
      Text({ key: "d", dimColor: true, children: "  " + fmtDayTime(sessStart(session)) }),
      session.comp > 0 ? Text({ key: "cmp", color: "yellow", children: " ⚑" }) : null,
      Text({ key: "gap", children: " " }),
      button(el, "row-price-" + section + "-" + index, rowOn ? "价✓" : "价✕", () =>
        surface.post({ op: "itemPricing", key: section + ":" + rowKey, enabled: !rowOn })),
      button(el, "open-sess-" + index, "打开", () => surface.post({ op: "openSession", id: session.id })),
    ],
  });
}

function pager(ctx, op, page, pageCount) {
  const { el, Box, Text, surface } = ctx;
  if (!pageCount || pageCount <= 1) return null;
  const p = Number(page) || 1;
  const total = Number(pageCount) || 1;
  return Box({
    key: "pager-" + op,
    flexDirection: "row",
    marginTop: 1,
    gap: 1,
    children: [
      button(el, "pg-" + op + "-prev", "‹ 上一页", () => surface.post({ op, page: p - 1 })),
      Text({ key: "pg", dimColor: true, children: `第 ${p} / ${total} 页` }),
      button(el, "pg-" + op + "-next", "下一页 ›", () => surface.post({ op, page: p + 1 })),
    ],
  });
}

function monthlyRowsBox(ctx, monthly, section, item) {
  const { el, Box, Text, money, modeCost, priceOn } = ctx;
  if (!monthly || monthly.length === 0) {
    return [Text({ key: "monthly-empty", dimColor: true, children: "暂无月度数据" })];
  }
  const max = monthly.reduce((m, row) => Math.max(m, modeCost(row.costs)), 0);
  const show = priceOn(section, item);
  return monthly.map((row, i) => Box({
    key: "mo" + i,
    flexDirection: "row",
    children: [
      Text({ key: "l", children: padRight(row.label, 8) }),
      Text({ key: "b", color: row.current ? "cyan" : "blue", children: bar(max > 0 ? modeCost(row.costs) / max : 0, 20) }),
      Text({ key: "c", color: "green", children: padLeft(show ? money(modeCost(row.costs)) : "—", 10) }),
      Text({ key: "x", dimColor: true, children: (row.incomplete ? "  ⚠ 历史断档" : "") + (row.current ? "  本月" : "") }),
    ],
  }));
}

function footerLine(ctx) {
  const { el, Box, Text, props } = ctx;
  const files = props.fileInfo || {};
  const bits = [
    "1-7 切页 · r 刷新 · c 币种 · m 计费口径 · p 价格开关 · Esc 关闭",
    `本机只读 · 转录 ${formatNumber(files.read || 0)} 个`,
    files.skipped ? `跳过超大 ${formatNumber(files.skipped)}` : "",
    files.errored ? `读取失败 ${formatNumber(files.errored)}` : "",
    props.generatedAt ? `更新于 ${fmtClock(props.generatedAt)}` : "",
  ].filter(Boolean);
  return Box({
    key: "footerWrap",
    flexDirection: "column",
    marginTop: 1,
    children: [Text({ key: "footer", dimColor: true, children: bits.join(" · ") })],
  });
}

// ---- 界面状态 -------------------------------------------------------------

function uiState(saved, settings) {
  const range = settings?.range || {};
  const day = range.day || {};
  const hour = range.hour || {};
  const label = settings?.rangeLabel || "";
  const fresh = {
    syncLabel: label,
    dayFrom: day.dayFrom || "",
    dayTo: day.dayTo || "",
    startTime: hms(day.startHour, day.startMinute, day.startSecond),
    endTime: hms(day.endHour, day.endMinute, day.endSecond),
    hourDate: hour.date || "",
    hourFrom: String(Number.isFinite(Number(hour.startHour)) ? Number(hour.startHour) : 0),
    hourTo: String(Number.isFinite(Number(hour.endHour)) ? Number(hour.endHour) : 23),
    searchText: "",
    importPath: "",
    metric: "tokens",
    desktopWindow: "30",
    confirmClear: false,
  };
  if (!saved || saved.syncLabel !== label) return fresh;
  return { ...fresh, ...saved, syncLabel: label };
}

// ---- 数据判断 -------------------------------------------------------------

function priceVisible(props, section, item) {
  const price = props.price || {};
  const items = price.items || {};
  const sections = price.sections || {};
  if (item) {
    const key = section + ":" + item;
    if (Object.prototype.hasOwnProperty.call(items, key)) return items[key] !== false;
  }
  if (Object.prototype.hasOwnProperty.call(sections, section)) return sections[section] !== false;
  return price.enabled !== false;
}

/** 单条会话/项目的价格开关：行内覆盖 > 分类开关 > 分段开关 > 整体开关。 */
function rowPriceOn(ctx, section, rowKey, categoryItem) {
  const items = ctx.props.price?.items || {};
  const key = section + ":" + rowKey;
  if (Object.prototype.hasOwnProperty.call(items, key)) return items[key] !== false;
  return ctx.priceOn(section, categoryItem);
}

function dataSourceLabel(source) {
  if (!source) return "实时数据";
  return source.active === "imported" ? "导入数据" : "实时数据";
}

function sourceLabel(id) {
  const found = PRICING_SOURCES.find((s) => s.value === id);
  return found ? found.label : id || "自动";
}

function sessTokens(session) {
  return session?.range ? Number(session.range.tok) || 0 : Number(session?.tok) || 0;
}

function sessMsgs(session) {
  return session?.range ? Number(session.range.msgs) || 0 : Number(session?.msgs) || 0;
}

function sessCosts(session) {
  return session?.range ? session.range.costs : session?.costs;
}

function sessStart(session) {
  return session?.range ? session.range.startMs : session?.ts;
}

// ---- 解析 -----------------------------------------------------------------

function decodeDays(text) {
  if (typeof text !== "string" || text === "") return [];
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const parts = line.split(",");
    out.push({
      d: parts[0] || "",
      m: Number(parts[1]) || 0,
      s: Number(parts[2]) || 0,
      t: Number(parts[3]) || 0,
    });
  }
  return out;
}

function decodeCosts(text) {
  const out = { api: [], conservative: [], subscription: [] };
  if (typeof text !== "string" || text === "") return out;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const parts = line.split(",");
    out.api.push(Number(parts[0]) || 0);
    out.conservative.push(Number(parts[1]) || 0);
    out.subscription.push(Number(parts[2]) || 0);
  }
  return out;
}

function decodeDesktopDaily(text) {
  const out = [];
  if (typeof text !== "string" || text === "") return out;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const parts = line.split(",");
    out.push({
      d: parts[0] || "",
      cw: Number(parts[1]) || 0,
      dc: Number(parts[2]) || 0,
    });
  }
  return out;
}

function parseHms(text, prefix) {
  const raw = String(text || "").trim();
  const match = raw.match(/^(\d{1,2})(?::(\d{1,2}))?(?::(\d{1,2}))?$/);
  const start = prefix === "start";
  const h = clampInt(match ? match[1] : (start ? 0 : 23), 0, 23);
  const m = clampInt(match && match[2] !== undefined ? match[2] : (start ? 0 : 59), 0, 59);
  const s = clampInt(match && match[3] !== undefined ? match[3] : (start ? 0 : 59), 0, 59);
  return {
    [prefix + "Hour"]: h,
    [prefix + "Minute"]: m,
    [prefix + "Second"]: s,
  };
}

function clampInt(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function valueOf(value) {
  if (value && typeof value === "object") {
    return String(value.value ?? value.id ?? value.label ?? "");
  }
  return String(value ?? "");
}

// ---- 格式化 ---------------------------------------------------------------

function formatCost(cny, currency) {
  const value = Number(cny) || 0;
  const amount = currency === "USD" ? value / FX : value;
  const sign = currency === "USD" ? "$" : "¥";
  if (amount === 0) return sign + "0";
  const abs = Math.abs(amount);
  if (abs >= 10000) return sign + (amount / 10000).toFixed(2) + "万";
  if (abs >= 1) return sign + amount.toFixed(2);
  return sign + amount.toFixed(4);
}

function formatTokens(n) {
  const value = Number(n) || 0;
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 100000000) return trimZeros((value / 100000000).toFixed(2)) + "亿";
  if (abs >= 10000) return trimZeros((value / 10000).toFixed(1)) + "万";
  return String(Math.round(value));
}

function tokTotal(tokens) {
  if (typeof tokens === "number") return tokens;
  if (!tokens) return 0;
  return (Number(tokens.input) || 0)
    + (Number(tokens.output) || 0)
    + (Number(tokens.cacheRead) || 0)
    + (Number(tokens.cacheWrite) || 0);
}

function formatNumber(n) {
  const value = Math.round(Number(n) || 0);
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function rateText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return trimZeros(n.toFixed(2));
}

function fmtBytes(n) {
  const value = Number(n) || 0;
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + " MB";
  if (value >= 1024) return (value / 1024).toFixed(1) + " KB";
  return value + " B";
}

function fmtDay(day) {
  return day ? String(day).slice(5) : "";
}

function fmtDayTime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtClock(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return "";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return fmtDayTime(t);
}

function fmtDuration(ms) {
  const value = Number(ms) || 0;
  if (value <= 0) return "0 分";
  const minutes = Math.round(value / 60000);
  if (minutes < 60) return minutes + " 分";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 时 ${rest} 分` : `${hours} 时`;
}

function shortModel(model) {
  return String(model || "").replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function oneLine(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function clipText(text, width) {
  const chars = [...String(text ?? "")];
  if (chars.length <= width) return chars.join("");
  return chars.slice(0, Math.max(1, width - 1)).join("") + "…";
}

function pad2(n) {
  const value = Number(n);
  return String(Number.isFinite(value) ? value : 0).padStart(2, "0");
}

function hms(h, m, s) {
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function trimZeros(text) {
  if (!String(text).includes(".")) return String(text);
  return String(text).replace(/0+$/, "").replace(/\.$/, "");
}

// ---- 图表 -----------------------------------------------------------------

/** GitHub 风格的活动热力图：列=周，行=周一→周日；返回 7 行等宽字符。 */
function calendarHeat(days, values) {
  if (!Array.isArray(days) || days.length === 0) return null;
  const map = new Map();
  for (let i = 0; i < days.length; i++) {
    map.set(days[i].d, Number(values[i]) || 0);
  }
  const first = parseDayLocal(days[0].d);
  const last = parseDayLocal(days[days.length - 1].d);
  if (!first || !last) return null;
  const start = new Date(first.getFullYear(), first.getMonth(), first.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const columns = [];
  const cursor = new Date(start);
  for (let guard = 0; guard < 400 && cursor <= last; guard++) {
    const col = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + i);
      col.push(dayKeyOf(d));
    }
    columns.push(col);
    cursor.setDate(cursor.getDate() + 7);
  }
  const recent = columns.slice(-60);
  let max = 0;
  for (const col of recent) {
    for (const key of col) max = Math.max(max, map.get(key) || 0);
  }
  const labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  return labels.map((label, row) => {
    const cells = recent.map((col) => heatChar(map.get(col[row]) || 0, max)).join("");
    return label + " " + cells;
  });
}

function heatChar(value, max) {
  if (max <= 0 || value <= 0) return LEVELS[0];
  const idx = Math.min(LEVELS.length - 1, Math.max(1, Math.round((value / max) * (LEVELS.length - 1))));
  return LEVELS[idx];
}

function parseDayLocal(day) {
  const m = String(day || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function dayKeyOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function sparkline(values, width) {
  if (!Array.isArray(values) || values.length === 0) return "";
  let series = values;
  if (values.length > width) {
    const chunk = Math.ceil(values.length / width);
    const out = [];
    for (let i = 0; i < values.length; i += chunk) {
      let total = 0;
      for (let j = i; j < Math.min(i + chunk, values.length); j++) total += Number(values[j]) || 0;
      out.push(total);
    }
    series = out;
  }
  const max = series.reduce((m, v) => Math.max(m, Number(v) || 0), 0);
  if (max <= 0) return SPARK[0].repeat(series.length);
  return series.map((v) => {
    const value = Number(v) || 0;
    if (value <= 0) return SPARK[0];
    const idx = Math.min(SPARK.length - 1, Math.max(1, Math.round((value / max) * (SPARK.length - 1))));
    return SPARK[idx];
  }).join("");
}

function heatChars(values) {
  const max = values.reduce((m, v) => Math.max(m, Number(v) || 0), 0);
  return values.map((v) => {
    const value = Number(v) || 0;
    if (max <= 0 || value <= 0) return LEVELS[0];
    const idx = Math.min(LEVELS.length - 1, Math.max(1, Math.round((value / max) * (LEVELS.length - 1))));
    return LEVELS[idx];
  }).join("");
}

function bar(ratio, width) {
  const value = Number(ratio);
  const safe = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const filled = Math.max(0, Math.min(width, Math.round(safe * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

// ---- 小工具 ---------------------------------------------------------------

function pct(part, whole) {
  const p = Number(part) || 0;
  const w = Number(whole) || 0;
  if (w <= 0) return "0.0%";
  return ((p / w) * 100).toFixed(1) + "%";
}

function sum(values) {
  return values.reduce((m, v) => m + (Number(v) || 0), 0);
}

function padRight(text, width) {
  return text + " ".repeat(Math.max(0, width - String(text).length));
}

function padLeft(text, width) {
  return " ".repeat(Math.max(0, width - String(text).length)) + text;
}

function truncate(text, width) {
  const value = String(text ?? "");
  const chars = [...value];
  if (chars.length <= width) return value;
  return chars.slice(0, Math.max(1, width - 1)).join("") + "…";
}
