# Claud-ometer（Claude Code 插件 · 本地网页版）

把原 Claud-ometer-cn 的中文网页仪表盘原样搬进插件：运行 `/claud-ometer`，插件在本机启动一个网页服务，
并在浏览器窗口里打开**和你原来没转插件时一模一样的页面**——深色侧栏、统计卡片、趋势图、
项目 / 会话详情、桌面版、费用、价格、数据页全部保留。

![总览页：统计卡片、每月支出、使用趋势、模型用量](docs/screenshots/overview.png)

Claude Code 的插件面板本身只能画终端字符界面，无法内嵌网页；所以这里采用
「插件负责数据与服务、浏览器窗口负责界面」的方式：外观和交互就是原来的网页应用，
插件额外保留了终端面板作为兜底。

![费用分析页：三口径成本、按项目与按模型的费用拆分](docs/screenshots/costs.png)

## 用法

```
/claud-ometer          打开网页版（首次会在 127.0.0.1:3217 启动本地服务并打开浏览器）
/claud-ometer-panel    打开终端面板（网页版不可用时的兜底）
/claud-ometer-stop     停止本地网页服务
```

网页版包含七个页面：

| 页面 | 内容 |
| --- | --- |
| 总览 | 会话 / 消息 / Token 总量、预估费用、每月支出、使用趋势、模型用量、活跃度热力图、高峰时段、最近会话 |
| 项目 | 按项目汇总会话数、消息数、Token、预估费用、用过的模型与最后活动时间；点进去看项目详情 |
| 会话 | 全部会话列表，支持全文搜索与分页；点进去看单条会话的逐条消息与花费 |
| 桌面版 | Claude 桌面版与 Cowork 的使用情况 |
| 费用 | 三种计费口径、按项目与按模型的费用拆分、缓存节省 |
| 价格 | 模型价目表与定价来源 |
| 数据 | 数据源切换、ZIP 导入 / 导出、清除导入 |

![会话页：全文搜索与逐会话花费](docs/screenshots/sessions.png)

顶部时间筛选（全部 / 按天 / 按小时 + 日历范围，默认最近 30 天）、三种计费口径
（API 等效 / 保守 / 订阅）、¥ / $ 切换、定价来源选择、价格显示开关都在网页里，
和原应用一致；这些设置保存在浏览器 localStorage。

网页服务：

- 只监听 `127.0.0.1`，端口从 3217 起自动找空闲端口；地址与 PID 记在 `~/.claud-ometer/web.json`
- 再次运行 `/claud-ometer` 会复用已在运行的服务，只重新打开浏览器
- 关闭浏览器不会停止服务；用 `/claud-ometer-stop` 停止

终端面板（兜底）：`1`–`7` 切页，`r` 刷新，`c` 币种，`m` 计费口径，`p` 价格开关，
`Esc` 关闭；顶部和「数据」页都有「网页版」「打开网页版」按钮。

## 安装

从 GitHub 市场安装（分享给别人用这个）：

```
/plugin marketplace add Msxiaoxu/claud-ometer-plugin
/plugin install claud-ometer@claud-ometer-mods
```

本地开发安装（市场名 `claud-ometer-mods`）：

```bash
# 用 Claude 桌面版自带的引擎执行（PATH 里的旧 CLI 可能加载不了 hooks-module mod）
"C:\Users\<you>\AppData\Roaming\Claude\claude-code\<ver>\<hash>\claude.exe" plugin marketplace add "C:/Users/<you>/claud-ometer-plugin"
"C:\Users\<you>\AppData\Roaming\Claude\claude-code\<ver>\<hash>\claude.exe" plugin install claud-ometer@claud-ometer-mods --scope user
```

装好后重启 Claude 桌面版（或 `/reload-plugins`）。

## 数据与写入

读取：

- 网页版：原应用的读取逻辑，直接读 `~/.claude`（`CLAUDE_CONFIG_DIR` 优先）、
  Cowork 数据目录与桌面版转录
- 终端面板：`bin/scan-cli.mjs` 的扫描器（子代理、worktree、stats-cache 历史合并）

写入（均在插件或用户自己的目录）：

- `~/.claud-ometer/settings.json`：终端面板的时间范围、计费口径、币种、定价来源、价格显隐
- `~/.claud-ometer/imported/`：终端版导入的 ZIP 快照
- `~/.claud-ometer/web.json`：网页服务端口与 PID
- 浏览器 localStorage：网页版自己的时间筛选与价格设置
- 系统下载目录：导出 ZIP

网页服务不联网、只绑定回环地址；插件不修改 `~/.claude` 里的任何数据。

## 实现

- `webapp/`：原 Claud-ometer-cn 的 Next.js standalone 构建（约 28MB），
  `node webapp/server.js` 即可运行，页面与 API 与开发时完全一致。
- `bin/scan-cli.mjs`：数据命令 + `--op web / web-status / web-stop`：
  找空闲端口、后台拉起 `webapp/server.js`、健康检查、记录状态、停止服务。
- `hooks/claud-ometer.mjs`：注册三个命令；`/claud-ometer` 优先拉起网页版并打开浏览器，
  失败时退回终端面板；`ui.render` 画终端面板页面；`ui.message` 处理面板动作。
- `hooks/page.mjs`：终端面板页面（总览 / 项目 / 会话 / 桌面版 / 费用 / 价格 / 数据），
  作为网页版不可用时的完整兜底。
- `hooks/scan.mjs` + `hooks/pricing.mjs` + `pricing-data.mjs`：终端版的扫描与人民币定价。
- `test/dev-check.mjs`：CLI、网页服务启动 / API / 停止、hooks 流程、七页面渲染与全部交互；
  `test/pane.test.ts`：引擎沙箱里的 Pane 渲染与 v2 props 契约。
- `docs/screenshots/`：README 里的界面图。

## 测试

```bash
node test/dev-check.mjs      # 真数据 CLI + 网页服务 + hooks 全动作 + 页面七视图
claude plugin test .         # 引擎沙箱里的 Pane 画树与 v2 props 契约
```

`dev-check` 会用临时 HOME 运行设置类动作，不会改动真实 `~/.claud-ometer`；
网页服务测试会在结束时自行停止。

## 限制

- 需要本机有 Node.js（插件数据命令与网页服务都靠它）；没有 node 时 `/claud-ometer`
  会退回终端面板。
- 网页版第一次打开需要解析本机会话，通常几秒钟；页面里会有提示。
- 成本为 API 等效估算，不代表订阅实际账单。
- 终端面板的 `$.fs` 兜底路径只读 4MB 以内的转录、不含 Cowork 与导入导出。
- 网页服务只绑定回环地址，不做远程访问。

## License

MIT。网页应用、计费与统计口径来自 MIT 许可的 Claud-ometer / Claud-ometer-cn。
