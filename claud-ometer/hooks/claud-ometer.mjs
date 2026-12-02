// Claud-ometer：Claude Code 的本地用量仪表盘面板（完全移植 Claud-ometer-cn）。
//
// 交互：
//   /claud-ometer          打开仪表盘面板（Esc 关闭；面板里 1-7 切页、r 刷新）
//   ui.message             面板里的所有操作（切页/筛选/设置/搜索/详情/导入导出）
//   turn.complete          面板开着且数据过期时自动重算
//
// 数据只读本机 ~/.claude（或导入的快照）；统计、定价、搜索、ZIP 导入导出都交给
// bin/scan-cli.mjs 在 node 里跑。node 不可用时退回 $.fs 直读（只读 4MB 以内文件，
// 不含 Cowork / 导入导出）。
//
// 宿主会从源码静态读取 on(...) 与 $.noun.method(...)，所以它们都按字面写出；
// 接收 $ 的辅助函数都放在本文件顶层。

import {
  normalizeSettings,
  defaultSettings,
  rangeBounds,
  parseTranscript,
  createAgg,
  addParsed,
  finalizeStats,
  readMessages,
  localDateKey,
} from "./scan.mjs";

const PANE_ID = "claud-ometer";
const SNAPSHOT_TTL_MS = 30 * 1000;
const AUTO_REFRESH_MS = 90 * 1000;
const FS_FALLBACK_MAX_FILES = 80;
const SESSION_PAGE_SIZE = 20;
const DETAIL_PAGE_SIZE = 30;

let state = null;
let registered = false;

export function register(on) {
  on("session.start", async ($, e, next) => {
    const result = await next(e);
    await tryRegisterCommand($);
    return result;
  });

  on("command.run", { command: "claud-ometer" }, async ($, e, next) => {
    return await runWebCommand($).catch((error) => ({ text: `Claud-ometer 打开失败：${messageOf(error)}` }));
  }).catch(() => undefined);

  on("command.run", { command: "claud-ometer-panel" }, async ($, e, next) => {
    return await openPane($).catch((error) => ({ text: `Claud-ometer 面板打开失败：${messageOf(error)}` }));
  }).catch(() => undefined);

  on("command.run", { command: "claud-ometer-stop" }, async ($, e, next) => {
    return await runStopCommand($).catch((error) => ({ text: `停止网页服务失败：${messageOf(error)}` }));
  }).catch(() => undefined);

  on("ui.render", { component: "Pane" }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) {
      return next(e);
    }
    await tryRegisterCommand($);
    const settings = await currentSettings($);
    const bounds = rangeBounds(settings);
    const props = {
      v: 2,
      view: state.view,
      settings: publicSettings(settings, bounds),
      price: {
        enabled: settings.pricingEnabled,
        sections: settings.sections,
        items: state.itemOverrides,
      },
      generatedAt: Date.now(),
    };
    try {
      Object.assign(props, await viewProps($, settings, bounds));
      if (state.lastMeta) {
        props.fileInfo = state.lastMeta.fileInfo;
        props.dataSource = props.dataSource || state.lastMeta.dataSource;
      }
    } catch (error) {
      props.error = messageOf(error).slice(0, 300);
    }
    const { Box, Client } = $.ui.resolve(e);
    return Box({
      flexDirection: "column",
      paddingX: 1,
      children: [
        Client({
          key: "board",
          module: "./page.mjs",
          props,
          flexGrow: 1,
        }),
      ],
    });
  });

  on("ui.message", { component: "Pane" }, async ($, e, next) => {
    const id = e.instanceId ?? e.instance_id ?? e.requestId;
    const data = e.data;
    if (id !== PANE_ID || !data || typeof data !== "object") {
      return next(e);
    }
    try {
      await currentSettings($);
      await handleAction($, data);
    } catch (error) {
      state.lastError = messageOf(error).slice(0, 300);
      try {
        $.ui.toast(`Claud-ometer：${state.lastError}`);
      } catch {
        // 忽略 toast 失败
      }
    }
    $.ui.invalidate("ui.render");
  });

  on("turn.complete", async ($, e, next) => {
    const result = await next(e);
    if (e.agentId) {
      return result;
    }
    try {
      const stale = !state || !state.stats || Date.now() - state.stats.at > AUTO_REFRESH_MS;
      if (stale) {
        const panes = await $.ui.panes();
        if (panes.some((pane) => pane.id === PANE_ID && pane.isPlaced)) {
          if (state) state.stats = null;
          $.ui.invalidate("ui.render");
        }
      }
    } catch {
      // 刷新提示失败不影响本轮
    }
    return result;
  });
}

