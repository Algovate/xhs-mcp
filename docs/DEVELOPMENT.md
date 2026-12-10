# 源码开发 · Development

[文档索引 · Documentation index](./README.md)

## 从源码运行 · Run from source

需要 Node.js 20.19 或更高版本。在仓库根目录安装依赖后，用 `npm run dev --` 替换使用指南示例中的 `npx xhs-mcp`。

```bash
npm ci
npm run dev -- --help
npm run dev -- status --local
```

## 构建并接入 MCP · Build for MCP clients

```bash
npm run build
npm run verify:package
```

构建使用 [Webpack 配置](../config/webpack.config.js)，生成 `dist/xhs-mcp.cjs`，并清空工作目录下 `temp_images/` 中的图片缓存。已有构建产物时可直接运行 `npm run verify:package`，验证 CLI、MCP 握手和工具列表。

在客户端的 [stdio 配置](./MCP_GUIDE.md#local-client-over-stdio) 中，将 `command` 设为 `node`，将 `args` 设为构建产物的绝对路径和 `mcp`，例如 `["/absolute/path/dist/xhs-mcp.cjs", "mcp"]`。

## 测试与发布 · Test and release

```bash
npm test
npm run lint
npm run format:check
```

- [测试说明](../tests/README.md)包含本地集成测试和使用测试账号的在线只读冒烟检查。
- [发布验证脚本](../scripts/README.md)会实际发布并删除测试笔记，适用于测试账号。
- [npm 发布指南](./PUBLISH_GUIDE.md)说明如何打包、验证并上传 npm 包。
