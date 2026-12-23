# AI Toy Bridge (MCP)

SillyTavern / TauriTavern（iOS）纯前端扩展。通过远程 MCP（Streamable HTTP）连接 [AI Toy Bridge](https://aitoy.funnysaltyfish.fun/mcp)，让 AI 回复里的 `<toy_call>` 标签去调用当前在线玩具的真实工具。

不需要 Node 后端插件，也不改 `config.yaml`。工具名不写死：连接后向 Bridge 拉取当前设备的 `tools/list`。

## 安装

1. 打开酒馆的 **扩展（Extensions）→ 安装扩展**。
2. 粘贴本仓库地址并安装：

   `https://github.com/MyraSleep/st-aitoybridge-mcp`

3. 刷新页面。
4. 在扩展设置里展开 **AI Toy Bridge (MCP)**，填入 App 里的 `X-User-Token`（`ut_xxxxx`）。
5. 点 **连接并拉取工具**。成功后在下方选一个工具，点 **测试运行当前工具**，确认玩具有反应。
6. 点 **一键复制 AI 提示词**，贴进世界书（建议全局常驻）或预设末尾。

总开关打开后，扩展监听 `MESSAGE_RECEIVED`，只处理非用户消息，并用下面的格式触发工具：

```xml
<toy_call>{"name": "工具名", "arguments": {}}</toy_call>
```

## 隐藏 `<toy_call>` 标签

在酒馆 **正则（Regex）** 里新建一条，作用范围选 **仅影响显示（Display Only）**：

| 项 | 值 |
| --- | --- |
| Find Regex | `<toy_call>[\s\S]*?<\/toy_call>` |
| Replace With | 留空 |
| 作用 | Display Only / 仅影响显示 |

聊天正文不再显示这段标签，扩展仍能从原始消息里读到它。

## 手机 WebView 报跨域时

状态栏或 Toast 提示跨域 / `TypeError` 时，用本仓库的 `worker.js` 做转发，不要改酒馆后端。

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Worker**。
2. 把 `worker.js` 的全部内容贴进编辑器，部署。
3. 复制 Worker 网址（形如 `https://你的名称.你的子域.workers.dev`）。
4. 填回扩展的 **MCP 地址**，再点 **连接并拉取工具**。

Worker 会放行 `OPTIONS` 预检，并原样转发 `X-User-Token`、`Mcp-Session-Id` 和 POST 正文，同时在响应里露出 `Mcp-Session-Id`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | SillyTavern 扩展清单 |
| `index.js` | MCP 客户端、设置面板、消息监听 |
| `style.css` | 手机端与明暗主题样式 |
| `worker.js` | 可选的 Cloudflare 反向代理 |
