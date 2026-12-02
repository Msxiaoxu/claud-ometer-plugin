// 开发自检（不进 hooks，不装到宿主）：node test/dev-check.mjs
// 1. 真数据跑 bin/scan-cli.mjs 的 stats / session / search / settings；
// 2. 用假的 $ 走一遍 hooks 注册 / 打开面板 / 渲染 / 各页面动作；
// 3. 用假的 surface 把 page.mjs 的七个页面 + 项目/会话详情各画一遍并做交互。
// 设置类动作写进临时 HOME，不会污染真实 ~/.claud-ometer。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "../hooks/claud-ometer.mjs";
import { Board } from "../hooks/page.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, "..");
let failures = 0;
const ok = (label, condition, extra = "") => {
  console.log(`${condition ? "PASS" : "FAIL"}  ${label}${extra ? "  [" + extra + "]" : ""}`);
  if (!condition) failures += 1;
};

function runCli(args, timeoutMs = 300000) {
  const stdout = execFileSync(process.execPath, [path.join(pluginRoot, "bin/scan-cli.mjs"), ...args], {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const text = String(stdout).trim();
  return JSON.parse(text.slice(text.indexOf("{")));
}

// ---- 1. CLI 扫描 ----------------------------------------------------------

const settingsInfo = runCli(["--op", "settings-get"], 20000);
ok("settings-get ok", settingsInfo.ok === true && Boolean(settingsInfo.settings), settingsInfo.file);
const range = settingsInfo.settings.range;
ok("settings default range is day mode", range.mode === "day" && /^\d{4}-\d{2}-\d{2}$/.test(range.day.dayTo), JSON.stringify(range.day));

const stats = runCli(["--op", "stats", "--range-json", JSON.stringify(range)]);
ok("stats ok", stats.ok === true);
const snap = stats.snapshot;
ok("snapshot totals", snap && typeof snap.dashboard?.totals?.tokens?.total === "number", `tokens=${snap?.dashboard?.totals?.tokens?.total}`);
ok("snapshot has sessions array", Array.isArray(snap.sessions) && snap.sessions.length > 0, `${snap.sessions.length} sessions`);
ok("snapshot has projects array", Array.isArray(snap.projects) && snap.projects.length > 0, `${snap.projects.length} projects`);
ok("snapshot has sources", Boolean(snap.sources && snap.sources["claude-code"]), Object.keys(snap.sources || {}).join(","));
ok("dashboard chart series", Array.isArray(snap.dashboard.days) && Array.isArray(snap.dashboard.dayTokens)
  && snap.dashboard.costDaily && Array.isArray(snap.dashboard.costDaily.api) && Array.isArray(snap.dashboard.monthly));
ok("pricing blocks", Boolean(snap.pricing)
  && Array.isArray(snap.pricing.compare)
  && Array.isArray(snap.pricing.claudePricing)
  && Array.isArray(snap.pricing.catalog)
  && Array.isArray(snap.pricing.models), `catalog=${snap.pricing?.catalog?.length}`);

const target = snap.sessions[0];
if (target) {
  const detail = runCli(["--op", "session", "--id", target.id, "--page", "1", "--pageSize", "10", "--range-json", JSON.stringify(range)]);
  ok("session detail ok", detail.ok === true && Array.isArray(detail.messages), `${detail.messages?.length ?? 0} messages`);
  const search = runCli(["--op", "search", "--q", "a", "--range-json", JSON.stringify(range)]);
  ok("search ok", search.ok === true && typeof search.total === "number", `total=${search.total}`);
}

const check = runCli(["--op", "check"], 20000);
ok("check ok", check.ok === true);

// 网页版（原应用 standalone）启动、健康检查与停止
const webStart = runCli(["--op", "web", "--port", "3150"], 60000);
ok("web starts", webStart.ok === true && webStart.port > 0, webStart.url || webStart.error);
if (webStart.ok) {
  const pageRes = await fetch(`http://127.0.0.1:${webStart.port}/overview`, { signal: AbortSignal.timeout(15000) });
  ok("web page 200", pageRes.status === 200, `status=${pageRes.status}`);
  const apiRes = await fetch(`http://127.0.0.1:${webStart.port}/api/stats`, { signal: AbortSignal.timeout(30000) });
  ok("web api 200", apiRes.status === 200, `status=${apiRes.status}`);
  const status = runCli(["--op", "web-status"], 20000);
  ok("web status running", status.ok === true && status.running === true);
  const stopped = runCli(["--op", "web-stop"], 20000);
  ok("web stops", stopped.ok === true && stopped.stopped === true);
  const after = runCli(["--op", "web-status"], 20000);
  ok("web status stopped", after.ok === true && after.running === false);
}

// ---- 2. hooks 流程（临时 HOME 隔离设置） ----------------------------------

const realHome = process.env.HOME || process.env.USERPROFILE || os.homedir();
const sandboxHome = fs.mkdtempSync(path.join(os.tmpdir(), "claud-ometer-check-"));
const realClaude = process.env.CLAUDE_CONFIG_DIR || path.join(realHome, ".claude");
process.env.HOME = sandboxHome;
process.env.USERPROFILE = sandboxHome;
if (fs.existsSync(realClaude)) process.env.CLAUDE_CONFIG_DIR = realClaude;

const handlers = [];
const on = (event, pattern, fn) => {
  if (typeof pattern === "function") {
    fn = pattern;
    pattern = null;
  }
  handlers.push({ event, pattern, fn });
  return { catch: () => undefined };
};

const opened = [];
const invalidated = [];
const registeredCommands = [];
const toasts = [];
let panePlaced = true;

const $ = {
  plugin: { root: pluginRoot, name: "claud-ometer" },
  process: {
    run: async (argv, init = {}) => {
      try {
        const stdout = execFileSync(argv[0], argv.slice(1), {
          encoding: "utf8",
          timeout: init.timeoutMs ?? 30000,
          maxBuffer: 128 * 1024 * 1024,
          env: process.env,
        });
        return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false };
      } catch (error) {
        return { exitCode: error.status ?? 1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") };
      }
    },
  },
  fs: {
    read: async (p, opts = {}) => {
      const buf = fs.readFileSync(p);
      return opts.as === "bytes" ? { base64: buf.toString("base64") } : buf.toString("utf8");
    },
    list: async (p) =>
      fs.readdirSync(p, { withFileTypes: true }).map((e) => {
        const st = (() => { try { return fs.statSync(path.join(p, e.name)); } catch { return null; } })();
        return { name: e.name, kind: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other", size: st?.size ?? 0, mtimeMs: st?.mtimeMs ?? 0, isLink: e.isSymbolicLink() };
      }),
    stat: async (p) => {
      const st = fs.statSync(p);
      return { kind: st.isFile() ? "file" : st.isDirectory() ? "dir" : "other", size: st.size, mtimeMs: st.mtimeMs, isLink: st.isSymbolicLink(), realPath: fs.realpathSync(p) };
    },
    exists: async (p) => fs.existsSync(p),
  },
  env: { get: async (name) => process.env[name] ?? null },
  command: {
    register: async (spec) => {
      registeredCommands.push(spec);
      return spec;
    },
  },
  ui: {
    open: async (spec) => {
      opened.push(spec);
      return { id: spec.id, isPlaced: panePlaced, title: spec.title };
    },
    toast: (text) => toasts.push(text),
    invalidate: (event) => invalidated.push(event),
    panes: async () => (panePlaced ? [{ id: "claud-ometer", isPlaced: true, isShown: true, isFocused: true }] : []),
    resolve: () => ({
      Box: (p) => ({ type: "Box", props: p }),
      Text: (p) => ({ type: "Text", props: p }),
      Client: (p) => ({ type: "Client", props: p }),
    }),
  },
};

register(on);
ok("registers 7 hooks", handlers.length === 7, handlers.map((h) => h.event).join(","));

const byEvent = (event, check) => handlers.find((h) => h.event === event && (!check || check(h.pattern)));
const next = async (e) => e;
const sessionHook = byEvent("session.start");
const commandHook = byEvent("command.run", (p) => p && p.command === "claud-ometer");
const panelHook = byEvent("command.run", (p) => p && p.command === "claud-ometer-panel");
const stopHook = byEvent("command.run", (p) => p && p.command === "claud-ometer-stop");
const renderHook = byEvent("ui.render", (p) => p && p.component === "Pane");
const messageHook = byEvent("ui.message");
const turnHook = byEvent("turn.complete");
ok("has all hooks", Boolean(sessionHook && commandHook && panelHook && stopHook && renderHook && messageHook && turnHook));

process.env.CLAUD_OMETER_NO_WEB = "1";

await sessionHook.fn($, {}, next);
ok("registered /claud-ometer", registeredCommands.some((c) => c.name === "claud-ometer" && c.immediate === true));

const commandResult = await commandHook.fn($, { command: "claud-ometer" }, next);
ok("command opens pane", opened.length > 0 && opened[0].id === "claud-ometer");
ok("command answers text", typeof commandResult?.text === "string" && commandResult.text.includes("已打开"), commandResult?.text);

const render = async () => {
  const tree = await renderHook.fn($, { component: "Pane", requestId: "claud-ometer" }, next);
  const client = tree?.props?.children?.find((child) => child?.type === "Client");
  return client?.props || null;
};
const act = async (data) => {
  await messageHook.fn($, { component: "Pane", instanceId: "claud-ometer", data }, next);
};

let client = await render();
ok("pane carries Client", Boolean(client) && client.module === "./page.mjs");
ok("Client props v2", Boolean(client?.props) && client.props.v === 2);
ok("overview props", client?.props?.view === "overview" && client.props.kind === "overview"
  && Boolean(client.props.settings?.rangeLabel) && Boolean(client.props.price), JSON.stringify(client?.props?.settings || {}).slice(0, 120));
const overviewProps = client.props;
ok("overview stats fields", Boolean(overviewProps.stats?.daysText !== undefined && Array.isArray(overviewProps.stats?.dayTokens)
  && typeof overviewProps.stats?.costText === "string" && Array.isArray(overviewProps.stats?.monthly)));

// ---- 3. 页面渲染 ----------------------------------------------------------

function makeSurface(state) {
  const keyHandlers = [];
  const posts = [];
  const surface = {
    elements: {
      Box: (p) => ({ type: "Box", props: p }),
      Text: (p) => ({ type: "Text", props: p }),
      Button: (p) => ({ type: "Button", props: p }),
      Input: (p) => ({ type: "Input", props: p }),
      Select: (p) => ({ type: "Select", props: p }),
    },
    columns: 120,
    rows: 44,
    state,
    setState(next) { this.state = next; },
    onKey(fn) { keyHandlers.push(fn); },
    onPointer() {},
    post(msg) { posts.push(msg); },
    every() { return () => {}; },
    __keys: keyHandlers,
    __posts: posts,
  };
  return surface;
}

function toLines(node, lines = []) {
  if (node === null || node === undefined || node === false) return lines;
  if (typeof node === "string" || typeof node === "number") {
    if (lines.length === 0) lines.push(String(node)); else lines[lines.length - 1] += String(node);
    return lines;
  }
  if (Array.isArray(node)) {
    for (const child of node) toLines(child, lines);
    return lines;
  }
  if (node.type === "Box") {
    lines.push("");
    for (const child of node.props?.children ?? []) toLines(child, lines);
    return lines;
  }
  if (node.type === "Text") {
    toLines(node.props?.children, lines);
    return lines;
  }
  if (node.type === "Button") {
    toLines(node.props?.label ?? "", lines);
    toLines(" ", lines);
    return lines;
  }
  if (node.type === "Input") {
    toLines(`[${node.props?.label || node.props?.key}: ${node.props?.value ?? ""}]`, lines);
    return lines;
  }
  if (node.type === "Select") {
    toLines(`<${(node.props?.options || []).map((o) => o.label || o.value).join("|")}>`, lines);
    return lines;
  }
  return lines;
}

function findButton(node, key) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, key);
      if (found) return found;
    }
    return null;
  }
  if (node.type === "Button" && node.props?.key === key) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findButton(child, key);
      if (found) return found;
    }
  }
  return null;
}

