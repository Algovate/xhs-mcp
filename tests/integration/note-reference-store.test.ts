import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NoteReferenceStore } from '../../src/core/feeds/note-reference-store';
import { deleteCookiesFile, getCookieScope, saveCookies } from '../../src/shared/cookies';

const id = 'abcdef123456789012345678';
const second = 'abcdef123456789012345679';
const cookie = (value: string) => [
  { name: 'web_session', value, domain: '.xiaohongshu.com', path: '/' },
];

test('shares references across instances, expires them and isolates changed credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xhs-note-reference-'));
  let now = 0;
  const path = join(dir, 'cookies.json');
  try {
    saveCookies(cookie('old'), path);
    const scope = getCookieScope(path)!;
    assert(scope);
    const writer = new NoteReferenceStore(path, () => now);
    const reader = new NoteReferenceStore(path, () => now);
    await Promise.all([
      writer.remember(scope, [{ id, xsecToken: 'first' }]),
      reader.remember(scope, [{ noteId: second, xsec_token: 'second' }]),
    ]);
    assert.equal((await reader.lookup(scope, id))?.xsecToken, 'first');
    assert.equal((await reader.lookup(scope, second))?.xsecToken, 'second');

    now = 24 * 60 * 60 * 1000;
    assert.equal(await reader.lookup(scope, id), undefined);
    saveCookies(cookie('new'), path);
    assert.notDeepEqual(getCookieScope(path), scope);
    await writer.remember(scope, [{ id, xsecToken: 'stale' }]);
    assert.equal(await reader.lookup(getCookieScope(path)!, id), undefined);
    assert.equal(deleteCookiesFile(path), true);
    assert.equal(await reader.lookup(scope, second), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('conflicting web sessions are not interchangeable cache scopes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xhs-ambiguous-session-'));
  const path = join(dir, 'cookies.json');
  try {
    const first = cookie('account-one')[0];
    saveCookies([first, { ...first, domain: 'www.xiaohongshu.com', value: 'account-two' }], path);
    assert.equal(getCookieScope(path), undefined);
    saveCookies([first, { ...first, domain: 'www.xiaohongshu.com' }], path);
    assert(getCookieScope(path));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
