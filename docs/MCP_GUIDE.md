# MCP setup

[文档索引 · Documentation index](./README.md)

## Local client over stdio

In Cursor, add this entry to `.cursor/mcp.json`. Use the equivalent MCP server settings in other clients.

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

The client starts the process. If Chrome or Chromium is missing on that machine, run `npx xhs-mcp browser` there. To enable server logs, add `"env": { "XHS_ENABLE_LOGGING": "true" }` to the server entry.

## Client over HTTP

Start the server separately.

```bash
npx xhs-mcp mcp --mode http --port 3000
```

Configure the client to use the Streamable HTTP endpoint.

```json
{
  "mcpServers": {
    "xhs-mcp": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

HTTP binds to `127.0.0.1` by default. Use the [HTTP transport guide](./HTTP_TRANSPORTS.md) for remote binding, bearer authentication, allowed origins, and legacy SSE.

## Sign in and check status

Call `xhs_auth_qrcode` from your client and scan the displayed QR code. Call `xhs_auth_status` afterward to verify the login online. The `xhs://status` MCP resource reports the saved local session status and tool count.

## Available tools

Run `npx xhs-mcp tools --detailed` to see parameters for the installed version. Add `--json` for machine-readable output.

| Workflow | Tools |
| --- | --- |
| Sign in, sign out, and check status | `xhs_auth_login`, `xhs_auth_qrcode`, `xhs_auth_logout`, `xhs_auth_status` |
| Discover, search, and read notes | `xhs_discover_feeds`, `xhs_search_note`, `xhs_get_note_detail` |
| Read profiles, author notes, favorites, and topics | `xhs_get_self_profile`, `xhs_get_public_profile`, `xhs_get_author_notes`, `xhs_list_favorites`, `xhs_search_topics` |
| Comment on a note | `xhs_comment_on_note` |
| Manage Creator Center notes | `xhs_get_user_notes`, `xhs_get_note_stats`, `xhs_delete_note` |
| Publish image or video notes | `xhs_publish_content` |

The [usage guide (Chinese)](./USAGE_GUIDE.md) explains how the CLI options and MCP parameters map to each workflow.
