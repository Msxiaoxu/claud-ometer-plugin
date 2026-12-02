// Claud-ometer 的 node 侧数据命令：统计、会话详情、搜索、导入导出、设置。
// hooks 模块通过 $.process.run 调用；也可手动运行：
//   node bin/scan-cli.mjs --op stats --range-json '{"mode":"day",...}'
//   node bin/scan-cli.mjs --op stats --all
// 输出一行 JSON（stdout），错误走 {ok:false,error}。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  parseTranscript,
  readMessages,
  textMatchesQuery,
  rawPrefilter,
  normalizeSettings,
  rangeBounds,
  localDateKey,
  createAgg,
  addParsed,
  finalizeStats,
  NODE_FILE_BYTE_LIMIT,
  COWORK_PROJECT_ID,
  COWORK_PROJECT_NAME,
} from "../hooks/scan.mjs";
import { setActivePricingSource, modelDisplayName } from "../hooks/pricing.mjs";

const HOME = os.homedir();
const SETTINGS_DIR = path.join(HOME, ".claud-ometer");
const SETTINGS_FILE = path.join(SETTINGS_DIR, "settings.json");
const IMPORT_DIR = path.join(SETTINGS_DIR, "imported");
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(PLUGIN_ROOT, "webapp");
const WEB_STATE = path.join(SETTINGS_DIR, "web.json");
const WEB_BASE_PORT = 3217;

function argOf(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : "";
}

function parseArgs(argv) {
  return {
    op: argOf(argv, "--op") || "stats",
    rangeJson: argOf(argv, "--range-json"),
    all: argv.includes("--all"),
    id: argOf(argv, "--id"),
    q: argOf(argv, "--q"),
    zip: argOf(argv, "--zip"),
    source: argOf(argv, "--source"),
    json: argOf(argv, "--json"),
    page: Math.max(1, Number(argOf(argv, "--page")) || 1),
    pageSize: Math.max(1, Math.min(200, Number(argOf(argv, "--pageSize")) || 30)),
    port: Math.max(1, Number(argOf(argv, "--port")) || 0),
    open: argv.includes("--open"),
  };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function loadSettings() {
  return normalizeSettings(readJsonFile(SETTINGS_FILE));
}

function saveSettings(settings) {
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), "utf8");
}

function dataSourceInfo() {
  const metaPath = path.join(IMPORT_DIR, "meta.json");
  const flag = path.join(IMPORT_DIR, ".use-imported");
  const hasImported = fs.existsSync(metaPath);
  const active = hasImported && fs.existsSync(flag) ? "imported" : "live";
  return {
    active,
    hasImported,
    importMeta: hasImported ? readJsonFile(metaPath) : null,
    importDir: IMPORT_DIR,
    settingsFile: SETTINGS_FILE,
  };
}

function liveClaudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude");
}

function activeClaudeDir(info) {
  if (info.active === "imported") return path.join(IMPORT_DIR, "claude-data");
  return liveClaudeDir();
}

function desktopDir() {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(HOME, "AppData", "Roaming"), "Claude");
  }
  if (process.platform === "darwin") return path.join(HOME, "Library", "Application Support", "Claude");
  return path.join(HOME, ".config", "Claude");
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

function walkFiles(dir, base = dir, skipMemory = false) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipMemory && entry.name === "memory") continue;
      out.push(...walkFiles(full, base, skipMemory));
    } else if (entry.isFile()) {
      out.push({ full, rel: path.relative(base, full) });
    }
  }
  return out;
}

function isSubagentFile(filePath) {
  return /[\\/]subagents[\\/][^\/]+\.jsonl$/i.test(filePath);
}

function parentFileOf(filePath) {
  const m = filePath.match(/^(.*)[\\/]([^\/]+)[\\/]subagents[\\/][^\/]+\.jsonl$/i);
  return m ? path.join(m[1], `${m[2]}.jsonl`) : "";
}

function baseName(p) {
  const parts = String(p).replace(/[\\/]+$/, "").split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(p);
}