function findInput(node, key) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findInput(child, key);
      if (found) return found;
    }
    return null;
  }
  if (node.type === "Input" && node.props?.key === key) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findInput(child, key);
      if (found) return found;
    }
  }
  return null;
}

function findType(node, type) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findType(child, type);
      if (found) return found;
    }
    return null;
  }
  if (node.type === type) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findType(child, type);
      if (found) return found;
    }
  }
  return null;
}

const renderPage = (props, surface) => {
  const page = Board(props, surface);
  const lines = toLines(page, []).map((line) => line.trimEnd()).filter((line) => line !== "");
  return { page, lines, text: lines.join("\n") };
};

// 总览
{
  const surface = makeSurface({});
  const { page, lines, text } = renderPage(overviewProps, surface);
  ok("page overview renders", lines.length > 12, `${lines.length} lines`);
  for (const label of ["每日", "模型用量", "时段分布", "数据来源", "最近会话", "价格显示", "范围"]) {
    ok(`overview shows ${label}`, text.includes(label));
  }
  surface.__keys[0]({ key: "5" });
  ok("key 5 posts view costs", surface.__posts.some((m) => m.op === "view" && m.view === "costs"));
  findButton(page, "refresh")?.props?.onPress?.();
  ok("refresh button posts", surface.__posts.some((m) => m.op === "refresh"));
  findButton(page, "currency")?.props?.onPress?.();
  ok("currency button posts", surface.__posts.some((m) => m.op === "currency"));
  findButton(page, "metric-cost")?.props?.onPress?.();
  ok("metric switch stores state", surface.state.metric === "cost");
}

