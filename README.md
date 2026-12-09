# Desktop

基于 [pi-web](https://github.com/agegr/pi-web) 构建的桌面端应用，为 [pi coding agent](https://github.com/earendil-works/pi) 提供原生桌面界面。上游原版说明见 [README_Original/README.md](./README_Original/README.md)。

本项目以 pi-web 为基础进行构建，并会**持续更新、集成 pi-web 上游的核心功能**：每当上游发布新能力，我们都会跟进合入，保证桌面端与上游体验一致。

在上游基础上，本项目新增了 **Electron 桌面端**、**代理（Proxy）支持**，并对**整体 UI 与文件管理体验**做了大量改进。

| 整体页面<br />![image-20260913185856375](./docs/screenshots/image-20260913185856375.png) | 代理配置<br />![image-20260913190131381](./docs/screenshots/image-20260913190131381.png) |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| 项目快捷切换指示灯![image-20260913190344599](./docs/screenshots/image-20260913190344599.png) | 支持会话归档<br />![image-20260913190535471](./docs/screenshots/image-20260913190535471.png) |
| 支持文件浏览器右键功能<br />![image-20260913190609322](./docs/screenshots/image-20260913190609322.png) | 支持exclidraw显示编辑、支持文本文件编辑显示<br />![image-20260913190753683](./docs/screenshots/image-20260913190753683.png) |
|                                                              |                                                              |


<<<<<<< HEAD
## 本分支的增强
=======
- **Session workspace**: browse, resume, rename, export, and delete conversations grouped by project, with running state, context usage, cost, and compaction details.
- **Two ways to branch**: **New session** creates an independent session file from an earlier message; **Edit from here** creates a branch inside the current session.
- **Reference another session**: type `#` in the composer, choose a conversation, and include its bounded transcript as historical context in your message.
- **Project file tools**: browse and upload files, inspect Git diffs, and preview source, Markdown, images, audio, PDFs, and DOCX files with automatic refresh.
- **Git worktrees**: switch checkouts from the sidebar while keeping sessions from the same repository grouped together.
- **Web-based configuration**: manage provider login and API keys, models, model tests, plugin packages, and skills without leaving Pi Web.
- **English, Simplified Chinese, and Traditional Chinese UI**: Pi Web follows the browser language initially. Change it under Settings → General → Language.
>>>>>>> upstream/main

### 🖥 桌面端（Electron）

仓库在 `desktop/` 下提供完整的 Electron 封装，把 Pi Web 变成一个原生桌面应用：

- **一键启动**：桌面端自动拉起内嵌的 `pi-web` 服务器；若同端口已有运行中的服务器则直接复用，多窗口 / CLI 与桌面端可共存。
- **运行状态指示**：系统托盘图标实时显示会话运行状态（动画指示），macOS Dock 图标右上角会显示“呼吸点”运行指示。
- **原生集成**：会话行右键弹出原生菜单（打开终端、删除会话等），删除前有原生确认对话框。
- **打包分发**：通过 `electron-builder` 打包 macOS（dmg）、Windows（nsis）、Linux（AppImage）安装包，并附带 GitHub Actions 构建工作流（`.github/workflows/build-desktop.yml`）。

### 🌐 代理（Proxy）支持

为内网 / 需要代理访问模型网关的环境提供完整的代理能力：

- **应用内代理设置**：在设置面板中配置代理协议（HTTP / HTTPS / SOCKS5）、地址、端口、认证信息以及 `NO_PROXY` 跳过列表，并支持一键**连接测试**。
- **全局生效**：服务端所有模型与 API 请求通过统一的 undici dispatcher 走代理，无需逐个改环境变量。
- **配置持久化**：代理配置保存在 `~/.pi/agent/proxy.json`（原子写入、权限收紧），与 pi 的其他配置放在一起。
- **环境变量兼容**：仍然支持标准的 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 环境变量。

### 🎨 界面与体验

- **多主题**：在亮色 / 暗色之外新增 Mist、Rose、Pine 等阅读友好主题，可从工具栏主题选择器切换，也支持跟随系统。
- **文件查看 / 编辑**：编辑模式改用 CodeMirror 6，带语法高亮、查找替换和编辑器行内的变更指示；大文本文件分页预览。
- **Excalidraw 支持**：直接在 Pi Web 中查看和编辑 `.excalidraw` 白板文件（查看 / 编辑双模式）。
- **文件管理增强**：文件浏览器支持新建 / 重命名 / 删除、剪贴板复制粘贴、拖拽上传，以及从系统文件浏览器打开文件。
- **项目侧栏**：项目栏右键菜单、项目重命名（显示别名）、按项目批量删除会话。
- **细节打磨**：会话历史显示绝对时间戳、输入栏显示当前 Git 分支、聊天输入支持拖拽路径引用等。

## 已集成的上游核心功能

- **会话工作区**：按项目浏览、继续、重命名、导出和删除对话，显示运行状态、上下文占用、花费与压缩信息。
- **两种分支方式**：**新会话**从较早消息创建独立会话文件；**从此处编辑**在当前会话内创建分支。
- **项目文件工具**：浏览与上传文件、查看 Git Diff，预览源码、Markdown、图片、音频、PDF 和 DOCX。
- **Git worktree**：从侧边栏切换 checkout，同一仓库的会话自动归组。
- **网页配置**：管理 Provider 登录与 API Key、模型、模型测试、插件包及技能。
- **多语言界面**：英文、简体中文、繁体中文、日文、俄文。

## 快速开始

Pi Web 需要 Node.js 22.19.0 或更新版本。

**Web 模式**（仅浏览器）：

```bash
npx @agegr/pi-web@latest
```

**桌面端**（Electron）：

```bash
git clone https://github.com/Grant-Vranes/pi-web.git
cd pi-web
npm install

# 开发模式（Web dev server + Electron）
npm run desktop:dev

# 生产构建后运行桌面端
npm run build
npm run desktop:start

# 打包安装器（产物在 dist/ 下）
npm run desktop:dist
```

> **Linux 打包提示**：若 `/tmp` 是小容量 tmpfs，`electron-builder` 的 fpm 步骤可能报 `Disk quota exceeded (EDQUOT)`。可将临时目录重定向到磁盘路径：
>
> ```bash
> TMPDIR=$(pwd)/.build-tmp npm run desktop:dist
> ```
>
> `.build-tmp/` 已在 `.gitignore` 中。

命令：

```bash
pi-web version          # 打印已安装的版本
pi-web status           # 列出正在运行的服务
pi-web stop [--port N]  # 停止正在运行的服务
pi-web open [--port N]  # 在浏览器中打开正在运行的服务
pi-web update [--check] # 更新全局 npm 安装
```

更新时先运行 `pi-web stop`，再运行 `pi-web update`（也可以再次执行同一条安装命令）。卸载时运行 `npm uninstall -g @agegr/pi-web`。

## 配置

命令行参数优先于环境变量。`--no-open` 或 `PI_WEB_NO_OPEN=1` 可禁止自动打开浏览器；`pi-web --help` 打印启动选项。

| 参数 / 环境变量 | 作用 | 默认值 |
| --- | --- | --- |
<<<<<<< HEAD
| `--help`、`-h` | 打印启动选项并退出 | — |
| `--port <port>`、`-p <port>` 或 `PORT` | 服务器端口 | `30141` |
| `--hostname <host>`、`-H <host>` 或 `PI_WEB_HOSTNAME` | 绑定地址 | `127.0.0.1` |
| `--no-open` 或 `PI_WEB_NO_OPEN=1` | 不自动打开浏览器 | 自动打开 |
| `PI_WEB_APP_NAME` | PWA manifest 的 `name` 和 `short_name`；去除首尾空白，空值使用默认值 | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | 禁用 Pi Web 更新检查 | 未设置 |
| `PI_WEB_ALLOWED_HOSTS` | 额外允许的精确代理或自定义主机名，逗号分隔 | 未设置 |
| `PI_WEB_PASSWORD` | 启用浏览器密码登录；API 客户端可用用户名 `pi` 的 Basic Auth | 不启用认证 |
| `PI_WEB_IDLE_TIMEOUT_MS` | 会话空闲超时（毫秒），最大 `2147483647`；`0` 表示不超时；无效或超出范围的值使用默认值 | `600000`（10 分钟） |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | 扩展处理 `session_shutdown` 的最长时间（毫秒），超过后会话无论如何都会被释放，最大 `2147483647`；`0`、无效或超出范围的值使用默认值 | `5000`（5 秒） |
| `PI_CODEMODE_MAX_WORKERS` | pi 同时运行的 codemode 脚本上限，整个服务器（含所有会话与子代理）共享；pi 默认为 `2`，pi-web 在变量未设置或为空时设为 `8`。每个脚本最多可用 256 MB | `8` |
=======
| `--help`, `-h` | Print startup options and exit | — |
| `--port <port>`, `-p <port>`, or `PORT` | Server port | `30141` |
| `--hostname <host>`, `-H <host>`, or `PI_WEB_HOSTNAME` | Bind hostname | `127.0.0.1` |
| `--no-open` or `PI_WEB_NO_OPEN=1` | Do not open a browser automatically | Browser opens |
| `PI_WEB_APP_NAME` | PWA manifest `name` and `short_name`; surrounding whitespace is trimmed, empty values use the default | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Disable Pi Web update checks | Unset |
| `PI_WEB_ALLOWED_HOSTS` | Additional exact proxy or custom hostnames, comma-separated | Unset |
| `PI_WEB_FRAME_ANCESTORS` | Other origins allowed to embed Pi Web in an iframe, comma-separated CSP sources such as `https://portal.example` or `http://localhost:*` | Same origin only |
| `PI_WEB_PASSWORD` | Enable browser password login; API clients may use Basic Auth with username `pi` | Authentication disabled |
| `PI_WEB_IDLE_TIMEOUT_MS` | Session idle timeout in milliseconds, up to `2147483647`; `0` disables idle shutdown; invalid or out-of-range values use the default | `600000` (10 min) |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | How long extensions get to handle `session_shutdown` before a closing session is disposed anyway, in milliseconds up to `2147483647`; `0`, invalid or out-of-range values use the default | `5000` (5 s) |
| `PI_CODEMODE_MAX_WORKERS` | pi's limit on codemode scripts running at once, shared by every session and subagent in the server; pi's own default is `2`, and pi-web sets `8` when the variable is unset or empty. Each script may use up to 256 MB | `8` |
>>>>>>> upstream/main

也可以复制 `.env.example` 为 `.env.local` 固定项目本地的端口等默认值；`npm run dev`、`npm run desktop:dev`、`npm run start` 都会读取它，CLI 参数与已导出的环境变量优先。

在启动服务前设置 `PI_WEB_APP_NAME`，例如 `PI_WEB_APP_NAME='工作 Pi' pi-web`。修改后重启服务即可提供新的 manifest，无需重新构建。已安装 PWA 的名称更新由浏览器管理，不保证立即生效；此设置不改变页面标题或图标。

例如：

```bash
pi-web --help
pi-web -p 8080 -H 0.0.0.0 --no-open
```

代理也可在**应用内设置面板**配置（HTTP/HTTPS/SOCKS5、认证、NO_PROXY、连接测试），保存到 `~/.pi/agent/proxy.json` 后对所有服务端请求生效。

### 远程访问安全提示

绑定非回环地址会暴露一个可以执行高权限操作的智能体。在可信局域网中请设置强密码：

```bash
PI_WEB_PASSWORD='a-long-random-password' pi-web --hostname 0.0.0.0
```

密码认证不加密连接，请不要将 Pi Web 以明文 HTTP 暴露到公网；请通过可信反向代理或 VPN 提供 HTTPS。

With many chats, terminals or file previews active at once, plain HTTP limits the browser to six connections and requests start to wait; see [Serving Pi Web over HTTP/2](./docs/http2.md).

### Docker

每个版本都会发布镜像到 `ghcr.io/agegr/pi-web`；镜像用法、Compose 示例以及需要保留的数据卷见 [在 Docker 中运行 Pi Web](./docs/docker.md)。

### HTTP 代理（环境变量）

服务端发往模型与 API 的请求遵循标准的 `HTTP_PROXY`、`HTTPS_PROXY` 与 `NO_PROXY` 环境变量。

macOS / Linux：

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @agegr/pi-web@latest
```

Windows PowerShell：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @agegr/pi-web@latest
```

### 说明

- **智能体数据**：Pi Web 默认从 `~/.pi/agent` 读取 pi 数据，包括 `sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl` 下的会话文件；可用 `PI_CODING_AGENT_DIR` 指定其他 pi 智能体目录。
- **文件系统访问**：Pi Web 需要能读取智能体数据目录，以及会话记录中保存的工作目录。要与 pi 共用已有会话，请在相同的文件系统环境中运行 Pi Web。
- **共享配置**：模型面板使用 pi 的模型、设置与凭据存储，两边的修改彼此可见；已打开的会话在选择模型后会应用保存后的修改。
- **文件访问边界**：文件浏览器仅限 Pi Web 中选择过的工作目录，以及它已知的项目或会话根目录，不是通用的文件系统浏览器。
- **Git worktree**：本分支的 worktree 位于仓库内 `.worktrees/` 下（自动写入 `.gitignore`），上游写法见 [Worktrees in Pi Web](./docs/worktrees.md)。
- **集成钩子**：嵌入 Pi Web 的应用可以替换会话行的上下文菜单，服务端 pi 扩展可以阻止会话空闲关闭，详见 [Integration Hooks](./docs/integrations.md)。

## 开发

### Downstream Session Context Menu

Electron wrappers and other downstream integrations can provide a session-row
context menu without patching `SessionSidebar`. Listen for the cancelable
`pi-web:session-row-contextmenu` browser event and call `preventDefault()`
synchronously when the integration will handle it:

```js
window.addEventListener("pi-web:session-row-contextmenu", (event) => {
  event.preventDefault();
  const { id, path, cwd, name, clientX, clientY, refresh } = event.detail;

  void openSessionMenu({ id, path, cwd, name, clientX, clientY }).then((changed) => {
    if (changed) refresh();
  });
});
```

The detail object contains `id`, `path`, `cwd`, optional `name`, pointer
coordinates, and a `refresh()` callback for actions that change the session
list. If no listener cancels the extension event, Pi Web opens its built-in
session menu (pin, rename, fork, mark read or unread, archive, open in new
tab, delete) at the pointer instead of the browser's native context menu.
The row's `⋯` button always opens the built-in menu and does not dispatch the
event. Sessions not yet saved to disk get no built-in menu, so the native one
still appears for them. This hook is browser-side and independent of Pi agent
extensions.

### Extension Session Liveness

Server-side Pi extensions with detached work can prevent automatic idle
session eviction through the versioned global registry:

```js
const liveness = globalThis[Symbol.for("@agegr/pi-web/session-liveness/v1")];
const release = liveness?.version === 1
  ? liveness.register({
      name: "my-extension",
      sessionId,
      sessionFile: sessionFile || undefined,
      isActive: () => detachedJobs.size > 0,
    })
  : () => {};
```

Register once per active extension session and call the returned idempotent
`release` function on session shutdown, replacement, or reload. `isActive`
must be synchronous, cheap, and scoped to the supplied exact session id or
file. Provider errors fail safe by preserving that session. This lease only
affects automatic idle eviction; explicit shutdown and Stop fallback cleanup
Explicit shutdown and Stop fallback cleanup
still take precedence.


```bash
npm install
npm run dev
```

开发服务器默认运行在 [http://127.0.0.1:30141](http://127.0.0.1:30141)，也可用 `.env.local` 的 `PORT` 覆盖。常用检查：

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

日常开发不要运行 `next build` / `npm run build`（会写入 `.next/` 干扰开发服务器），构建留给发布流程。

## 仓库结构

```text
app/             Next.js UI 与 API 路由
components/      React UI 组件
hooks/           客户端状态与交互 hooks
lib/             会话、智能体、模型、文件、Git、代理与安全逻辑
desktop/         Electron 桌面端封装（托盘 / Dock 指示、原生菜单）
bin/             npm CLI 入口与启动参数解析
public/          静态资源与 PWA 文件
docs/            用户与贡献者文档
demo/            静态浏览器 demo（发布到 GitHub Pages，见 demo/README.md）
```

架构细节与文件地图见 [AGENTS.md](./AGENTS.md)；上游原版 README 见 [README_Original/README.md](./README_Original/README.md)。

## License

[MIT](./LICENSE)
