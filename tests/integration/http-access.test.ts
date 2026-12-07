import assert from 'node:assert/strict';
import { get } from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { XHSHTTPMCPServer } from '../../src/server/http.server';

test('rejects a non-loopback listener without a token', () => {
  assert.throws(() => new XHSHTTPMCPServer(0, { host: '0.0.0.0' }), /XHS_MCP_AUTH_TOKEN/);
});

test('restricts Host and browser Origin on the default listener', async () => {
  const server = new XHSHTTPMCPServer(0);
  await server.start();
  try {
    const address = server.address;
    assert(address && typeof address !== 'string');
    assert.equal(address.address, '127.0.0.1');
    const url = `http://127.0.0.1:${address.port}`;
    const rejectedHost = await new Promise<number | undefined>((resolve, reject) => {
      get(url + '/mcp', { headers: { Host: 'unknown.example' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(rejectedHost, 403);
    assert.equal(
      (await fetch(url + '/mcp', { headers: { Origin: 'https://unknown.example' } })).status,
      403
    );
    assert.equal((await fetch(url + '/health')).status, 200);
  } finally {
    await server.stop();
  }
});

test('requires a token on all transports and accepts a valid SDK session', async () => {
  const origin = 'https://client.example';
  const server = new XHSHTTPMCPServer(0, {
    authToken: 'valid-test-token',
    allowedOrigins: [origin],
  });
  await server.start();
  try {
    const address = server.address;
    assert(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}`;
    for (const [path, method] of [
      ['/mcp', 'POST'],
      ['/mcp', 'GET'],
      ['/mcp', 'DELETE'],
      ['/sse', 'GET'],
      ['/messages', 'POST'],
    ]) {
      for (const authorization of [undefined, 'Bearer wrong']) {
        const headers = authorization ? { Authorization: authorization } : {};
        const response = await fetch(url + path, { method, headers });
        assert.equal(response.status, 401, path);
        assert.equal(response.headers.get('www-authenticate'), 'Bearer');
      }
    }
    const preflight = await fetch(url + '/mcp', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    const client = new Client({ name: 'test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer valid-test-token' } },
    });
    try {
      await client.connect(transport);
      assert((await client.listTools()).tools.some((tool) => tool.name === 'xhs_publish_content'));
      const denied = await fetch(url + '/mcp', {
        method: 'DELETE',
        headers: { 'Mcp-Session-Id': transport.sessionId! },
      });
      assert.equal(denied.status, 401);
      await transport.terminateSession();
    } finally {
      await client.close();
    }
  } finally {
    await server.stop();
  }
});
