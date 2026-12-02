// 引擎级回归测试：claude plugin test .
// 在宿主同款沙箱里加载本插件的 hooks module，挂载 Pane，检查画出来的树里
// 有仪表盘页面（Client → hooks/page.mjs）以及它拿到的 v2 props 契约。
// 注：测试沙箱里 $.process.run / $.fs 的取数可能是桩，数据可以为空；
// 真实数据链路由 test/dev-check.mjs 覆盖。

import { test } from "claude-code/testing";

test("Pane 画出 Claud-ometer 页面（v2 契约）", async (kit: any) => {
  const mounted = await kit.ui.mount({
    plugin: "claud-ometer",
    surface: "desktop",
    component: "Pane",
    props: {},
    requestId: "claud-ometer",
    viewport: { columns: 110, rows: 44 },
  });
  try {
    const clients = await mounted.findAll({ type: "Client" });
    if (!Array.isArray(clients) || clients.length !== 1) {
      throw new Error(`expected exactly one Client, got ${Array.isArray(clients) ? clients.length : String(clients)}`);
    }
    const client = clients[0];
    if (client.key !== "board") {
      throw new Error(`Client key is ${String(client.key)}, expected "board"`);
    }
    const module = client.props?.module ?? client.props?.props?.module;
    // 宿主把 Client({module:"./page.mjs"}) 改写成插件内路径 hooks/page.mjs
    if (module !== "hooks/page.mjs") {
      throw new Error(`Client module is ${String(module)}, expected "hooks/page.mjs"`);
    }
    const props = client.props?.props ?? client.props;
    if (!props || typeof props !== "object" || props.v !== 2) {
      throw new Error(`Client props are not v2: ${JSON.stringify(props).slice(0, 200)}`);
    }
    if (!props.settings || typeof props.settings !== "object") {
      throw new Error("props.settings missing");
    }
    if (props.view !== "overview" || props.kind !== "overview") {
      throw new Error(`expected overview view/kind, got view=${String(props.view)} kind=${String(props.kind)}`);
    }
    if (!props.price || typeof props.price.enabled !== "boolean") {
      throw new Error(`props.price missing: ${JSON.stringify(props.price)}`);
    }
    if (!props.error) {
      if (!props.stats || typeof props.stats !== "object") {
        throw new Error("props.stats missing on overview");
      }
      if (typeof props.stats.daysText !== "string" || !Array.isArray(props.stats.dayTokens)) {
        throw new Error("overview chart payload missing");
      }
    }
  } finally {
    mounted.unmount();
  }
});
