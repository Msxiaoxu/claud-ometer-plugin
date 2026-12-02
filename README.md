# Claud-ometer 插件市场（claud-ometer-mods）

把原版 Claud-ometer 中文网页仪表盘完整搬进 Claude Code / Claude 桌面版的 mod 市场。
安装后运行 `/claud-ometer`，即可在浏览器窗口打开原版仪表盘：总览 / 项目 / 会话 / 桌面版 / 费用 / 价格 / 数据，
支持时间筛选、三口径成本、定价来源、价格显隐、搜索详情、ZIP 导入导出。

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

## 仓库内容

- `claud-ometer/`：插件本体
  - `hooks/`：命令注册、面板渲染、转录解析与人民币定价
  - `bin/scan-cli.mjs`：Node 主路径扫描器 + 本地网页服务管理
  - `webapp/`：原版 Claud-ometer-cn 的 Next.js standalone 构建（约 29MB，含依赖）
  - `test/`：开发自检（`node test/dev-check.mjs`）与引擎面板测试
- `.claude-plugin/marketplace.json`：市场清单

## 说明

- 数据只读本机 `~/.claude`，不联网、不上传；网页服务只绑定 `127.0.0.1`。
- 成本为 API 等效估算，不代表订阅账单。
- 需要本机有 Node 运行时（Claude 桌面版自带引擎环境即可）。

## License

MIT。计费与统计口径来自 MIT 许可的 Claud-ometer / Claud-ometer-cn。
