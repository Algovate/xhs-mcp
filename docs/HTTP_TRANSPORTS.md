# HTTP Transports Support

[Documentation index](./README.md) · [MCP client setup](./MCP_GUIDE.md)

XHS MCP Server now supports both SSE (Server-Sent Events) and Streamable HTTP transports, in addition to the traditional stdio transport.

## Transport Options

### 1. Streamable HTTP (Recommended)

- **Protocol Version**: 2025-03-26
- **Endpoint**: `/mcp`
- **Methods**: GET, POST, DELETE
- **Features**:
  - Unified endpoint for all operations
  - Stateful sessions
  - On-demand streaming

### 2. HTTP + SSE (Legacy)

- **Protocol Version**: 2024-11-05
- **Endpoints**:
  - `/sse` (GET) - Establish SSE stream
  - `/messages` (POST) - Send messages
- **Features**:
  - Traditional SSE implementation
  - Backward compatibility

### 3. Stdio (Default)

- **Protocol**: Standard MCP stdio transport
- **Usage**: Direct process communication
- **Features**:
  - Zero configuration
  - Process-based communication

## Usage

### Starting the Server

```bash
npx xhs-mcp mcp --help
npx xhs-mcp mcp --mode stdio
npx xhs-mcp mcp --mode http
npx xhs-mcp mcp --mode http --port 8080
```

From a source checkout, use `npm run dev -- mcp --mode http`.

## API Endpoints

### Health Check

```
GET /health
```

Returns server status and supported transports.

**Response:**

```json
{
  "status": "healthy",
  "server": "xhs-mcp",
  "version": "0.9.0",
  "transports": ["streamable-http", "sse"]
}
```

### Streamable HTTP Transport

#### Initialize Session

```
POST /mcp
Accept: application/json, text/event-stream
Content-Type: application/json

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {
      "name": "client-name",
      "version": "1.0.0"
    }
  }
}
```

**Response Headers:**

```
Mcp-Session-Id: <session-id>
```

#### Send Requests

```
POST /mcp
Accept: application/json, text/event-stream
Content-Type: application/json
Mcp-Session-Id: <session-id>

{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list"
}
```

#### Establish SSE Stream

```
GET /mcp
Accept: text/event-stream
Mcp-Session-Id: <session-id>
```

#### Terminate Session

```
DELETE /mcp
Mcp-Session-Id: <session-id>
```

### SSE Transport (Legacy)

#### Establish SSE Stream

```
GET /sse
```

#### Send Messages

```
POST /messages?sessionId=<session-id>
Content-Type: application/json

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2024-11-05",
    "capabilities": {},
    "clientInfo": {
      "name": "client-name",
      "version": "1.0.0"
    }
  }
}
```

## Testing

Run the transport integration tests from the repository:

```bash
npx tsx --test tests/integration/http-access.test.ts
```

## Configuration

The default HTTP port is 3000. Starting in `0.9.0`, `XHS_PORT` and `XHS_HOST` set environment defaults. Explicit `--port` and `--host` take precedence. The npm `0.8.16` CLI uses the explicit flags. Set `XHS_ENABLE_LOGGING=true` for detailed logging.

## HTTP Access

The default listener binds to `127.0.0.1`. Set `--host` to choose the bind address. A non-loopback address requires `XHS_MCP_AUTH_TOKEN`. When set, every request to `/mcp`, `/sse`, and `/messages` requires an `Authorization: Bearer <token>` header. Session IDs identify protocol sessions. The public `/health` endpoint reports server health.

Set `XHS_MCP_ALLOWED_ORIGINS` to a comma-separated list of exact browser origins, such as `https://client.example`. Local same-origin browser clients and clients that send no Origin header can also connect. Use HTTPS at the reverse proxy when sending a token over the network.

Remote mode is for a single trusted operator. Clients share the configured Xiaohongshu account. That operator has access to tools that accept server-side file paths, remote media URLs, and browser paths.

## Security Considerations

### DNS Rebinding Protection

The loopback listener checks the Host header on MCP routes. Both HTTP transports apply the same Origin rules described in [HTTP Access](#http-access).

### Session Management

- Session IDs are generated using cryptographically secure UUIDs
- Sessions are automatically cleaned up when connections close
- Invalid session IDs are rejected with appropriate error responses

## Migration Guide

### From Stdio to HTTP

1. **Update client configuration** to use HTTP endpoints instead of stdio
2. **Handle session management** for stateful operations
3. **Implement proper error handling** for HTTP-specific errors
4. **Consider CORS requirements** for browser-based clients

### From SSE to Streamable HTTP

1. **Update protocol version** from `2024-11-05` to `2025-03-26`
2. **Use unified `/mcp` endpoint** instead of separate `/sse` and `/messages`
3. **Implement session ID handling** in request headers
4. **Update client to handle** both streaming and direct responses

## Troubleshooting

### Common Issues

1. **Port already in use**: Change the port using `--port` option
2. **CORS errors**: Configure allowed origins in production
3. **Session not found**: Ensure session ID is properly included in headers
4. **Connection timeouts**: Check network configuration and firewall 

### Debug Mode

Enable detailed logging:

```bash
XHS_ENABLE_LOGGING=true npx xhs-mcp mcp --mode http
```

### Health Check

Always verify server status:

```bash
curl http://localhost:3000/health
```
