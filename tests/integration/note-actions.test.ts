import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNoteReference } from '../../src/core/feeds/note-reference';
import { ToolHandlers } from '../../src/server/handlers/tool.handlers';

const id = 'abcdef123456789012345678';
const url = `https://www.xiaohongshu.com/explore/${id}?xsec_token=a%252Fb&xsec_source=pc_search`;

test('normalizes trusted URLs and preserves an explicit legacy pair', () => {
  assert.deepEqual(parseNoteReference({ noteUrl: url }), {
    feedId: id,
    xsecToken: 'a%2Fb',
    xsecSource: 'pc_search',
  });
  assert.deepEqual(parseNoteReference({ feedId: 'fixture-id', xsecToken: 'token' }), {
    feedId: 'fixture-id',
    xsecToken: 'token',
  });
  for (const noteUrl of [
    url.replace('www.xiaohongshu.com', 'www.xiaohongshu.com.example.org'),
    url.replace('www.xiaohongshu.com', 'user@www.xiaohongshu.com'),
    url.replace('www.xiaohongshu.com', 'www.xiaohongshu.com:8443'),
  ]) {
    assert.throws(() => parseNoteReference({ noteUrl }), { errorCode: 'InvalidNoteReference' });
  }
  assert.throws(() => parseNoteReference({ noteUrl: url, xsecToken: 'other' }), {
    errorCode: 'InvalidNoteReference',
  });
});

test('MCP rejects conflicting deletion targets before calling the delete service', async () => {
  const response = await new ToolHandlers().handleToolRequest('xhs_delete_note', {
    note_id: id,
    last_published: true,
  });
  assert.equal(response.isError, true);
  assert.match(JSON.stringify(response.content), /exactly one/i);
});

test('CLI exposes read and validates destructive targets and transport options', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = (args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/cli.ts', ...args], {
      encoding: 'utf8',
      timeout: 10_000,
    });
  const read = cli(['read', '--help']);
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /--comment-limit/);
  const deletion = cli(['usernote', 'delete', '--note-id', id, '--last-published']);
  assert.equal(deletion.status, 1, deletion.stderr);
  assert.equal(JSON.parse(deletion.stdout).code, 'InvalidDeleteTarget');
  const mode = cli(['mcp', '--mode', 'typo']);
  assert.equal(mode.status, 1, mode.stderr);
  assert.match(mode.stderr, /typo/);
  const port = cli(['mcp', '--mode', 'http', '--port', '3000junk']);
  assert.equal(port.status, 1, port.stderr);
  assert.match(port.stderr, /HTTP port/);
});

test('reading failures do not include access tokens in MCP error data', async () => {
  const { FeedService } = await import('../../src/core/feeds/feed.service');
  const { BrowserManager } = await import('../../src/core/browser/browser.manager');
  const { getConfig } = await import('../../src/shared/config');
  const { BrowserNavigationError } = await import('../../src/shared/errors');
  const manager = new BrowserManager(getConfig());
  manager.createPage = async () => ({ close: async () => {} }) as import('puppeteer').Page;
  manager.navigateWithRetry = async (_page, target) => {
    throw new BrowserNavigationError(`Timed out at ${target}`, { url: target }, new Error(target));
  };
  await assert.rejects(
    new FeedService(getConfig(), manager).readNote({ feedId: id, xsecToken: 'fixture-secret' }),
    (error: InstanceType<typeof BrowserNavigationError>) => {
      assert.equal(error.errorCode, 'BrowserError');
      assert.doesNotMatch(JSON.stringify(error.toJSON()), /fixture-secret|xsec_token/);
      return true;
    }
  );
});
