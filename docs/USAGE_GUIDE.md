# XHS-MCP 使用指南

## 概述

本指南详细介绍如何使用 XHS-MCP 进行小红书自动化操作，包括认证、发布、搜索等功能。

## 🚀 快速开始

### 安装和运行

```bash
# 使用 npx 运行（推荐）
npx xhs-mcp --help

# 或者全局安装
npm install -g xhs-mcp
xhs-mcp --help
```

### npm 安装与源码运行

本指南中的阅读、作者、收藏、话题和本地会话检查功能需要 `0.9.0` 或更高版本。从源码试用时，在仓库目录执行 `npm ci`，将示例中的 `npx xhs-mcp` 替换为 `npm run dev --`。接入 MCP 客户端前执行 `npm run build`，再将启动命令配置为 `node /绝对路径/dist/xhs-mcp.cjs mcp`。

### 首次使用

1. **检查浏览器依赖**
```bash
npx xhs-mcp browser
```

2. **登录账户**
```bash
npx xhs-mcp login --timeout 120
```

3. **验证登录状态**
```bash
npx xhs-mcp status
```

通过远程 MCP 使用时，可调用 `xhs_auth_qrcode` 在客户端显示登录二维码。扫码后调用 `xhs_auth_status` 在线确认登录。

从 `0.9.0` 开始支持 `npx xhs-mcp status --local`。它只检查已有本地会话，`savedSession` 为 `present`、`missing` 或 `unreadable`。同理，MCP 资源 `xhs://status` 报告本地会话状态和工具数，在线验证仍使用 `xhs_auth_status`。

## 📝 内容发布

图文和视频发布超时且结果无法确认时，返回 `PublishUnconfirmedError`。先在创作中心检查本次提交，再决定是否重试。平台明确确认提交而未返回笔记 ID 时，回执省略 `noteId`。

### 图文发布

#### 使用本地图片

```bash
npx xhs-mcp publish \
  --type image \
  --title "美丽的风景" \
  --content "分享一张美丽的风景照片" \
  --media-paths "./images/photo1.jpg,./images/photo2.png" \
  --tags "风景,摄影"
```

#### 使用图片 URL（新功能）

```bash
npx xhs-mcp publish \
  --type image \
  --title "网络图片分享" \
  --content "来自网络的高质量图片" \
  --media-paths "https://example.com/image1.jpg,https://example.com/image2.png" \
  --tags "网络,分享"
```

#### 混合使用本地和网络图片

```bash
npx xhs-mcp publish \
  --type image \
  --title "我的相册" \
  --content "本地照片和网络图片的完美结合" \
  --media-paths "https://example.com/remote.jpg,./local/photo.jpg,https://example.com/another.png" \
  --tags "相册,混合"
```

### 视频发布

```bash
npx xhs-mcp publish \
  --type video \
  --title "我的视频" \
  --content "分享一个有趣的视频" \
  --media-paths "./videos/my_video.mp4" \
  --tags "视频,分享"
```

### 可见范围与话题

图文和视频都支持 `--visibility public|private|friends`。在 MCP 的 `xhs_publish_content` 中使用同名字段 `visibility`。`private` 仅自己可见，`friends` 仅互关好友可见。省略时沿用编辑器的可见范围。显式设置未生效时，发布会中止。

`--tags` 或 MCP 的 `tags` 接收逗号分隔的话题名。找到同名候选时会验证实际插入的话题。没有同名候选时，保留为正文中的普通 `#话题` 文本。

### 发布声明

图文和视频均可用 `--original` 声明原创，或用 `--ai-generated` 标注笔记含 AI 合成内容。MCP 的 `xhs_publish_content` 对应字段是 `is_original` 和 `is_ai_generated`。仅在参数为 `true` 时设置声明。发布前会核对已请求的声明，无法确认时会中止。

### 支持的格式

#### 图片格式
- JPEG/JPG
- PNG
- GIF
- WebP
- BMP

#### 视频格式
- MP4
- MOV
- AVI
- MKV
- WebM
- FLV
- WMV

## 🔍 内容发现

### 获取推荐内容

```bash
npx xhs-mcp feeds
```

### 搜索笔记

```bash
npx xhs-mcp search -k "美食"
```

可选筛选包括排序、笔记类型和发布时间。CLI 示例

```bash
xhs-mcp search -k "城市散步" --sort-by 最新 --note-type 视频 --publish-time 一周内
```