/** /claud-ometer：优先本地网页版，失败退回终端面板。 */
async function runWebCommand($) {
  let skipWeb = false;
  try {
    const flag = await $.env.get("CLAUD_OMETER_NO_WEB");
    skipWeb = typeof flag === "string" && flag !== "" && flag !== "0";
  } catch {
    skipWeb = false;
  }
  if (!skipWeb) {
    try {
      const web = await runCli($, ["--op", "web", "--open"], 90000);
      return {
        text: `Claud-ometer 网页版已打开：${web.url}${web.started ? "（本地服务已启动）" : "（复用已在运行的服务）"}。停止服务：/claud-ometer-stop；终端面板：/claud-ometer-panel。`,
      };
    } catch {
      // 网页版失败，退回终端面板
    }
  }
  return await openPane($);
}

/** /claud-ometer-stop */
async function runStopCommand($) {
  const result = await runCli($, ["--op", "web-stop"], 30000);
  return { text: result.stopped ? "Claud-ometer 网页服务已停止。" : "Claud-ometer 网页服务当前没有在运行。" };
}

const COMMANDS = [
  { name: "claud-ometer", description: "打开 Claud-ometer 用量仪表盘（本地网页版，独立浏览器窗口）", immediate: true },
  { name: "claud-ometer-panel", description: "在终端面板里打开 Claud-ometer（网页版不可用时）", immediate: true },
  { name: "claud-ometer-stop", description: "停止 Claud-ometer 本地网页服务", immediate: true },
];

async function tryRegisterCommand($) {
  if (registered) return;
  registered = true;
  for (const command of COMMANDS) {
    try {
      await $.command.register(command);
    } catch {
      registered = false; // 下个事件再试
    }
  }
}

/** 打开终端面板（网页版不可用时的兜底）。 */
async function openPane($) {
  try {
    state = null;
    await currentSettings($);
    await ensureStats($);
  } catch {
    // 数据算不出来也让面板打开，页面里会显示错误
  }
  let placed = true;
  try {
    const opened = await $.ui.open({ id: PANE_ID, title: "Claud-ometer", focus: true, rows: 40 });
    placed = !(opened && opened.isPlaced === false);
    $.ui.invalidate("ui.render");
  } catch {
    placed = false;
  }
  if (!placed) {
    try {
      $.ui.toast("Claud-ometer：面板没能展开（窗口可能太窄）");
    } catch {
      // toast 不可用就算了
    }
    return { text: "Claud-ometer：数据已算好，但面板没能展开；把窗口拉宽后再运行 /claud-ometer-panel。" };
  }
  return { text: "Claud-ometer 终端面板已打开：1-7 切换页面，r 刷新，Esc 关闭。网页版用 /claud-ometer。" };
}

// ---- 状态与设置 -----------------------------------------------------------

function baseState(settings) {
  return {
    settings,
    view: "overview",
    query: "",
    page: 1,
    projectId: "",
    projectPage: 1,
    sessionId: "",
    sessionPage: 1,
    backView: "sessions",
    search: null,
    detail: null,
    stats: null,
    statsPending: null,
    statsError: null,
    dataInfo: null,
    lastExport: null,
    lastError: "",
    itemOverrides: {},
    webInfo: null,
  };
}

