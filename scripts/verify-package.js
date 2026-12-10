import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(process.argv[2] ?? '.');
const metadata = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const executable = resolve(root, metadata.bin['xhs-mcp']);

execFileSync(process.execPath, [executable, '--help'], { timeout: 10_000 });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [executable, 'mcp'],
  stderr: 'inherit',
});
const client = new Client({ name: 'xhs-mcp-package-check', version: '1.0.0' });
try {
  await client.connect(transport, { timeout: 10_000 });
  assert.equal(client.getServerVersion()?.version, metadata.version);
  const { tools } = await client.listTools({}, { timeout: 10_000 });
  assert(tools.some(({ name }) => name === 'xhs_auth_qrcode'));
  assert(tools.some(({ name }) => name === 'xhs_publish_content'));
} finally {
  await transport.close();
}
