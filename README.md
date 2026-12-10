# xhs-mcp

简体中文 | [English](./README.en.md)

`xhs-mcp` 提供统一的命令行入口 `xhs-mcp`，并内置 MCP 服务器子命令。用于小红书（xiaohongshu.com）的 Model Context Protocol（MCP）服务器与 CLI 工具，支持登录、发布、搜索、推荐等自动化能力（基于 Puppeteer）。

[![npm version](https://img.shields.io/npm/v/xhs-mcp.svg)](https://www.npmjs.com/package/xhs-mcp)
[![npm downloads](https://img.shields.io/npm/dm/xhs-mcp.svg)](https://www.npmjs.com/package/xhs-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## 📦 NPM 信息

- 运行环境：Node.js 20.19 或更高版本
- 包名: `xhs-mcp`
- 运行 CLI（推荐）: `npx xhs-mcp <subcommand>`
- 启动 MCP：`npx xhs-mcp mcp [--mode stdio|http] [--port 3000]`

从 0.8.15 或更早版本升级时，请同时更新 CLI 和 MCP 服务器，并重启正在运行的 MCP 服务器。0.8.16 会读取已有 Cookie，并按登录会话保存后续更新。

阅读、作者、收藏、话题和本地会话检查从 `0.9.0` 开始提供。

## ✨ 功能

- 认证：登录、登出、状态检查
- 发布：图文和视频发布
  - **图文发布**：标题≤20字符（40显示单位）、内容≤1000、最多18图
  - **视频发布**：支持 MP4、MOV、AVI、MKV、WebM、FLV、WMV 格式
  - ⭐ **新功能**: 支持图片 URL 自动下载（HTTP/HTTPS）
  - ⭐ **新功能**: 标题宽度精确验证（CJK字符2单位，ASCII字符1单位）
  - 支持本地图片路径
  - 支持 URL 和本地路径混合使用
  - 智能缓存机制，避免重复下载
- 发现：推荐、搜索、详情、评论
- 用户笔记：列表查看、删除管理
- 自动化：Puppeteer 驱动、无头模式、Cookie 管理
- 验证：发布功能验证脚本，支持 HTML 报告生成

## 📋 可用工具

运行 `npx xhs-mcp tools` 查看当前版本提供的工具。

- `xhs_auth_login`、`xhs_auth_qrcode`、`xhs_auth_logout`、`xhs_auth_status`
- `xhs_discover_feeds`、`xhs_search_note`、`xhs_get_note_detail`
- `xhs_get_self_profile`、`xhs_get_public_profile`、`xhs_get_author_notes`（账号和作者）
- `xhs_list_favorites`、`xhs_search_topics`（收藏和话题）
- `xhs_comment_on_note`
- `xhs_get_user_notes`、`xhs_get_note_stats`、`xhs_delete_note`（用户笔记管理和指标）
- `xhs_publish_content`（统一发布接口：`type`、`title`、`content`、`media_paths`、`tags`）
  - **图片发布**：1-18个图片文件或URL
  - **视频发布**：恰好1个视频文件
  - **混合使用**：支持图片URL和本地路径混合

## 试用当前源码

在源码目录运行 `npm ci`，再使用 `npm run dev -- <命令>`。接入 MCP 客户端时，先运行 `npm run build`，然后将服务器命令设为 `node /绝对路径/dist/xhs-mcp.cjs mcp`。

`status --local` 检查本地保存的 Cookie 会话，`status` 验证在线登录。删除笔记时优先传入明确的 `--note-id`。

### 作者、收藏与话题

```bash
npx xhs-mcp whoami
npx xhs-mcp user "$user_id"
npx xhs-mcp user-posts "$user_id" --limit 10
npx xhs-mcp favorites --limit 10
npx xhs-mcp topics "露营" --limit 10
```

公开作者笔记返回个人主页首屏，自己的创作者中心笔记继续使用 `usernote list`。收藏结果的 `stopReason` 区分达到上限（`limit`）、确认见底（`end`）和加载停滞（`stalled`）。

### 阅读笔记

同一登录会话内，可按 ID 阅读搜索或推荐结果中带访问 token 的笔记。缓存未命中时，传入含 `xsec_token` 的完整笔记链接或使用 `--xsec-token`。收到 `CommentUnconfirmed` 时，先到笔记检查再重试。

```bash
npx xhs-mcp read "$note_id" --comment-limit 20
npx xhs-mcp read "$note_url"
```

## 🚀 快速开始（MCP）

### Stdio 模式（默认）

```bash
npx xhs-mcp mcp

# 调试日志
XHS_ENABLE_LOGGING=true npx xhs-mcp mcp
```

> 首次运行提示：如果未安装 Puppeteer 浏览器，先执行
>
> ```bash
> npx xhs-mcp browser    # 自动检查并安装 Chromium，显示可执行路径
> # 或
> npx puppeteer browsers install chrome
> ```
>
> 输出示例：
> ```json
> {
>   "success": true,
>   "message": "Chromium is ready",
>   "data": {
>     "installed": true,
>     "executablePath": "/path/to/chromium"
>   }
> }
> ```

要验证实际 MCP 握手，在源码目录运行 `npm run build && npm run verify:package`。

### HTTP 模式

```bash
# 启动 HTTP 服务器（默认端口 3000）
npx xhs-mcp mcp --mode http

# 指定端口
npx xhs-mcp mcp --mode http --port 8080

# 调试模式
XHS_ENABLE_LOGGING=true npx xhs-mcp mcp --mode http
```

HTTP 服务器支持：
- **Streamable HTTP** (协议版本 2025-03-26) - 端点：`/mcp`
- **SSE** (协议版本 2024-11-05) - 端点：`/sse` 和 `/messages`
- **健康检查** - 端点：`/health`

详细文档请参考：[HTTP Transports](./docs/HTTP_TRANSPORTS.md)

HTTP 默认监听 `127.0.0.1`。使用 `--host` 开放远程监听时，须配置 `XHS_MCP_AUTH_TOKEN`。

## 🧰 CLI 子命令

```bash
# 认证
npx xhs-mcp login --timeout 120
npx xhs-mcp logout
npx xhs-mcp status

# 浏览器依赖
npx xhs-mcp browser [--with-deps]  # 检查并安装 Chromium，显示可执行路径

# 发现与检索
npx xhs-mcp feeds [-b /path/to/chromium]
npx xhs-mcp search -k 关键字 [-b /path/to/chromium]

# 当前用户笔记
npx xhs-mcp usernote list [-l 20] [--cursor <cursor>] [-b /path/to/chromium]

# 删除用户笔记
npx xhs-mcp usernote delete --note-id <id> [-b /path/to/chromium]

# 互动
npx xhs-mcp comment --feed-id <id> --xsec-token <token> -n "Nice!" [-b /path/to/chromium]

# 发布
# 使用本地图片
npx xhs-mcp publish --type image --title 标题 --content 内容 -m path1.jpg,path2.png --tags a,b [-b /path/to/chromium]

# ⭐ 使用图片 URL（自动下载）
npx xhs-mcp publish --type image --title 标题 --content 内容 -m "https://example.com/img1.jpg,https://example.com/img2.png" --tags a,b

# 混合使用 URL 和本地路径
npx xhs-mcp publish --type image --title 标题 --content 内容 -m "https://example.com/img1.jpg,./local/img2.jpg" --tags a,b

# 发布视频
npx xhs-mcp publish --type video --title 视频标题 --content 视频描述 -m path/to/video.mp4 --tags a,b [-b /path/to/chromium]

# 查看可用工具
npx xhs-mcp tools [--detailed] [--json]

# 启动 MCP
npx xhs-mcp mcp [--mode stdio|http] [--port 3000]
```

## 🔧 客户端接入（Cursor）

### Stdio 模式

`.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "xhs-mcp": {
      "command": "npx",
      "args": ["xhs-mcp", "mcp"],
      "env": { "XHS_ENABLE_LOGGING": "true" }
    }
  }
}
```

### HTTP 模式

`.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "xhs-mcp-http": {
      "command": "npx",
      "args": ["xhs-mcp", "mcp", "--mode", "http", "--port", "3000"],
      "env": { "XHS_ENABLE_LOGGING": "true" }
    }
  }
}
```

或者使用 HTTP 客户端直接连接：

```json
{
  "mcpServers": {
    "xhs-mcp-http": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

## ⚠️ 注意事项

- **图文发布**：标题≤20、内容≤1000、图片≤18
- **视频发布**：支持多种格式，文件大小建议≤500MB
- 避免同账号多端同时网页登录
- 合理控制发帖频率
- 图片 URL 自动下载到 `./temp_images/` 目录（自动缓存）
- 图片 URL 支持格式：JPEG、PNG、GIF、WebP、BMP

## 📖 文档和示例

### 📚 文档
- [完整使用指南](./docs/USAGE_GUIDE.md) - 详细的使用说明和最佳实践
- [HTTP 传输文档](./docs/HTTP_TRANSPORTS.md) - HTTP/SSE 模式配置
- [发布指南](./docs/PUBLISH_GUIDE.md) - NPM 发布流程

### 🎨 示例
- [使用示例](./examples/README.md) - 图片和发布示例
- [示例图片](./examples/images/) - 可用于测试的示例图片

### 🧪 测试
- [运行测试](./tests/README.md) - 测试说明和用法
- 运行所有测试：`npm test`
- **验证脚本**: `npm run validate` - 发布功能验证测试，生成 HTML 报告

## 🛠️ 构建说明

- 统一使用单一生产构建配置：`config/webpack.config.js`
- 已移除开发与优化变体；开发请直接运行：
  - `npm run dev`（直接运行 TypeScript CLI）
  - `npm run build`（打包到 `dist/xhs-mcp.cjs`）

## 🙏 致谢

基于 [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) 重构与扩展（TypeScript、Puppeteer、MCP 优化、日志清理、NPM 发布）。
