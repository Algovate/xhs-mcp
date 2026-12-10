# xhs-mcp

简体中文 | [English](./README.en.md)

小红书 CLI 和 MCP 服务器，支持账号登录、搜索与阅读、评论、图文和视频发布，以及创作者中心笔记管理。需要 Node.js 20.19 或更高版本。

[![npm version](https://img.shields.io/npm/v/xhs-mcp.svg)](https://www.npmjs.com/package/xhs-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## CLI 快速开始

```bash
npx xhs-mcp browser
npx xhs-mcp login --timeout 120
npx xhs-mcp status
npx xhs-mcp search -k "露营"
```

查看可用命令用 `npx xhs-mcp --help`。发布、阅读、收藏、话题和笔记管理示例见[使用指南](./docs/USAGE_GUIDE.md)。

## MCP 快速开始

将以下配置加入 MCP 客户端。客户端会以 stdio 模式启动服务器。

```json
{
  "mcpServers": {
    "xhs-mcp": {
      "command": "npx",
      "args": ["-y", "xhs-mcp", "mcp"]
    }
  }
}
```

客户端配置位置、扫码登录、HTTP 连接和工具清单见 [MCP 接入指南](./docs/MCP_GUIDE.md)。

## 文档

从[文档索引](./docs/README.md)查找 CLI 操作、MCP 配置、示例、源码开发、测试和 npm 发布流程。

从 `0.8.15` 或更早版本升级时，同时更新 CLI 和 MCP 服务器，并重启运行中的 MCP 进程。`0.8.16` 起可读取已有 Cookie 并按会话保存更新。`0.9.0` 新增笔记阅读、作者、收藏、话题和本地会话检查。

## 致谢

项目基于 [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) 重构并扩展。
