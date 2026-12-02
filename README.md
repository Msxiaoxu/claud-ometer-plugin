# Claud-ometer 插件市场（claud-ometer-mods）

把原版 Claud-ometer 中文网页仪表盘完整搬进 Claude Code / Claude 桌面版的插件市场。
安装后运行 `/claud-ometer`，即可在浏览器窗口打开原版仪表盘：总览 / 项目 / 会话 / 桌面版 / 费用 / 价格 / 数据，
支持时间筛选、三口径成本、定价来源、价格显隐、搜索详情、ZIP 导入导出。

![总览页](claud-ometer/docs/screenshots/overview.png)

## 安装

在 Claude Code（或 Claude 桌面版的 Code 标签页）里：

1. 添加市场：

   ```
   /plugin marketplace add Msxiaoxu/claud-ometer-plugin
   ```

   也可以直接打开 `/plugin` 面板，在 Marketplaces 里添加同一地址。

2. 安装插件：

   ```
   /plugin install claud-ometer@claud-ometer-mods
   ```

3. 运行：

   - `/claud-ometer`：启动本地网页版并在浏览器打开原版仪表盘
   - `/claud-ometer-panel`：终端字符面板（兜底）
   - `/claud-ometer-stop`：停止本地网页服务

## 更新

```
/plugin marketplace update claud-ometer-mods
/plugin update claud-ometer@claud-ometer-mods
```

之后重启 Claude 桌面版（或 `/reload-plugins`）生效。

## 界面

七个页面全部保留原网页应用的排版与交互，下面是其中三个：

| 费用分析 | 会话 |
| --- | --- |
| ![费用页](claud-ometer/docs/screenshots/costs.png) | ![会话页](claud-ometer/docs/screenshots/sessions.png) |

项目页按项目汇总会话数、消息数、Token 与预估费用：

![项目页](claud-ometer/docs/screenshots/projects.png)

- 顶部：时间筛选（全部 / 按天 / 按小时 + 日历范围，默认最近 30 天）
- 右上：三种计费口径（API 等效 / 保守 / 订阅）、¥ / $ 切换、定价来源、价格显示开关
- 侧栏：总览 / 项目 / 会话 / 桌面版 / 费用 / 价格 / 数据

## 为什么是浏览器窗口

Claude Code 的插件面板只能画终端字符界面，无法内嵌网页。所以插件负责数据与服务，
浏览器窗口负责界面：外观和交互与原来的网页应用完全一致；另有终端面板作为
`/claud-ometer` 打不开时的兜底（`/claud-ometer-panel`）。

## 命令

| 命令 | 作用 |
| --- | --- |
| `/claud-ometer` | 拉起本地网页服务并打开浏览器；服务已在运行时只重新打开页面 |
| `/claud-ometer-panel` | 打开终端面板：`1`–`7` 切页，`r` 刷新，`c` 币种，`m` 计费口径，`p` 价格开关，`Esc` 关闭 |
| `/claud-ometer-stop` | 停止本地网页服务 |

本地网页服务只监听 `127.0.0.1`，端口从 3217 起自动找空闲端口，状态记在 `~/.claud-ometer/web.json`。

## 仓库内容

- `claud-ometer/`：插件本体
  - `hooks/`：命令注册、面板渲染、转录解析与人民币定价
  - `bin/scan-cli.mjs`：Node 主路径扫描器 + 本地网页服务管理
  - `webapp/`：原版 Claud-ometer-cn 的 Next.js standalone 构建（约 29MB，含依赖）
  - `test/`：开发自检（`node test/dev-check.mjs`）与引擎面板测试
  - `docs/screenshots/`：README 里的界面图
- `.claude-plugin/marketplace.json`：市场清单

## 说明

- 数据只读本机 `~/.claude`，不联网、不上传；网页服务只绑定 `127.0.0.1`。
- 成本为 API 等效估算，不代表订阅账单。
- 需要本机有 Node 运行时（Claude 桌面版自带引擎环境即可）。

## License

MIT。计费与统计口径来自 MIT 许可的 Claud-ometer / Claud-ometer-cn。
