import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(process.argv[2] ?? '.');
const metadata = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const executable = resolve(root, metadata.bin['xhs-mcp']);

const help = execFileSync(process.execPath, [executable, '--help'], {
  timeout: 10_000,
  encoding: 'utf8',
});
for (const command of ['whoami', 'user', 'user-posts', 'favorites', 'topics']) {
  assert.match(help, new RegExp('^\\s+' + command + '\\s', 'm'));
}
assert.match(
  execFileSync(process.execPath, [executable, 'read', '--help'], {
    timeout: 10_000,
    encoding: 'utf8',
  }),
  /--comment-limit/
);
assert.match(
  execFileSync(process.execPath, [executable, 'status', '--help'], {
    timeout: 10_000,
    encoding: 'utf8',
  }),
  /--local/
);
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
  const advertised = new Set(tools.map(({ name }) => name));
  for (const tool of [
    'xhs_auth_qrcode',
    'xhs_publish_content',
    'xhs_get_self_profile',
    'xhs_get_public_profile',
    'xhs_get_author_notes',
    'xhs_list_favorites',
    'xhs_search_topics',
  ])
    assert(advertised.has(tool), `Missing tool: ${tool}`);
} finally {
  await transport.close();
}