// 页面切换（真 hooks + 真数据），逐页渲染
const views = ["projects", "sessions", "desktop", "costs", "pricing", "data"];
const expectText = {
  projects: ["个项目", "会话"],
  sessions: ["搜索", "共"],
  desktop: ["连接器"],
  costs: ["API 等效", "月度支出", "Claude 官方价"],
  pricing: ["定价来源", "国产模型价目", "同用量换用"],
  data: ["导出 ZIP", "导入", "本地网页版"],
};
for (const view of views) {
  await act({ op: "view", view });
  client = await render();
  ok(`view ${view} props`, client?.props?.view === view, `kind=${client?.props?.kind}`);
  const surface = makeSurface({});
  const { lines, text } = renderPage(client.props, surface);
  ok(`page ${view} renders`, lines.length > 5, `${lines.length} lines`);
  for (const needle of expectText[view]) {
    ok(`${view} shows ${needle}`, text.includes(needle));
  }
  if (view === "overview") {
    console.log("\n---- 预览（总览）----");
    console.log(text.split("\n").slice(0, 16).join("\n"));
    console.log("----\n");
  }
}

// 项目详情
await act({ op: "view", view: "projects" });
client = await render();
const firstProject = client.props.projects?.[0];
ok("projects payload has rows", Boolean(firstProject), firstProject?.name);
if (firstProject) {
  {
    const surface = makeSurface({});
    const { page } = renderPage(client.props, surface);
    findButton(page, "row-price-projects-pr0")?.props?.onPress?.();
    ok("row price chip posts", surface.__posts.some((m) => m.op === "itemPricing"
      && m.key === "projects:project:" + firstProject.id), JSON.stringify(surface.__posts[0] || {}).slice(0, 120));
  }
  await act({ op: "itemPricing", key: "projects:project:" + firstProject.id, enabled: false });
  client = await render();
  {
    const { text } = renderPage(client.props, makeSurface({}));
    ok("row price hidden", text.includes("价✕"));
  }
  await act({ op: "itemPricing", key: "projects:project:" + firstProject.id, enabled: true });
  await act({ op: "openProject", id: firstProject.id });
  client = await render();
  ok("project detail props", client.props.view === "project" && Boolean(client.props.project), client.props.project?.name);
  const { lines, text } = renderPage(client.props, makeSurface({}));
  ok("project detail renders", lines.length > 6 && text.includes("工具调用"), `${lines.length} lines`);
  const surface = makeSurface({});
  const { page } = renderPage(client.props, surface);
  findButton(page, "back")?.props?.onPress?.();
  ok("back posts", surface.__posts.some((m) => m.op === "back"));
}