MCP 的 `xhs_search_note` 使用 `filters` 对象，例如 `{"sort_by":"最新","note_type":"视频","publish_time":"一周内"}`。省略筛选时使用平台默认值。

### 当前用户笔记

使用返回的 `nextCursor` 继续翻页。到达末页时 `hasMore` 为 `false`。`total` 优先采用列表显示的总数，若页面没有提供，则表示已读取范围内的去重数量。

从列表取得笔记 ID 后，可用 `xhs_get_note_stats` 查询创作中心的单篇指标。响应采用平台返回的数值，平台未提供的指标会省略。

```bash
# 列出当前用户笔记
npx xhs-mcp usernote list [-l 20] [--cursor <cursor>]
```

### 阅读笔记与一级评论

从 `0.9.0` 开始支持按 ID 或完整笔记链接读取详情。搜索或推荐返回的访问 token 会保存到同一登录会话的引用缓存。会话变化或缓存过期后，请重新搜索，或传入含 `xsec_token` 的完整链接。完整链接支持 `https://www.xiaohongshu.com/explore/…` 和同域名的 `/discovery/item/…`。

```bash
npx xhs-mcp read "$note_id" --comment-limit 20
npx xhs-mcp read "$note_url"
npx xhs-mcp read "$note_id" --xsec-token "$note_token"
```

MCP 的 `xhs_get_note_detail` 接收 `feed_id` 或 `note_url`，可选 `xsec_token`。显式 token 优先于缓存。两个目标参数同时传入时，ID 必须一致。显式 token 与链接中的 token 冲突时会报错。缓存未命中返回 `NoteReferenceMissing`。

CLI 的 `--comment-limit` 和 MCP 的 `comment_limit` 都接受 1 至 100。一级评论位于 `detail.comments`，包括 `list`、`count`、`hasMore` 和 `stopReason`。无法判断是否还有更多时，`hasMore` 为 `null`。省略上限时保留详情原有响应。

### 作者、个人收藏与话题

以下命令和对应工具从 `0.9.0` 开始可用。

| CLI | MCP | 返回内容 |
| --- | --- | --- |
| `npx xhs-mcp whoami` | `xhs_get_self_profile` | 当前登录账号的基本资料 |
| `npx xhs-mcp user "$user_id"` | `xhs_get_public_profile` | 公开作者资料，参数 `user_id` 为内部用户 ID |
| `npx xhs-mcp user-posts "$user_id" --limit 10` | `xhs_get_author_notes` | 公开作者主页首屏的笔记，`scope` 为 `first_page` |
| `npx xhs-mcp favorites --limit 10` | `xhs_list_favorites` | 当前账号的收藏笔记 |
| `npx xhs-mcp topics "露营" --limit 10` | `xhs_search_topics` | 已与当前查询结果核对的话题候选 |

作者笔记、收藏和话题的 `limit` 默认为 20，范围为 1 至 50。收藏的 `stopReason` 说明为何停止读取：

- `limit` 表示达到请求上限。
- `end` 表示确认见底。
- `stalled` 表示加载停滞，`complete` 为 `false`，并保留已读取的条目。

### 评论笔记

稳定版的显式参数用法：

```bash
npx xhs-mcp comment --feed-id "$note_id" --xsec-token "$note_token" -n "很棒的内容！"
```

从 `0.9.0` 开始也接受缓存中的笔记 ID 或完整笔记链接：

```bash
npx xhs-mcp comment --note-url "$note_url" -n "很棒的内容！"
```

MCP 对应 `xhs_comment_on_note`，内容参数为 `note`。从 `0.9.0` 开始，CLI 和 MCP 在实际点击提交前再次核对笔记和输入，平台明确拒绝时返回 `CommentRejected`，提交后无法确认结果时返回 `CommentUnconfirmed`。收到未确认结果时，请先到笔记检查，再决定是否重试。

### 删除自己的笔记

从创作者中心列表确认目标 ID，再通过 CLI 的 `usernote delete --note-id` 或 MCP 的 `xhs_delete_note` 传入 `note_id`。`0.9.0` 将按最近发布删除标为弃用，同时传两个目标参数会报错。

## 🤖 MCP 服务器模式

### Stdio 模式（默认）

```bash
# 启动 MCP 服务器
npx xhs-mcp mcp

# 启用调试日志
XHS_ENABLE_LOGGING=true npx xhs-mcp mcp
```

