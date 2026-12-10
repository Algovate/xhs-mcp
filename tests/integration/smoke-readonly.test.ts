import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('read-only smoke requests only declared read tools and keeps credentials out of output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xhs-readonly-smoke-'));
  const fixture = join(dir, 'server.cjs');
  try {
    await writeFile(
      fixture,
      `
      const payloads = {
        xhs_auth_status: { success: true, loggedIn: true },
        xhs_search_note: { success: true, feeds: [{ id: '0123456789abcdef01234567', xsecToken: 'secret-demo' }] },
        xhs_get_note_detail: { success: true, detail: { note: { title: 'Private test' } } },
        xhs_get_self_profile: { success: true, data: { userId: '1123456789abcdef01234567' } },
        xhs_get_public_profile: { success: true },
        xhs_get_author_notes: { success: true },
        xhs_list_favorites: { success: true },
        xhs_search_topics: { success: true },
      };
      const tools = Object.keys(payloads).map((name) => ({ name, inputSchema: { type: 'object' } }));
      const lines = require('node:readline').createInterface({ input: process.stdin });
      lines.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.id === undefined) return;
        let result;
        if (msg.method === 'initialize') result = { protocolVersion: msg.params.protocolVersion, serverInfo: { name: 'fixture', version: '1.0.0' }, capabilities: { tools: {} } };
        if (msg.method === 'tools/list') result = { tools };
        if (msg.method === 'tools/call') {
          const payload = payloads[msg.params.name];
          if (!payload || JSON.stringify(msg.params.arguments).includes('secret-demo')) process.exit(2);
          result = { content: [{ type: 'text', text: JSON.stringify(payload) }] };
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      });
    `
    );
    const smoke = spawnSync(
      process.execPath,
      ['scripts/smoke-readonly.js', '--keyword', 'fixture', '--bin', fixture],
      { encoding: 'utf8', timeout: 10_000 }
    );
    assert.equal(smoke.status, 0, smoke.stderr);
    assert.doesNotMatch(smoke.stdout, /secret-demo|Private test/);
    const report = JSON.parse(smoke.stdout);
    assert.equal(report.length, 8);
    assert(report.every(({ status }: { status: string }) => status === 'passed'));

    const source = await readFile(fixture, 'utf8');
    await writeFile(
      fixture,
      source.replace('const tools =', 'delete payloads.xhs_auth_status; const tools =')
    );
    const missingAuth = spawnSync(
      process.execPath,
      ['scripts/smoke-readonly.js', '--keyword', 'fixture', '--bin', fixture],
      { encoding: 'utf8', timeout: 10_000 }
    );
    assert.equal(missingAuth.status, 1, missingAuth.stdout);
    assert.deepEqual(JSON.parse(missingAuth.stdout), [
      { tool: 'xhs_auth_status', status: 'failed', code: 'RequiredToolUnavailable' },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