// 会话详情
await act({ op: "view", view: "sessions" });
client = await render();
const firstSession = (client.props.sessions || [])
  .slice()
  .sort((a, b) => (b.range?.msgs ?? b.msgs) - (a.range?.msgs ?? a.msgs))[0];
ok("sessions payload has rows", Boolean(firstSession), `${firstSession?.title || ""}`.slice(0, 30));
if (firstSession) {
  await act({ op: "openSession", id: firstSession.id });
  client = await render();
  ok("session detail props", client.props.view === "session" && Boolean(client.props.detail?.info), client.props.detailError || "");
  const { lines, text } = renderPage(client.props, makeSurface({}));
  ok("session detail renders", lines.length > 6 && text.includes("对话（第"), `${lines.length} lines`);
  const surface = makeSurface({});
  const { page } = renderPage(client.props, surface);
  findButton(page, "pg-sessionPage-next")?.props?.onPress?.();
  const multiPage = (client.props.detail?.pageCount || 1) > 1;
  ok("session pager posts", !multiPage || surface.__posts.some((m) => m.op === "sessionPage"), `pageCount=${client.props.detail?.pageCount}`);
}

// 搜索 / 分页 / 筛选 / 设置动作
await act({ op: "search", q: "a" });
client = await render();
ok("search props", client.props.kind === "sessions" && client.props.searched === true, `total=${client.props.total}`);
{
  const surface = makeSurface({});
  const { page } = renderPage(client.props, surface);
  findButton(page, "search-clear")?.props?.onPress?.();
  ok("clear search posts", surface.__posts.some((m) => m.op === "clearSearch"));
  const searchInput = findInput(page, "search");
  ok("search input exists", Boolean(searchInput));
  searchInput?.props?.onSubmit?.("OAuth");
  ok("search input submits", surface.__posts.some((m) => m.op === "search" && m.q === "OAuth"));
}
await act({ op: "clearSearch" });
client = await render();
{
  const surface = makeSurface({});
  const { page } = renderPage(client.props, surface);
  findButton(page, "pg-page-next")?.props?.onPress?.();
  ok("sessions pager posts", surface.__posts.some((m) => m.op === "page"));
  const dayFrom = findInput(page, "dayFrom");
  ok("day filter input exists", Boolean(dayFrom), dayFrom?.props?.value);
  dayFrom?.props?.onSubmit?.("2026-11-01");
  ok("range input posts", surface.__posts.some((m) => m.op === "range" && m.patch?.day?.dayFrom === "2026-11-01"));
  findButton(page, "preset-7d")?.props?.onPress?.();
  ok("preset posts", surface.__posts.some((m) => m.op === "preset" && m.name === "7d"));
  findButton(page, "rmode-hour")?.props?.onPress?.();
  ok("range mode posts", surface.__posts.some((m) => m.op === "range" && m.patch?.mode === "hour"));
}