async function currentSettings($) {
  if (state && state.settings) return state.settings;
  let raw = null;
  try {
    const home = await homeDir($);
    const text = await $.fs.read(`${home}/.claud-ometer/settings.json`, { as: "text" });
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const settings = normalizeSettings(raw);
  state = baseState(settings);
  return settings;
}

async function homeDir($) {
  try {
    const home = await $.env.get("HOME");
    if (typeof home === "string" && home !== "") return home;
  } catch {
    // Windows 下通常没有 HOME
  }
  try {
    const profile = await $.env.get("USERPROFILE");
    if (typeof profile === "string" && profile !== "") return profile;
  } catch {
    // 再试下一个
  }
  return "";
}

async function persistSettings($) {
  try {
    const json = JSON.stringify(state.settings);
    await runCli($, ["--op", "settings-set", "--json", json], 20000);
  } catch {
    // 设置写盘失败不阻塞当前操作
  }
}

function publicSettings(settings, bounds) {
  return {
    costMode: settings.costMode,
    currency: settings.currency,
    pricingSource: settings.pricingSource,
    pricingEnabled: settings.pricingEnabled,
    sections: settings.sections,
    range: settings.range,
    rangeLabel: bounds.label,
    isFiltered: bounds.isFiltered,
    mode: bounds.mode,
  };
}

function messageOf(error) {
  return error && error.message ? String(error.message) : String(error);
}

// ---- 数据获取 -------------------------------------------------------------

async function runCli($, args, timeoutMs) {
  const root = await $.plugin.root;
  let run;
  try {
    run = await $.process.run(["node", `${root}/bin/scan-cli.mjs`, ...args], { timeoutMs });
  } catch (error) {
    throw new Error(`无法运行 node：${messageOf(error)}`);
  }
  const text = String(run.stdout ?? "").trim();
  const start = text.indexOf("{");
  if (start < 0) {
    const errText = String(run.stderr ?? "").slice(0, 200);
    throw new Error(`数据命令没有输出（exit ${run.exitCode}）${errText ? `：${errText}` : ""}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    throw new Error("数据命令输出无法解析");
  }
  if (!parsed.ok) throw new Error(parsed.error || "数据命令失败");
  return parsed;
}

function statsKey(bounds, settings) {
  return `${bounds.mode}:${bounds.fromMs}:${bounds.toMs}:${settings.pricingSource}`;
}

async function ensureStats($) {
  const settings = await currentSettings($);
  const bounds = rangeBounds(settings);
  const key = statsKey(bounds, settings);
  if (state.stats && state.stats.key === key && Date.now() - state.stats.at < SNAPSHOT_TTL_MS) {
    return state.stats.snap;
  }
  if (state.statsPending && state.statsPending.key === key) {
    return state.statsPending.promise;
  }
  const promise = (async () => {
    try {
      const args = bounds.mode === "all"
        ? ["--op", "stats", "--all"]
        : ["--op", "stats", "--range-json", JSON.stringify(settings.range)];
      const result = await runCli($, args, 180000);
      return result.snapshot;
    } catch (error) {
      state.statsError = messageOf(error);
      const snap = await scanViaFs($, bounds);
      snap.fallback = true;
      snap.fallbackReason = state.statsError.slice(0, 200);
      return snap;
    }
  })();
  state.statsPending = { key, promise };
  try {
    const snap = await promise;
    state.stats = { key, at: Date.now(), snap };
    return snap;
  } finally {
    if (state.statsPending && state.statsPending.promise === promise) {
      state.statsPending = null;
    }
  }
}

/** node 不可用时的兜底：只读 ~/.claude/projects 下 4MB 以内的转录（不含 Cowork）。 */
async function scanViaFs($, bounds) {
  const claude = await claudeDir($);
  const isAll = bounds.mode === "all";
  const agg = createAgg();
  const range = isAll ? null : { fromMs: bounds.fromMs, toMs: bounds.toMs };
  const suppSkip = isAll ? "" : null;
  const parsedList = [];
  let filesSeen = 0;
  let root = claude ? `${claude}/projects` : "";
  let dirs = [];
  try {
    dirs = await $.fs.list(root);
  } catch {
    dirs = [];
  }
  for (const dir of dirs) {
    if (dir.kind !== "dir" || filesSeen >= FS_FALLBACK_MAX_FILES) continue;
    const dirPath = `${root}/${dir.name}`;
    let entries = [];
    try {
      entries = await $.fs.list(dirPath);
    } catch {
      continue;
    }
    const fileRefs = [];
    for (const entry of entries) {
      if (filesSeen + fileRefs.length >= FS_FALLBACK_MAX_FILES) break;
      if (entry.kind === "file" && entry.name.endsWith(".jsonl")) {
        fileRefs.push({ path: `${dirPath}/${entry.name}`, isSub: false, parentDir: "" });
      } else if (entry.kind === "dir") {
        let subs = [];
        try {
          subs = await $.fs.list(`${dirPath}/${entry.name}`);
        } catch {
          continue;
        }
        for (const sub of subs) {
          if (filesSeen + fileRefs.length >= FS_FALLBACK_MAX_FILES) break;
          if (sub.kind === "file" && sub.name.endsWith(".jsonl")) {
            fileRefs.push({ path: `${dirPath}/${entry.name}/${sub.name}`, isSub: true, parentDir: dirPath });
          }
        }
      }
    }
    fileRefs.sort((a, b) => Number(a.isSub) - Number(b.isSub));
    for (const ref of fileRefs) {
      let st;
      try {
        st = await $.fs.stat(ref.path);
      } catch {
        agg.files.errored += 1;
        continue;
      }
      if (!isAll && st.mtimeMs < bounds.fromMs) continue;
      if (st.size > 4 * 1024 * 1024) {
        agg.files.skipped += 1;
        continue;
      }
      let text = "";
      try {
        text = await $.fs.read(ref.path, { as: "text" });
      } catch {
        agg.files.errored += 1;
        continue;
      }
      filesSeen += 1;
      parsedList.push({ ref, dirName: dir.name, parsed: parseTranscript(text, { range, suppSkip }) });
    }
  }
  const titles = new Map();
  for (const item of parsedList) {
    if (item.ref.isSub) continue;
    const title = item.parsed.whole.customTitle || item.parsed.whole.slug || "";
    if (title) titles.set(item.ref.path, title);
  }
  for (const item of parsedList) {
    const parentPath = item.ref.isSub
      ? `${item.ref.parentDir}/${item.ref.path.split("/").slice(-3, -2)[0]}.jsonl`
      : "";
    let title = "";
    if (item.ref.isSub) {
      const parentTitle = titles.get(parentPath);
      if (parentTitle) title = `${parentTitle}（子代理）`;
    }
    const cwd = item.parsed.whole.cwd;
    const name = cwd ? fsProjectName(cwd) : item.dirName;
    addParsed(agg, {
      id: item.ref.path.split("/").pop().replace(/\.jsonl$/, ""),
      projectId: item.dirName,
      projectName: name,
      projectPath: cwd || item.dirName,
      cowork: false,
      title,
      isSub: item.ref.isSub,
      mtimeMs: 0,
    }, item.parsed, { mode: isAll ? "all" : "range" });
  }
  agg.files.total = parsedList.length + agg.files.skipped + agg.files.errored;
  const snap = finalizeStats(agg, {
    mode: isAll ? "all" : "range",
    range: {
      label: bounds.label,
      isFiltered: bounds.isFiltered,
      fromMs: bounds.fromMs,
      toMs: bounds.toMs,
    },
    cache: null,
    dataSource: { active: "live", hasImported: false, importMeta: null },
    desktop: { available: false, dataDir: "", mcpServers: [], extensions: [] },
    totalFiles: agg.files.total,
  });
  return snap;
}

function fsProjectName(cwd) {
  const value = String(cwd).split(String.fromCharCode(92)).join("/").replace(/[/]+$/, "");
  const parts = value.split("/").filter(Boolean);
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === ".claude" && parts[n - 2] === "worktrees") {
    return parts[n - 4] || value;
  }
  return parts.length > 0 ? parts[parts.length - 1] : value;
}

async function claudeDir($) {
  try {
    const config = await $.env.get("CLAUDE_CONFIG_DIR");
    if (typeof config === "string" && config !== "") return config;
  } catch {
    // 没有就算了
  }
  const home = await homeDir($);
  return home ? `${home}/.claude` : "";
}

// ---- 每个页面要的数据 -----------------------------------------------------

async function viewProps($, settings, bounds) {
  if (state.view === "data") return dataProps($);
  const snap = await ensureStats($);
  state.lastMeta = { fileInfo: snap.files, dataSource: snap.dataSource };
  const dash = snap.dashboard;
  if (state.view === "overview") {
    return {
      kind: "overview",
      stats: {
        totals: dash.totals,
        daysText: encodeDays(dash.days),
        dayTokens: dash.dayTokens || [],
        costText: encodeCosts(dash),
        hours: dash.hours,
        families: dash.families,
        monthly: dash.monthly,
        history: dash.history,
        merged: dash.merged,
      },
      sources: snap.sources,
      recent: snap.sessions.slice(0, 10).map(trimSession),
      fileInfo: snap.files,
      dataSource: snap.dataSource,
      fallback: snap.fallback === true,
      fallbackReason: snap.fallbackReason || "",
    };
  }
  if (state.view === "projects") {
    return {
      kind: "projects",
      projects: snap.projects.map(trimProject),
      count: snap.projects.length,
    };
  }
  if (state.view === "project") {
    const project = snap.projects.find((p) => p.id === state.projectId) || null;
    const all = snap.sessions.filter((s) => s.pid === state.projectId);
    const pageSize = SESSION_PAGE_SIZE;
    const pageCount = Math.max(1, Math.ceil(all.length / pageSize));
    const page = Math.min(Math.max(1, state.projectPage), pageCount);
    const rows = all.slice((page - 1) * pageSize, page * pageSize).map(trimSession);
    const toolMap = {};
    for (const s of all) {
      const tools = s.range ? s.range.tt : s.tt;
      for (const t of tools || []) toolMap[t.name] = (toolMap[t.name] || 0) + t.count;
    }
    const tools = Object.entries(toolMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, count }));
    return {
      kind: "project",
      project: project ? trimProject(project) : null,
      sessions: rows,
      tools,
      total: all.length,
      page,
      pageCount,
    };
  }
  if (state.view === "sessions") {
    const query = state.query.trim();
    let list;
    let total;
    let searchError = "";
    if (query) {
      try {
        const found = await ensureSearch($);
        list = found.sessions;
        total = found.total;
      } catch (error) {
        searchError = messageOf(error).slice(0, 200);
        list = [];
        total = 0;
      }
    } else {
      list = snap.sessions;
      total = list.length;
    }
    const pageSize = SESSION_PAGE_SIZE;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, state.page), Math.max(1, pageCount));
    const rows = list.slice((page - 1) * pageSize, page * pageSize).map(trimSession);
    return {
      kind: "sessions",
      sessions: rows,
      total,
      page,
      pageCount,
      query,
      searched: !!query,
      searchError,
    };
  }
  if (state.view === "session") {
    try {
      const det = await ensureDetail($);
      return {
        kind: "session",
        detail: {
          info: det.info,
          messages: det.messages,
          page: det.page,
          pageCount: det.pageCount,
          messageTotal: det.messageTotal,
        },
        detailError: "",
      };
    } catch (error) {
      return { kind: "session", detail: null, detailError: messageOf(error).slice(0, 250) };
    }
  }
  if (state.view === "desktop") {
    const code = snap.sessions.filter((s) => s.src === "claude-desktop");
    const cowork = snap.sessions.filter((s) => s.src === "cowork");
    const projects = mergeProjectLists(
      snap.projectsBySource["claude-desktop"],
      snap.projectsBySource.cowork
    );
    const summary = addSourceRows(snap.sources["claude-desktop"], snap.sources.cowork);
    return {
      kind: "desktop",
      available: snap.desktop.available,
      dataDir: snap.desktop.dataDir,
      mcpServers: snap.desktop.mcpServers,
      extensions: snap.desktop.extensions,
      summary,
      projects: projects.map(trimProject),
      cowork: cowork.slice(0, 50).map(trimSession),
      code: code.slice(0, 20).map(trimSession),
      dailyText: snap.desktopDaily.map((d) => `${d.d},${d.cw},${d.dc}`).join("\n"),
      counts: { cowork: cowork.length, code: code.length },
    };
  }
  if (state.view === "costs") {
    return {
      kind: "costs",
      totals: dash.totals,
      families: dash.families,
      models: dash.models,
      daysText: encodeDays(dash.days),
      costText: encodeCosts(dash),
      monthly: dash.monthly,
      claudePricing: snap.pricing.claudePricing,
      cacheSavings: snap.pricing.cacheSavings,
      projects: snap.projects.map((p) => ({
        id: p.id,
        name: p.name,
        sessions: p.sessions,
        tokens: p.tokens,
        costs: p.costs,
      })),
    };
  }
  if (state.view === "pricing") {
    return {
      kind: "pricing",
      usage: snap.pricing.usage,
      current: snap.pricing.current,
      compare: snap.pricing.compare,
      catalog: snap.pricing.catalog,
      claudePricing: snap.pricing.claudePricing,
      modelMatch: snap.pricing.models,
      source: settings.pricingSource,
      priceEnabled: settings.sections.pricing ?? settings.pricingEnabled,
    };
  }
  return { kind: state.view };
}

async function dataProps($) {
  const info = await ensureDataInfo($);
  let web = null;
  try {
    web = await ensureWebInfo($);
  } catch {
    web = null;
  }
  return {
    kind: "data",
    dataSource: info.dataSource,
    settingsFile: info.settingsFile,
    importDir: info.importDir,
    lastExport: state.lastExport,
    lastError: state.lastError,
    web,
  };
}

async function ensureWebInfo($) {
  if (state.webInfo && Date.now() - state.webInfo.at < 5000) return state.webInfo.data;
  const result = await runCli($, ["--op", "web-status"], 15000);
  const data = {
    running: result.running === true,
    url: result.url || "",
    port: result.port || 0,
  };
  state.webInfo = { at: Date.now(), data };
  return data;
}

// ---- 搜索 / 详情 / 数据源 --------------------------------------------------

async function ensureSearch($) {
  const settings = await currentSettings($);
  const bounds = rangeBounds(settings);
  const query = state.query.trim();
  if (!query) return { sessions: [], total: 0, query: "" };
  const key = `${query}|${bounds.mode}|${bounds.fromMs}|${bounds.toMs}`;
  if (state.search && state.search.key === key && Date.now() - state.search.at < SNAPSHOT_TTL_MS) {
    return state.search.data;
  }
  const args = ["--op", "search", "--q", query];
  if (bounds.mode === "all") args.push("--all");
  else args.push("--range-json", JSON.stringify(settings.range));
  const result = await runCli($, args, 180000);
  const data = { sessions: result.sessions || [], total: result.total || 0, query };
  state.search = { key, at: Date.now(), data };
  return data;
}

async function ensureDetail($) {
  const settings = await currentSettings($);
  const bounds = rangeBounds(settings);
  const id = state.sessionId;
  if (!id) throw new Error("没有选中会话");
  const page = state.sessionPage;
  const key = `${id}|${bounds.mode}|${bounds.fromMs}|${bounds.toMs}|${page}`;
  if (state.detail && state.detail.key === key && Date.now() - state.detail.at < SNAPSHOT_TTL_MS) {
    return state.detail.data;
  }
  const args = [
    "--op", "session",
    "--id", id,
    "--page", String(page),
    "--pageSize", String(DETAIL_PAGE_SIZE),
  ];
  if (bounds.mode === "all") args.push("--all");
  else args.push("--range-json", JSON.stringify(settings.range));
  const result = await runCli($, args, 180000);
  state.detail = { key, at: Date.now(), data: result };
  return result;
}

async function ensureDataInfo($) {
  if (state.dataInfo && Date.now() - state.dataInfo.at < 5000) {
    return state.dataInfo.data;
  }
  try {
    const result = await runCli($, ["--op", "settings-get"], 20000);
    const data = {
      dataSource: result.dataSource,
      settingsFile: result.file,
      importDir: result.dataSource?.importDir || "",
    };
    state.dataInfo = { at: Date.now(), data };
    return data;
  } catch {
    const home = await homeDir($);
    const data = {
      dataSource: { active: "live", hasImported: false, importMeta: null },
      settingsFile: `${home}/.claud-ometer/settings.json`,
      importDir: `${home}/.claud-ometer/imported`,
    };
    state.dataInfo = { at: Date.now(), data };
    return data;
  }
}

// ---- 页面动作 -------------------------------------------------------------

const VIEWS = ["overview", "projects", "sessions", "desktop", "costs", "pricing", "data"];
const SOURCES = ["auto", "qwen", "deepseek", "zhipu", "moonshot", "doubao"];
const COST_MODES = ["api", "conservative", "subscription"];

async function handleAction($, data) {
  const settings = state.settings;
  const op = String(data.op || "");
  if (op === "refresh") {
    resetData();
    return;
  }
  if (op === "view") {
    if (VIEWS.includes(data.view)) {
      state.view = data.view;
      state.page = 1;
      state.projectId = "";
      state.sessionId = "";
    }
    return;
  }
  if (op === "back") {
    state.view = VIEWS.includes(state.backView) ? state.backView : "sessions";
    state.sessionId = "";
    state.detail = null;
    return;
  }
  if (op === "range") {
    applyRangePatch(settings, data.patch || {});
    await persistSettings($);
    resetData();
    return;
  }
  if (op === "preset") {
    applyPreset(settings, String(data.name || ""));
    await persistSettings($);
    resetData();
    return;
  }
  if (op === "costMode") {
    if (COST_MODES.includes(data.mode)) {
      settings.costMode = data.mode;
      await persistSettings($);
    }
    return;
  }
  if (op === "currency") {
    settings.currency = data.currency === "USD" ? "USD" : "CNY";
    await persistSettings($);
    return;
  }
  if (op === "pricingSource") {
    if (SOURCES.includes(data.source)) {
      settings.pricingSource = data.source;
      await persistSettings($);
      resetData();
    }
    return;
  }
  if (op === "pricing") {
    settings.pricingEnabled = data.enabled !== false;
    settings.sections = {};
    state.itemOverrides = {};
    await persistSettings($);
    return;
  }
  if (op === "sectionPricing") {
    const section = String(data.section || "");
    if (section) {
      settings.sections = { ...settings.sections, [section]: data.enabled !== false };
      for (const key of Object.keys(state.itemOverrides)) {
        if (key.startsWith(`${section}:`)) delete state.itemOverrides[key];
      }
      await persistSettings($);
    }
    return;
  }
  if (op === "itemPricing") {
    const key = String(data.key || "");
    if (key) state.itemOverrides[key] = data.enabled !== false;
    return;
  }
  if (op === "openSession") {
    const id = String(data.id || "");
    if (id) {
      if (state.view !== "session") state.backView = state.view;
      state.view = "session";
      state.sessionId = id;
      state.sessionPage = 1;
      state.detail = null;
    }
    return;
  }
  if (op === "sessionPage") {
    state.sessionPage = Math.max(1, Math.floor(Number(data.page) || 1));
    return;
  }
  if (op === "page") {
    state.page = Math.max(1, Math.floor(Number(data.page) || 1));
    return;
  }
  if (op === "projectPage") {
    state.projectPage = Math.max(1, Math.floor(Number(data.page) || 1));
    return;
  }
  if (op === "openProject") {
    if (data.id) {
      if (state.view !== "project") state.backView = state.view;
      state.view = "project";
      state.projectId = String(data.id);
      state.projectPage = 1;
    }
    return;
  }
  if (op === "search") {
    state.query = String(data.q || "").slice(0, 200);
    state.page = 1;
    state.view = "sessions";
    state.search = null;
    return;
  }
  if (op === "clearSearch") {
    state.query = "";
    state.search = null;
    state.page = 1;
    return;
  }
  if (op === "openWeb") {
    const web = await runCli($, ["--op", "web", "--open"], 90000);
    toast($, `已打开网页版：${web.url}`);
    return;
  }
  if (op === "stopWeb") {
    await runCli($, ["--op", "web-stop"], 30000);
    state.webInfo = null;
    toast($, "已停止网页服务");
    return;
  }
  if (op === "export") {
    const result = await runCli($, ["--op", "export"], 300000);
    state.lastExport = { path: result.path, files: result.files, bytes: result.bytes };
    toast($, `已导出 ${result.files} 个文件`);
    return;
  }
  if (op === "import") {
    const result = await runCli($, ["--op", "import", "--zip", String(data.path || "")], 300000);
    resetData();
    state.dataInfo = null;
    toast($, `已导入 ${result.meta.projectCount} 个项目、${result.meta.sessionCount} 个会话`);
    return;
  }
  if (op === "clearImport") {
    await runCli($, ["--op", "clear-import"], 30000);
    resetData();
    state.dataInfo = null;
    toast($, "已清除导入数据");
    return;
  }
  if (op === "switchSource") {
    const source = data.source === "imported" ? "imported" : "live";
    await runCli($, ["--op", "switch", "--source", source], 30000);
    resetData();
    state.dataInfo = null;
    toast($, source === "imported" ? "已切换到导入数据" : "已切换到实时数据");
    return;
  }
}

// ---- 状态更新与格式 -------------------------------------------------------

function applyRangePatch(settings, patch) {
  const range = settings.range;
  if (patch.mode === "all" || patch.mode === "hour" || patch.mode === "day") {
    range.mode = patch.mode;
  }
  if (patch.day && typeof patch.day === "object") {
    const day = range.day;
    if (typeof patch.day.dayFrom === "string") day.dayFrom = patch.day.dayFrom;
    if (typeof patch.day.dayTo === "string") day.dayTo = patch.day.dayTo;
    for (const key of ["startHour", "startMinute", "startSecond", "endHour", "endMinute", "endSecond"]) {
      if (patch.day[key] !== undefined) day[key] = Number(patch.day[key]);
    }
  }
  if (patch.hour && typeof patch.hour === "object") {
    const hour = range.hour;
    if (typeof patch.hour.date === "string") hour.date = patch.hour.date;
    for (const key of ["startHour", "endHour"]) {
      if (patch.hour[key] !== undefined) hour[key] = Number(patch.hour[key]);
    }
  }
  settings.range = normalizeSettings({ range }).range;
}

function applyPreset(settings, name) {
  const now = Date.now();
  const today = localDateKey(now);
  const dayKey = (offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() - offset);
    return localDateKey(d.getTime());
  };
  const range = settings.range;
  if (name === "all") {
    range.mode = "all";
    settings.range = normalizeSettings({ range }).range;
    return;
  }
  range.mode = "day";
  const day = range.day;
  if (name === "7d") day.dayFrom = dayKey(6);
  else if (name === "60d") day.dayFrom = dayKey(59);
  else if (name === "month") day.dayFrom = `${today.slice(0, 7)}-01`;
  else day.dayFrom = dayKey(29);
  day.dayTo = today;
  day.startHour = 0;
  day.startMinute = 0;
  day.startSecond = 0;
  day.endHour = 23;
  day.endMinute = 59;
  day.endSecond = 59;
  settings.range = normalizeSettings({ range }).range;
}

function resetData() {
  state.stats = null;
  state.statsError = null;
  state.search = null;
  state.detail = null;
  state.statsPending = null;
}

function toast($, message) {
  try {
    $.ui.toast(message);
  } catch {
    // 忽略 toast 失败
  }
}

function encodeDays(days) {
  return (days || []).map((d) => `${d.d},${d.m},${d.s},${d.t}`).join("\n");
}

function encodeCosts(dash) {
  const days = dash.days || [];
  const costs = dash.costDaily || { api: [], conservative: [], subscription: [] };
  const rows = [];
  for (let i = 0; i < days.length; i++) {
    rows.push(`${costs.api[i] || 0},${costs.conservative[i] || 0},${costs.subscription[i] || 0}`);
  }
  return rows.join("\n");
}

function trimSession(s) {
  return {
    id: s.id,
    pid: s.pid,
    title: s.title,
    proj: s.proj,
    src: s.src,
    sub: s.sub,
    ts: s.ts,
    dur: s.dur,
    msgs: s.msgs,
    tools: s.tools,
    tok: s.tok,
    cache: s.cache,
    costs: s.costs,
    models: s.models,
    branch: s.branch,
    comp: s.comp,
    ctoks: s.ctoks,
    range: s.range
      ? {
        tok: s.range.tok,
        cache: s.range.cache,
        msgs: s.range.msgs,
        tools: s.range.tools,
        startMs: s.range.startMs,
        endMs: s.range.endMs,
        costs: s.range.costs,
      }
      : null,
  };
}

function trimProject(p) {
  return {
    id: p.id,
    name: p.name,
    path: p.path,
    sessions: p.sessions,
    messages: p.messages,
    tokens: p.tokens,
    cache: p.cache,
    costs: p.costs,
    lastMs: p.lastMs,
    models: p.models,
  };
}

function addCosts(a, b) {
  return {
    api: (a?.api || 0) + (b?.api || 0),
    conservative: (a?.conservative || 0) + (b?.conservative || 0),
    subscription: (a?.subscription || 0) + (b?.subscription || 0),
  };
}

function mergeProjectLists(...lists) {
  const map = new Map();
  for (const list of lists) {
    for (const p of list || []) {
      const existing = map.get(p.id);
      if (!existing) {
        map.set(p.id, { ...p, costs: { ...p.costs }, models: [...p.models] });
        continue;
      }
      existing.sessions += p.sessions;
      existing.messages += p.messages;
      existing.tokens += p.tokens;
      existing.input += p.input;
      existing.output += p.output;
      existing.cache += p.cache;
      existing.costs = addCosts(existing.costs, p.costs);
      if (p.lastMs > existing.lastMs) existing.lastMs = p.lastMs;
      for (const m of p.models) if (!existing.models.includes(m)) existing.models.push(m);
    }
  }
  return [...map.values()].sort((a, b) => b.lastMs - a.lastMs);
}

function addSourceRows(a, b) {
  return {
    sessions: (a.sessions || 0) + (b.sessions || 0),
    messages: (a.messages || 0) + (b.messages || 0),
    tokens: (a.tokens || 0) + (b.tokens || 0),
    input: (a.input || 0) + (b.input || 0),
    output: (a.output || 0) + (b.output || 0),
    cache: (a.cache || 0) + (b.cache || 0),
    tools: (a.tools || 0) + (b.tools || 0),
    costs: addCosts(a.costs, b.costs),
  };
}