### HTTP 模式

```bash
# 启动 HTTP 服务器（默认端口 3000）
npx xhs-mcp mcp --mode http

# 指定端口
npx xhs-mcp mcp --mode http --port 8080

# 启用调试模式
XHS_ENABLE_LOGGING=true npx xhs-mcp mcp --mode http
```

### 客户端配置

#### Cursor 配置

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

#### HTTP 客户端配置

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

## 🛠️ 高级功能

### 图片 URL 自动下载

XHS-MCP 现在支持直接使用 HTTP/HTTPS 图片 URL 进行发布，无需手动下载：

#### 工作原理

1. **URL 识别**：自动识别以 `http://` 或 `https://` 开头的路径
2. **智能下载**：将 URL 图片下载到 `./temp_images/` 目录
3. **格式验证**：检查文件签名，确保是有效的图片格式
4. **缓存机制**：已下载的图片会被缓存，避免重复下载
5. **混合处理**：URL 和本地路径可以混合使用

#### 缓存机制

- 使用 URL 的 SHA256 哈希值生成唯一文件名
- 相同的 URL 只会下载一次
- 缓存的图片可以在多次发布中重复使用

#### 下载位置

默认情况下，下载的图片会保存在运行 CLI 或 MCP 进程的工作目录下的 `temp_images/` 中。

```
xhs-mcp/
├── temp_images/          # 自动创建
│   ├── img_abc123_1234567890.jpg
│   ├── img_def456_1234567891.png
│   └── ...
```

### 错误处理

#### 常见错误及解决方案

**1. 图片下载失败**
```
Error: Failed to download image: HTTP 404 Not Found
```
**解决方案**：检查 URL 是否正确，图片是否仍然存在

**2. 无效的图片格式**
```
Error: Downloaded file is not a valid image
```
**解决方案**：确保 URL 指向的是真实的图片文件，而不是 HTML 页面

**3. 下载超时**
```
Error: Image download timeout after 30000ms
```
**解决方案**：
- 检查网络连接
- 图片可能太大
- 尝试使用本地图片

**4. 本地文件不存在**
```
Error: Local image file not found: ./image.jpg
```
**解决方案**：检查文件路径是否正确

## 📊 性能优化

### 1. 使用缓存

如果需要多次发布相同的图片，第一次下载后会自动缓存：

```bash
# 第一次 - 下载图片（可能需要几秒）
npx xhs-mcp publish --media-paths "https://example.com/large-image.jpg"

# 第二次 - 使用缓存（即时）
npx xhs-mcp publish --media-paths "https://example.com/large-image.jpg"
```

### 2. 合理控制并发

避免同时运行多个发布任务，建议串行执行。

## ⚠️ 注意事项

### 发布限制

- **图文发布**：标题≤20字符、内容≤1000字符、图片≤18张
- **视频发布**：文件大小建议≤500MB
- **频率控制**：避免过于频繁的发布操作

### 账号安全

- 避免同账号多端同时网页登录
- 合理控制操作频率
- 定期检查登录状态

### 网络要求

- 确保网络连接稳定
- 图片 URL 需要可以公开访问
- 避免使用需要登录才能访问的图片

## 🔧 调试和故障排除

### 启用调试日志

```bash
XHS_ENABLE_LOGGING=true npx xhs-mcp <command>
```

### 查看下载的图片

```bash
ls -lh temp_images/
```

### 清理缓存

```bash
rm -rf temp_images/
```

### 验证 MCP 连接

在源码目录运行 `npm run build && npm run verify:package` 可验证 CLI、MCP 握手和工具列表。要用已登录测试账号验证在线读取，手动运行 `node scripts/smoke-readonly.js --keyword "露营"`。脚本只调用读取工具，输出逐项状态。

## 📚 更多资源

- [示例与媒体素材](../examples/README.md)
- [HTTP 传输文档](./HTTP_TRANSPORTS.md)
- [测试指南](../tests/README.md)
- [npm 发布指南](./PUBLISH_GUIDE.md)

## 🤝 获取帮助

- 查看可用工具：`npx xhs-mcp tools`
- 查看详细帮助：`npx xhs-mcp <command> --help`
- 提交问题：[GitHub Issues](https://github.com/algovate/xhs-mcp/issues)

---

**提示**：这个功能参考了 [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) 项目的优秀实现，特此感谢！