// 价格显示开关
await act({ op: "pricing", enabled: true });
await act({ op: "sectionPricing", section: "overview", enabled: false });
await act({ op: "itemPricing", key: "overview:totalCost", enabled: false });
await act({ op: "view", view: "overview" });
client = await render();
ok("price overrides reflected", client.props.price?.sections?.overview === false
  && client.props.price?.items?.["overview:totalCost"] === false, JSON.stringify(client.props.price).slice(0, 160));
{
  const surface = makeSurface({});
  const { page, text } = renderPage(client.props, surface);
  ok("overview cost hidden", text.includes("价格已隐藏"));
  findButton(page, "price-costs")?.props?.onPress?.();
  ok("price section button posts", surface.__posts.some((m) => m.op === "sectionPricing" && m.section === "costs"));
}
await act({ op: "pricing", enabled: true });
await act({ op: "sectionPricing", section: "overview", enabled: true });
await act({ op: "itemPricing", key: "overview:totalCost", enabled: true });

// 计费口径 / 币种 / 定价来源
await act({ op: "costMode", mode: "subscription" });
client = await render();
ok("cost mode applied", client.props.settings?.costMode === "subscription");
await act({ op: "currency", currency: "USD" });
client = await render();
ok("currency applied", client.props.settings?.currency === "USD");
const moneyText = (() => {
  const { text } = renderPage(client.props, makeSurface({}));
  return text;
})();
ok("USD symbol shown", moneyText.includes("$"));
await act({ op: "currency", currency: "CNY" });
await act({ op: "costMode", mode: "api" });

await act({ op: "view", view: "pricing" });
client = await render();
{
  const surface = makeSurface({});
  const { page } = renderPage(client.props, surface);
  const select = findType(page, "Select");
  ok("pricing source select exists", Boolean(select), (select?.props?.options || []).length + " options");
  select?.props?.onSelect?.("qwen");
  ok("pricing source select posts", surface.__posts.some((m) => m.op === "pricingSource" && m.source === "qwen"));
}

// 数据页动作（导出/导入按钮只测接线，不真的执行）
await act({ op: "view", view: "data" });
client = await render();
{
  const surface = makeSurface({});
  const { page, text } = renderPage(client.props, surface);
  ok("data page shows settings path", text.includes("设置文件"), client.props.settingsFile);
  findButton(page, "switchSource-live")?.props?.onPress?.();
  findButton(page, "use-live")?.props?.onPress?.();
  ok("switch live posts", surface.__posts.some((m) => m.op === "switchSource" && m.source === "live"));
  findButton(page, "clear-import")?.props?.onPress?.();
  ok("clear-import asks confirmation first", surface.state.confirmClear === true
    && !surface.__posts.some((m) => m.op === "clearImport"));
}

// 自动刷新
await act({ op: "refresh" });
client = await render();
await turnHook.fn($, {}, next);
ok("turn.complete ran", true);

fs.rmSync(sandboxHome, { recursive: true, force: true });

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