function projectFolderName(fullPath) {
  const cleaned = String(fullPath).replace(/[\\/]+$/, "");
  const worktree = cleaned.match(/^(.*)[\\/]\.claude[\\/]worktrees[\\/][^\/]+$/i);
  if (worktree) return baseName(worktree[1]);
  return baseName(cleaned);
}

function decodeProjectId(id) {
  return String(id).replace(/^-/, "/").replace(/-/g, "/");
}

function readText(filePath, maxBytes) {
  try {
    const st = fs.statSync(filePath);
    if (st.size > maxBytes) return { text: "", size: st.size, skipped: true, mtimeMs: st.mtimeMs };
    return { text: fs.readFileSync(filePath, "utf8"), size: st.size, skipped: false, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

// ---- Cowork / 桌面版 / 项目引用 -------------------------------------------

function discoverCowork() {
  const root = path.join(desktopDir(), "local-agent-mode-sessions");
  const found = [];
  for (const account of listDirs(root)) {
    for (const org of listDirs(path.join(root, account))) {
      const orgDir = path.join(root, account, org);
      for (const name of listDirs(orgDir)) {
        if (!name.startsWith("local_")) continue;
        const sessionDir = path.join(orgDir, name);
        const auditPath = path.join(sessionDir, "audit.jsonl");
        let st;
        try {
          st = fs.statSync(auditPath);
        } catch {
          continue;
        }
        if (!st.size) continue;
        const metaPath = path.join(orgDir, `${name}.json`);
        let transcriptPath = auditPath;
        const cliSessionId = readJsonFile(metaPath)?.cliSessionId || "";
        if (cliSessionId) {
          const projectsDir = path.join(sessionDir, ".claude", "projects");
          for (const cwdDir of listDirs(projectsDir)) {
            const candidate = path.join(projectsDir, cwdDir, `${cliSessionId}.jsonl`);
            try {
              if (fs.statSync(candidate).size > 0) {
                transcriptPath = candidate;
                break;
              }
            } catch {
              // 不在这个目录
            }
          }
        }
        let tst;
        try {
          tst = fs.statSync(transcriptPath);
        } catch {
          continue;
        }
        found.push({
          id: name.slice("local_".length),
          transcriptPath,
          metaPath,
          mtimeMs: tst.mtimeMs,
          size: tst.size,
        });
      }
    }
  }
  return found;
}

function coworkTitle(metaPath) {
  const meta = readJsonFile(metaPath) || {};
  const title = meta.title || meta.initialMessage || "";
  return title.length > 120 ? title.slice(0, 117) + "..." : title;
}

function readConnectors(dir) {
  const config = readJsonFile(path.join(dir, "claude_desktop_config.json"));
  const installs = readJsonFile(path.join(dir, "extensions-installations.json"));
  return {
    mcpServers: Object.keys(config?.mcpServers || {}).sort(),
    extensions: Object.entries(installs?.extensions || {})
      .map(([id, ext]) => ext?.manifest?.display_name || ext?.manifest?.name || id)
      .sort(),
  };
}

/** 收集时间范围内可能要读的转录文件（项目 + Cowork）。 */
function buildRefs(claudeDir, bounds, isAll) {
  const refs = [];
  const projectsDir = path.join(claudeDir, "projects");
  for (const pid of listDirs(projectsDir)) {
    const projectDir = path.join(projectsDir, pid);
    const files = walkFiles(projectDir).filter((f) => f.rel.endsWith(".jsonl"));
    if (files.length === 0) continue;
    files.sort((a, b) => Number(isSubagentFile(a.full)) - Number(isSubagentFile(b.full)));
    for (const f of files) {
      let st;
      try {
        st = fs.statSync(f.full);
      } catch {
        continue;
      }
      if (!isAll && st.mtimeMs < bounds.fromMs) continue;
      refs.push({
        filePath: f.full,
        pid,
        cowork: false,
        mtimeMs: st.mtimeMs,
        size: st.size,
        isSub: isSubagentFile(f.full),
        parentPath: isSubagentFile(f.full) ? parentFileOf(f.full) : "",
      });
    }
  }
  const live = dataSourceInfo().active === "live";
  if (live) {
    const root = path.join(desktopDir(), "local-agent-mode-sessions");
    if (fs.existsSync(root)) {
      for (const c of discoverCowork()) {
        if (!isAll && c.mtimeMs < bounds.fromMs) continue;
        refs.push({
          filePath: c.transcriptPath,
          pid: COWORK_PROJECT_ID,
          cowork: true,
          coworkId: c.id,
          coworkTitle: coworkTitle(c.metaPath),
          mtimeMs: c.mtimeMs,
          size: c.size,
          isSub: false,
          parentPath: "",
        });
      }
    }
  }
  return refs;
}

/** 项目显示名/路径：取转录里的 cwd（worktree 归到真实项目目录）。 */
function resolveProjectMeta(parsedList) {
  const metas = new Map();
  for (const item of parsedList) {
    if (!item) continue;
    const { ref, parsed } = item;
    let meta = metas.get(ref.pid);
    if (!meta) {
      meta = { cwd: "", fullPath: "", name: COWORK_PROJECT_NAME, path: "" };
      metas.set(ref.pid, meta);
    }
    if (!meta.cwd && parsed.whole.cwd) meta.cwd = parsed.whole.cwd;
  }
  for (const [pid, meta] of metas) {
    if (meta.cwd) {
      meta.fullPath = meta.cwd;
      meta.name = projectFolderName(meta.cwd);
    } else {
      meta.fullPath = decodeProjectId(pid);
      meta.name = pid === COWORK_PROJECT_ID ? COWORK_PROJECT_NAME : baseName(meta.fullPath) || pid;
    }
    meta.path = pid === COWORK_PROJECT_ID
      ? path.join(desktopDir(), "local-agent-mode-sessions")
      : meta.fullPath;
  }
  return metas;
}

// ---- 统计 ----------------------------------------------------------------

function parseRefs(refs, opts) {
  const parsedList = [];
  const counters = { skipped: 0, errored: 0 };
  for (const ref of refs) {
    const file = readText(ref.filePath, NODE_FILE_BYTE_LIMIT);
    if (!file) {
      counters.errored += 1;
      continue;
    }
    if (file.skipped) {
      counters.skipped += 1;
      continue;
    }
    let parsed;
    try {
      parsed = parseTranscript(file.text, { range: opts.range, suppSkip: opts.suppSkip });
    } catch {
      counters.errored += 1;
      continue;
    }
    parsedList.push({ ref, parsed, mtimeMs: file.mtimeMs || ref.mtimeMs });
  }
  return { parsedList, counters };
}

function titlesOf(parsedList) {
  const titles = new Map();
  for (const item of parsedList) {
    if (item.ref.isSub) continue;
    const title = item.parsed.whole.customTitle || item.parsed.whole.slug || "";
    if (title) titles.set(item.ref.filePath, title);
  }
  return titles;
}

function metaFor(item, projectMetas, titles) {
  const { ref, parsed, mtimeMs } = item;
  const pm = projectMetas.get(ref.pid) || { name: "", path: "", fullPath: "" };
  let title = ref.cowork ? ref.coworkTitle || "" : "";
  if (ref.isSub) {
    const parentTitle = titles.get(ref.parentPath) || "";
    if (parentTitle) title = `${parentTitle}（子代理）`;
  }
  const id = ref.cowork
    ? ref.coworkId
    : path.basename(ref.filePath, ".jsonl");
  return {
    id,
    projectId: ref.pid,
    projectName: pm.name,
    projectPath: pm.path,
    cowork: ref.cowork === true,
    title,
    isSub: ref.isSub === true,
    mtimeMs,
  };
}

function desktopPayload(info) {
  const dir = desktopDir();
  const available = info.active === "live" && fs.existsSync(dir);
  const connectors = available ? readConnectors(dir) : { mcpServers: [], extensions: [] };
  return { available, dataDir: dir, ...connectors };
}

function resolveMode(args, settings) {
  const rangeObj = args.rangeJson ? safeParse(args.rangeJson) : null;
  const cfg = rangeObj ? normalizeSettings({ ...settings, range: rangeObj }) : settings;
  const bounds = rangeBounds(cfg);
  const isAll = args.all || bounds.mode === "all";
  return { bounds, isAll, range: isAll ? null : { fromMs: bounds.fromMs, toMs: bounds.toMs } };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function opStats(args) {
  const settings = loadSettings();
  setActivePricingSource(settings.pricingSource);
  const info = dataSourceInfo();
  const claudeDir = activeClaudeDir(info);
  const { bounds, isAll, range } = resolveMode(args, settings);
  const cache = isAll ? readJsonFile(path.join(claudeDir, "stats-cache.json")) : null;
  const suppSkip = isAll ? cache?.lastComputedDate || "" : null;
  const refs = buildRefs(claudeDir, bounds, isAll);
  const agg = createAgg();
  agg.files.total = refs.length;
  const { parsedList, counters } = parseRefs(refs, { range, suppSkip });
  agg.files.skipped = counters.skipped;
  agg.files.errored = counters.errored;

  const projectMetas = resolveProjectMeta(parsedList);
  const titles = titlesOf(parsedList);
  for (const item of parsedList) {
    addParsed(agg, metaFor(item, projectMetas, titles), item.parsed, { mode: isAll ? "all" : "range" });
  }

  const snapshot = finalizeStats(agg, {
    mode: isAll ? "all" : "range",
    range: isAll
      ? { label: "全部时间", isFiltered: false, fromMs: 0, toMs: 0 }
      : {
        label: bounds.label,
        isFiltered: bounds.isFiltered,
        fromMs: bounds.fromMs,
        toMs: bounds.toMs,
      },
    cache,
    dataSource: {
      active: info.active,
      hasImported: info.hasImported,
      importMeta: info.importMeta,
      importDir: info.importDir,
      settingsFile: info.settingsFile,
      claudeDir,
    },
    desktop: desktopPayload(info),
    totalFiles: refs.length,
  });
  return { ok: true, kind: "stats", snapshot };
}

function opSearch(args) {
  const settings = loadSettings();
  setActivePricingSource(settings.pricingSource);
  const info = dataSourceInfo();
  const claudeDir = activeClaudeDir(info);
  const { bounds, isAll, range } = resolveMode(args, settings);
  const query = String(args.q || "").trim();
  if (!query) return { ok: true, kind: "search", sessions: [], total: 0, query };
  const lower = query.toLowerCase();
  const prefilter = rawPrefilter(query);
  const refs = buildRefs(claudeDir, bounds, isAll).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const hits = [];
  for (const ref of refs) {
    if (hits.length >= 100) break;
    const file = readText(ref.filePath, NODE_FILE_BYTE_LIMIT);
    if (!file || file.skipped) continue;
    if (prefilter && !prefilter.test(file.text)) continue;
    const titleHit = ref.cowork && String(ref.coworkTitle || "").toLowerCase().includes(lower);
    if (!titleHit && !textMatchesQuery(file.text, lower)) continue;
    let parsed;
    try {
      parsed = parseTranscript(file.text, { range, suppSkip: null });
    } catch {
      continue;
    }
    hits.push({ ref, parsed, mtimeMs: file.mtimeMs || ref.mtimeMs });
  }
  const agg = createAgg();
  agg.files.total = refs.length;
  const projectMetas = resolveProjectMeta(hits);
  const titles = titlesOf(hits);
  for (const item of hits) {
    addParsed(agg, metaFor(item, projectMetas, titles), item.parsed, { mode: isAll ? "all" : "range" });
  }
  const sessions = [...agg.sessions].sort((a, b) => b.ts - a.ts);
  return { ok: true, kind: "search", sessions, total: sessions.length, query };
}

// ---- 会话详情 -------------------------------------------------------------

function findSessionRef(id, claudeDir, info) {
  if (info.active === "live") {
    for (const c of discoverCowork()) {
      if (c.id === id) {
        return {
          filePath: c.transcriptPath,
          pid: COWORK_PROJECT_ID,
          cowork: true,
          coworkId: c.id,
          coworkTitle: coworkTitle(c.metaPath),
          isSub: false,
        };
      }
    }
  }
  const projectsDir = path.join(claudeDir, "projects");
  for (const pid of listDirs(projectsDir)) {
    const projectDir = path.join(projectsDir, pid);
    for (const f of walkFiles(projectDir)) {
      if (!f.rel.endsWith(".jsonl")) continue;
      if (path.basename(f.full, ".jsonl") === id) {
        return { filePath: f.full, pid, cowork: false, isSub: false };
      }
    }
  }
  return null;
}

function topToolsOf(map, limit) {
  return Object.entries(map || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function familiesOf(modelKeys) {
  const out = [];
  for (const raw of modelKeys) {
    const name = modelDisplayName(raw);
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

function opSession(args) {
  const settings = loadSettings();
  setActivePricingSource(settings.pricingSource);
  const info = dataSourceInfo();
  const claudeDir = activeClaudeDir(info);
  const { isAll, range } = resolveMode(args, settings);
  const ref = findSessionRef(args.id, claudeDir, info);
  if (!ref) return { ok: false, error: "未找到该会话" };
  const file = readText(ref.filePath, NODE_FILE_BYTE_LIMIT);
  if (!file || file.skipped) return { ok: false, error: "会话文件读取失败" };
  const parsed = parseTranscript(file.text, { range, suppSkip: null });
  const w = parsed.whole;
  const r = parsed.ranged;
  const filtered = range !== null;
  const useRange = filtered && r && r.counted;
  const cwd = w.cwd || "";
  const proj = cwd ? projectFolderName(cwd) : baseName(decodeProjectId(ref.pid));
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const tokens = useRange ? r.tokens : w.tokens;
  const costs = useRange ? r.costs : w.costs;
  const modelKeys = useRange
    ? Object.keys(r.modelUsage || {})
    : Object.keys(w.modelTokens || {});
  const inRange = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) && t >= range.fromMs && t <= range.toMs;
  };
  const sessionInfo = {
    id: ref.cowork ? ref.coworkId : path.basename(ref.filePath, ".jsonl"),
    pid: ref.pid,
    proj,
    title: ref.cowork ? ref.coworkTitle || "" : w.customTitle || w.slug || "",
    src: ref.cowork ? "cowork" : /desktop/i.test(w.entrypoint) ? "claude-desktop" : "claude-code",
    sub: ref.isSub === true,
    ts: useRange ? r.startMs : w.firstMs,
    dur: useRange ? Math.max(0, r.endMs - r.startMs) : Math.max(0, w.lastMs - w.firstMs),
    msgs: useRange ? r.messages : w.users + w.assistants,
    users: useRange ? r.userMessages : w.users,
    assistants: useRange ? r.assistantMessages : w.assistants,
    tools: useRange ? r.toolCalls : w.tools,
    tok: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite,
    cache: tokens.cacheRead + tokens.cacheWrite,
    costs,
    models: useRange ? familiesOf(modelKeys) : familiesOf(modelKeys),
    branch: w.gitBranch,
    comp: w.compactions + w.microcompactions,
    ctoks: w.tokensSaved,
    tt: topToolsOf(w.toolsUsed, 10),
    rt: useRange ? topToolsOf(r.toolsUsed, 10) : null,
    io: { ...tokens },
    entrypoint: w.entrypoint,
    version: w.version,
    cwd,
    compaction: {
      compactions: w.compactions,
      microcompactions: w.microcompactions,
      tokensSaved: w.tokensSaved,
      ts: filtered ? w.compactionTs.filter(inRange) : w.compactionTs,
    },
    range: null,
  };

  const allMessages = readMessages(file.text, filtered ? range : null);
  const pageSize = args.pageSize;
  const pageCount = Math.max(1, Math.ceil(allMessages.length / pageSize));
  const page = Math.min(Math.max(1, args.page), pageCount);
  const messages = allMessages.slice((page - 1) * pageSize, page * pageSize);
  return {
    ok: true,
    kind: "session",
    info: sessionInfo,
    messages,
    page,
    pageCount,
    pageSize,
    messageTotal: allMessages.length,
  };
}

// ---- ZIP 读写（免依赖） ---------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, day };
}

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, day } = dosDateTime(new Date());
  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP 文件");
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIP 目录损坏");
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const csize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOff = buffer.readUInt32LE(p + 42);
    const name = buffer.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x0001) continue;
    const lnameLen = buffer.readUInt16LE(localOff + 26);
    const lextraLen = buffer.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lnameLen + lextraLen;
    const raw = buffer.subarray(start, start + csize);
    let data;
    if (method === 8) data = zlib.inflateRawSync(raw);
    else if (method === 0) data = Buffer.from(raw);
    else continue;
    out.push({ name, data });
  }
  return out;
}

// ---- 导出 / 导入 ----------------------------------------------------------

const SEP = String.fromCharCode(92);
function toSlash(p) {
  return String(p).split(SEP).join("/");
}

function collectExportEntries() {
  const root = liveClaudeDir();
  const entries = [];
  const addFile = (abs, name) => {
    try {
      entries.push({ name, data: fs.readFileSync(abs) });
    } catch {
      // 不存在或不可读就跳过
    }
  };
  addFile(path.join(root, "stats-cache.json"), "claude-data/stats-cache.json");
  addFile(path.join(root, "history.jsonl"), "claude-data/history.jsonl");
  addFile(path.join(root, "settings.json"), "claude-data/settings.json");
  const projectsDir = path.join(root, "projects");
  for (const pid of listDirs(projectsDir)) {
    const projectDir = path.join(projectsDir, pid);
    for (const f of walkFiles(projectDir, projectDir, true)) {
      if (!f.rel.endsWith(".jsonl")) continue;
      addFile(f.full, `claude-data/projects/${pid}/${toSlash(f.rel)}`);
    }
    const memoryDir = path.join(projectDir, "memory");
    if (fs.existsSync(memoryDir)) {
      for (const f of walkFiles(memoryDir, memoryDir, false)) {
        addFile(f.full, `claude-data/projects/${pid}/memory/${toSlash(f.rel)}`);
      }
    }
  }
  for (const dirName of ["plans", "todos"]) {
    const dir = path.join(root, dirName);
    if (fs.existsSync(dir)) {
      for (const f of walkFiles(dir, dir, false)) {
        addFile(f.full, `claude-data/${dirName}/${toSlash(f.rel)}`);
      }
    }
  }
  entries.push({
    name: "claude-data/export-meta.json",
    data: Buffer.from(JSON.stringify({
      exportedAt: new Date().toISOString(),
      exportedFrom: os.hostname(),
      claudeVersion: "unknown",
      platform: process.platform,
    }, null, 2)),
  });
  return entries;
}

function downloadsDir() {
  const candidate = path.join(HOME, "Downloads");
  return fs.existsSync(candidate) ? candidate : HOME;
}

function opExport() {
  const entries = collectExportEntries();
  if (entries.length === 0) return { ok: false, error: "未找到可导出的 Claude 数据（~/.claude）" };
  const buffer = makeZip(entries);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const target = path.join(downloadsDir(), `claude-code-data-${stamp}.zip`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  return { ok: true, kind: "export", path: target, files: entries.length, bytes: buffer.length };
}

function safeImportName(name) {
  const value = String(name).split(SEP).join("/");
  if (!value.startsWith("claude-data/")) return "";
  const parts = value.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return "";
  }
  if (/^[A-Za-z]:/.test(value) || value.startsWith("/")) return "";
  return value;
}

function opImport(args) {
  const zipPath = String(args.zip || "");
  if (!zipPath) return { ok: false, error: "未提供 ZIP 路径" };
  const buffer = fs.readFileSync(zipPath);
  const files = readZip(buffer);
  if (!files.some((f) => safeImportName(f.name))) {
    return { ok: false, error: "压缩包无效：缺少 claude-data/ 目录" };
  }
  fs.rmSync(IMPORT_DIR, { recursive: true, force: true });
  fs.mkdirSync(IMPORT_DIR, { recursive: true });
  let fileCount = 0;
  let totalSize = 0;
  for (const f of files) {
    const rel = safeImportName(f.name);
    if (!rel) continue;
    const target = path.join(IMPORT_DIR, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.data);
    fileCount += 1;
    totalSize += f.data.length;
  }
  let exportMeta = { exportedAt: "unknown", exportedFrom: "unknown" };
  const metaPath = path.join(IMPORT_DIR, "claude-data", "export-meta.json");
  const readMeta = readJsonFile(metaPath);
  if (readMeta) exportMeta = { ...exportMeta, ...readMeta };
  const projectsDir = path.join(IMPORT_DIR, "claude-data", "projects");
  let projectCount = 0;
  let sessionCount = 0;
  for (const pid of listDirs(projectsDir)) {
    projectCount += 1;
    try {
      sessionCount += fs.readdirSync(path.join(projectsDir, pid)).filter((n) => n.endsWith(".jsonl")).length;
    } catch {
      // 忽略
    }
  }
  const importMeta = {
    importedAt: new Date().toISOString(),
    exportedAt: exportMeta.exportedAt,
    exportedFrom: exportMeta.exportedFrom,
    projectCount,
    sessionCount,
    fileCount,
    totalSize,
  };
  fs.writeFileSync(path.join(IMPORT_DIR, "meta.json"), JSON.stringify(importMeta, null, 2));
  fs.writeFileSync(path.join(IMPORT_DIR, ".use-imported"), "1");
  return { ok: true, kind: "import", meta: importMeta, dataSource: dataSourceInfo() };
}

function opClearImport() {
  fs.rmSync(IMPORT_DIR, { recursive: true, force: true });
  return { ok: true, kind: "clear-import", dataSource: dataSourceInfo() };
}

function opSwitch(args) {
  if (args.source === "imported") {
    if (!fs.existsSync(path.join(IMPORT_DIR, "meta.json"))) {
      return { ok: false, error: "还没有导入过数据" };
    }
    fs.mkdirSync(IMPORT_DIR, { recursive: true });
    fs.writeFileSync(path.join(IMPORT_DIR, ".use-imported"), "1");
  } else {
    try {
      fs.rmSync(path.join(IMPORT_DIR, ".use-imported"), { force: true });
    } catch {
      // 没有就没有
    }
  }
  return { ok: true, kind: "switch", dataSource: dataSourceInfo() };
}

// ---- 设置 -----------------------------------------------------------------

function opSettingsGet() {
  return {
    ok: true,
    kind: "settings",
    settings: loadSettings(),
    file: SETTINGS_FILE,
    dataSource: dataSourceInfo(),
  };
}

function opSettingsSet(args) {
  const partial = safeParse(args.json);
  if (!partial || typeof partial !== "object") return { ok: false, error: "设置 JSON 无效" };
  const base = loadSettings();
  const merged = { ...base, ...partial };
  if (partial.range) {
    merged.range = {
      ...base.range,
      ...partial.range,
      day: { ...base.range.day, ...(partial.range.day || {}) },
      hour: { ...base.range.hour, ...(partial.range.hour || {}) },
    };
  }
  if (partial.sections) merged.sections = { ...base.sections, ...partial.sections };
  const settings = normalizeSettings(merged);
  saveSettings(settings);
  return { ok: true, kind: "settings", settings };
}

// ---- 本地网页版（webapp = 原 Claud-ometer 网页应用的 standalone 构建） ----

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function webUrl(port) {
  return `http://127.0.0.1:${port}/overview`;
}

async function isWebHealthy(port) {
  if (!port) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`http://127.0.0.1:${port}/overview`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

function findFreePort(start, end) {
  return new Promise((resolve) => {
    const tryPort = (port) => {
      if (port > end) {
        resolve(0);
        return;
      }
      const server = net.createServer();
      server.once("error", () => tryPort(port + 1));
      server.once("listening", () => server.close(() => resolve(port)));
      server.listen(port, "127.0.0.1");
    };
    tryPort(start);
  });
}

function openBrowser(url) {
  const platform = process.platform;
  let cmd = "xdg-open";
  let args = [url];
  if (platform === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else if (platform === "darwin") {
    cmd = "open";
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function readWebState() {
  return readJsonFile(WEB_STATE);
}

async function opWeb(args) {
  const state = readWebState();
  if (state && Number(state.port) > 0 && (await isWebHealthy(Number(state.port)))) {
    if (args.open) openBrowser(webUrl(Number(state.port)));
    return {
      ok: true,
      kind: "web",
      url: webUrl(Number(state.port)),
      port: Number(state.port),
      pid: Number(state.pid) || 0,
      started: false,
    };
  }
  if (!fs.existsSync(path.join(WEB_DIR, "server.js"))) {
    return { ok: false, error: "缺少 webapp 构建产物（webapp/server.js）" };
  }
  const base = args.port || WEB_BASE_PORT;
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await findFreePort(base + attempt * 2, base + attempt * 2 + 1);
    if (!port) break;
    let child;
    try {
      child = spawn(process.execPath, [path.join(WEB_DIR, "server.js")], {
        cwd: WEB_DIR,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, NODE_ENV: "production", PORT: String(port), HOSTNAME: "127.0.0.1" },
      });
      child.unref();
    } catch {
      continue;
    }
    fs.mkdirSync(SETTINGS_DIR, { recursive: true });
    fs.writeFileSync(WEB_STATE, JSON.stringify({ port, pid: child.pid || 0, startedAt: Date.now() }), "utf8");
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await isWebHealthy(port)) {
        if (args.open) openBrowser(webUrl(port));
        return { ok: true, kind: "web", url: webUrl(port), port, pid: child.pid || 0, started: true };
      }
      await delay(300);
    }
    try {
      if (child.pid) process.kill(child.pid);
    } catch {
      // 进程已退出
    }
  }
  return { ok: false, error: "网页服务启动失败（端口被占用或 node 无法启动）" };
}

async function opWebStatus() {
  const state = readWebState();
  const port = state ? Number(state.port) || 0 : 0;
  const running = await isWebHealthy(port);
  return {
    ok: true,
    kind: "web-status",
    running,
    url: port ? webUrl(port) : "",
    port,
    pid: state ? Number(state.pid) || 0 : 0,
  };
}

async function opWebStop() {
  const state = readWebState();
  if (!state || !state.port) return { ok: true, kind: "web-stop", stopped: false };
  try {
    if (state.pid) process.kill(Number(state.pid));
  } catch {
    // 进程可能已经退出
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (await isWebHealthy(Number(state.port)))) {
    await delay(200);
  }
  try {
    fs.rmSync(WEB_STATE, { force: true });
  } catch {
    // 忽略
  }
  return { ok: true, kind: "web-stop", stopped: true };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.op === "web") return opWeb(args);
  if (args.op === "web-status") return opWebStatus();
  if (args.op === "web-stop") return opWebStop();
  if (args.op === "stats") return opStats(args);
  if (args.op === "session") return opSession(args);
  if (args.op === "search") return opSearch(args);
  if (args.op === "export") return opExport();
  if (args.op === "import") return opImport(args);
  if (args.op === "clear-import") return opClearImport();
  if (args.op === "switch") return opSwitch(args);
  if (args.op === "settings-get") return opSettingsGet();
  if (args.op === "settings-set") return opSettingsSet(args);
  if (args.op === "check") {
    return {
      ok: true,
      kind: "check",
      settingsFile: SETTINGS_FILE,
      claudeDir: activeClaudeDir(dataSourceInfo()),
      desktopDir: desktopDir(),
    };
  }
  return { ok: false, error: `未知操作 ${args.op}` };
}

function writeResult(result) {
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
}

Promise.resolve()
  .then(() => main())
  .then((result) => writeResult(result))
  .catch((error) => {
    const message = error && error.message ? String(error.message) : String(error);
    writeResult({ ok: false, error: message.slice(0, 400) });
  });
