# XHS-MCP 使用指南

[文档索引](./README.md) · [MCP 接入指南](./MCP_GUIDE.md)

- [安装与登录](#安装与登录)
- [内容发现](#内容发现)
- [评论与笔记管理](#评论与笔记管理)
- [内容发布](#内容发布)
- [故障排除](#故障排除)

## 安装与登录

需要 Node.js 20.19 或更高版本。直接运行 `npx xhs-mcp --help`，或用 `npm install -g xhs-mcp` 安装全局命令。从仓库运行请参阅[源码开发指南](https://github.com/Algovate/xhs-mcp/blob/main/docs/DEVELOPMENT.md)。

```bash
npx xhs-mcp browser
npx xhs-mcp login --timeout 120
npx xhs-mcp status
```

`status` 在线验证登录。`status --local` 只检查已保存的会话，`savedSession` 为 `present`、`missing` 或 `unreadable`。通过 MCP 扫码登录和检查状态请参阅 [MCP 接入指南](./MCP_GUIDE.md#sign-in-and-check-status)。

## 内容发现

### 获取推荐内容

```bash
npx xhs-mcp feeds
```

### 搜索笔记

```bash
npx xhs-mcp search -k "美食"
```

可用 `--sort-by`、`--note-type` 和 `--publish-time` 进一步筛选。

```bash
npx xhs-mcp search -k "城市散步" --sort-by 最新 --note-type 视频 --publish-time 一周内
```

MCP 的 `xhs_search_note` 使用 `filters` 对象，例如 `{"sort_by":"最新","note_type":"视频","publish_time":"一周内"}`。省略筛选时使用平台默认值。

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

## 评论与笔记管理

### 评论笔记

按 ID 和访问 token 评论：

```bash
npx xhs-mcp comment --feed-id "$note_id" --xsec-token "$note_token" -n "很棒的内容！"
```

从 `0.9.0` 开始也接受缓存中的笔记 ID 或完整笔记链接：

```bash
npx xhs-mcp comment --note-url "$note_url" -n "很棒的内容！"
```

MCP 对应 `xhs_comment_on_note`，内容参数为 `note`。从 `0.9.0` 开始，CLI 和 MCP 在实际点击提交前再次核对笔记和输入，平台明确拒绝时返回 `CommentRejected`，提交后无法确认结果时返回 `CommentUnconfirmed`。收到未确认结果时，请先到笔记检查，再决定是否重试。

### 当前用户笔记

使用返回的 `nextCursor` 继续翻页。到达末页时 `hasMore` 为 `false`。`total` 优先采用列表显示的总数，若页面没有提供，则表示已读取范围内的去重数量。

从列表取得笔记 ID 后，可用 `xhs_get_note_stats` 查询创作中心的单篇指标。响应采用平台返回的数值，平台未提供的指标会省略。

```bash
# 列出当前用户笔记
npx xhs-mcp usernote list --limit 20
# 继续翻页时，将 cursor 设为上次返回的 nextCursor
npx xhs-mcp usernote list --limit 20 --cursor "$cursor"
```

### 删除自己的笔记

从创作者中心列表确认目标 ID，再通过 CLI 的 `usernote delete --note-id` 或 MCP 的 `xhs_delete_note` 传入 `note_id`。`0.9.0` 将按最近发布删除标为弃用，同时传两个目标参数会报错。

## 内容发布

图文和视频发布超时且结果无法确认时，返回 `PublishUnconfirmedError`。先在创作中心检查本次提交，再决定是否重试。平台明确确认提交而未返回笔记 ID 时，回执省略 `noteId`。

### 图文发布

#### 使用本地图片

```bash
npx xhs-mcp publish \
  --type image \
  --title "美丽的风景" \
  --content "分享一张美丽的风景照片" \
  --media "./examples/images/circle.png,./examples/images/geometric.png" \
  --tags "风景,摄影"
```

#### 使用图片 URL

```bash
npx xhs-mcp publish \
  --type image \
  --title "网络图片分享" \
  --content "来自网络的高质量图片" \
  --media "https://example.com/image1.jpg,https://example.com/image2.png" \
  --tags "网络,分享"
```

#### 混合使用本地和网络图片

```bash
npx xhs-mcp publish \
  --type image \
  --title "我的相册" \
  --content "本地照片和网络图片的完美结合" \
  --media "https://example.com/remote.jpg,./local/photo.jpg,https://example.com/another.png" \
  --tags "相册,混合"
```

### 视频发布

```bash
npx xhs-mcp publish \
  --type video \
  --title "我的视频" \
  --content "分享一个有趣的视频" \
  --media "./examples/videos/test_video.mp4" \
  --tags "视频,分享"
```

### 可见范围与话题

图文和视频都支持 `--visibility public|private|friends`。在 MCP 的 `xhs_publish_content` 中使用同名字段 `visibility`。`private` 仅自己可见，`friends` 仅互关好友可见。省略时沿用编辑器的可见范围。显式设置未生效时，发布会中止。

`--tags` 或 MCP 的 `tags` 接收逗号分隔的话题名。找到同名候选时会验证实际插入的话题。没有同名候选时，保留为正文中的普通 `#话题` 文本。

### 发布声明

图文和视频均可用 `--original` 声明原创，或用 `--ai-generated` 标注笔记含 AI 合成内容。MCP 的 `xhs_publish_content` 对应字段是 `is_original` 和 `is_ai_generated`。仅在参数为 `true` 时设置声明。发布前会核对已请求的声明，无法确认时会中止。

### 媒体格式与限制

| 类型 | 数量 | 格式 |
| --- | --- | --- |
| 图文 | 1 至 18 张 | JPEG、PNG、GIF、WebP、BMP |
| 视频 | 一个本地文件，最大 500 MiB | MP4、MOV、AVI、MKV、WebM、FLV、WMV |

标题最多 40 个显示单位，例如 20 个常见汉字。MCP 参数 schema 也声明了 20 字符的标题上限。正文最多 1000 字符。

### 图片下载与缓存

发布时可以混用本地图片与公开可访问的 HTTP/HTTPS 图片 URL。图片下载到 CLI 或 MCP 进程工作目录下的 `temp_images/`，下载后检查文件签名。后续使用同一 URL 时可复用缓存。多个发布任务建议串行执行。

CLI 用 `--media` 传入逗号分隔的媒体路径，MCP 的 `xhs_publish_content` 使用 `media_paths` 字符串数组。本地示例路径以仓库根目录为准。可用素材和 MCP 请求示例见[发布示例](https://github.com/Algovate/xhs-mcp/blob/main/examples/README.md)。

## 故障排除

| 现象 | 检查方法 |
| --- | --- |
| 浏览器未安装 | 运行 `npx xhs-mcp browser`，必要时加 `--with-deps` 安装系统依赖。 |
| 登录状态异常 | 用 `npx xhs-mcp status` 检查在线登录。避免同账号多端同时网页登录。 |
| 图片下载失败或超时 | 确认 URL 可公开访问，检查网络，或改用本地图片。 |
| 图片格式无效 | 确认 URL 返回实际图片文件。 |
| 找不到本地媒体 | 确认文件路径，以及 CLI 或 MCP 服务器的工作目录。 |
| MCP 无法连接 | 检查[客户端配置](./MCP_GUIDE.md)和 [HTTP 故障排除](./HTTP_TRANSPORTS.md#troubleshooting)。 |

在原命令前加 `XHS_ENABLE_LOGGING=true` 启用日志。用 `ls -lh temp_images/` 查看当前工作目录中的图片缓存。CLI 参数可用各子命令的 `--help` 查询。遇到其他问题可提交 [GitHub Issue](https://github.com/algovate/xhs-mcp/issues)。
