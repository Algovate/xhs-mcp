# xhs-mcp

English | [简体中文](./README.md)

A Xiaohongshu CLI and MCP server for signing in, searching and reading notes, commenting, publishing images and videos, and managing Creator Center notes. Requires Node.js 20.19 or later.

[![npm version](https://img.shields.io/npm/v/xhs-mcp.svg)](https://www.npmjs.com/package/xhs-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## CLI quick start

```bash
npx xhs-mcp browser
npx xhs-mcp login --timeout 120
npx xhs-mcp status
npx xhs-mcp search -k "camping"
```

Run `npx xhs-mcp --help` to see available commands. See the [usage guide (Chinese)](./docs/USAGE_GUIDE.md) for publishing, reading, favorites, topics, and note management.

## MCP quick start

Add the configuration below to your MCP client. The client starts the server over stdio.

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

See the [MCP setup guide](./docs/MCP_GUIDE.md) for client configuration, QR sign-in, HTTP connections, and available tools.

## Documentation

Use the [documentation index](./docs/README.md) to find CLI workflows, MCP configuration, examples, development, testing, and npm releases.

When upgrading from `0.8.15` or earlier, update both the CLI and MCP server and restart running MCP processes. Starting with `0.8.16`, the server reads existing cookies and saves updates by session. Note reading, author profiles, favorites, topics, and local session checks are available starting with `0.9.0`.

## Acknowledgments

Based on [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp).
