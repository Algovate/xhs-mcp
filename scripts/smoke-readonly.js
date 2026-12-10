import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const { values } = parseArgs({
  options: { keyword: { type: 'string' }, bin: { type: 'string' }, help: { type: 'boolean' } },
});
if (values.help) {
  console.log('Usage: node scripts/smoke-readonly.js --keyword <keyword> [--bin <path>]');
} else if (!values.keyword?.trim()) {
  console.error('Provide a search keyword with --keyword.');
  process.exitCode = 2;
} else {
  await run(values.keyword.trim(), resolve(values.bin ?? 'dist/xhs-mcp.cjs'));
}

async function run(keyword, executable) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [executable, 'mcp'],
    stderr: 'ignore',
  });
  const client = new Client({ name: 'xhs-readonly-smoke', version: '1.0.0' });
  const report = [];
  let names = new Set();
  const required = new Set(['xhs_auth_status', 'xhs_search_note', 'xhs_get_note_detail']);

  function skip(name, reason) {
    report.push({ tool: name, status: 'skipped', reason });
  }

  async function check(name, args = {}) {
    if (!names.has(name)) {
      if (required.has(name)) {
        report.push({ tool: name, status: 'failed', code: 'RequiredToolUnavailable' });
      } else {
        skip(name, 'tool_unavailable');
      }
      return undefined;
    }
    try {
      const response = await client.callTool({ name, arguments: args }, undefined, {
        timeout: 60_000,
      });
      const text = response.content.find(({ type }) => type === 'text')?.text;
      const payload = JSON.parse(text ?? 'null');
      if (response.isError || payload?.success !== true) {
        const code = payload?.error;
        report.push({
          tool: name,
          status: 'failed',
          code: typeof code === 'string' && /^\w+$/.test(code) ? code : 'ToolError',
        });
        return undefined;
      }
      report.push({ tool: name, status: 'passed' });
      return payload;
    } catch {
      report.push({ tool: name, status: 'failed', code: 'MCPRequestFailed' });
      return undefined;
    }
  }

  try {
    await client.connect(transport, { timeout: 10_000 });
    const { tools } = await client.listTools({}, { timeout: 10_000 });
    names = new Set(tools.map(({ name }) => name));
    const session = await check('xhs_auth_status');
    if (!session?.loggedIn) {
      if (session) {
        Object.assign(report.at(-1), { status: 'failed', code: 'NotLoggedIn' });
      }
    } else {
      const search = await check('xhs_search_note', { keyword });
      const noteId = search?.feeds?.find(
        ({ id }) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
      )?.id;
      if (noteId || !names.has('xhs_get_note_detail')) {
        await check('xhs_get_note_detail', { feed_id: noteId, comment_limit: 1 });
      } else skip('xhs_get_note_detail', 'search_returned_no_usable_note');

      const self = await check('xhs_get_self_profile');
      const userId = self?.data?.userId;
      if (typeof userId === 'string') {
        await check('xhs_get_public_profile', { user_id: userId });
        await check('xhs_get_author_notes', { user_id: userId, limit: 2 });
      } else {
        skip('xhs_get_public_profile', 'account_identity_unavailable');
        skip('xhs_get_author_notes', 'account_identity_unavailable');
      }
      await check('xhs_list_favorites', { limit: 2 });
      await check('xhs_search_topics', { keyword, limit: 2 });
    }
  } catch {
    report.push({ tool: 'mcp', status: 'failed', code: 'MCPConnectionFailed' });
  } finally {
    await transport.close().catch(() => {});
    console.log(JSON.stringify(report, null, 2));
    if (!report.length || report.some(({ status }) => status === 'failed')) process.exitCode = 1;
  }
}
