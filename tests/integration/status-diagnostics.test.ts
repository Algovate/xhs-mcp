import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthService } from '../../src/core/auth/auth.service';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { getConfig } from '../../src/shared/config';
import { saveCookies } from '../../src/shared/cookies';
import { ResourceHandlers } from '../../src/server/handlers/resource.handlers';
import { XHS_TOOL_SCHEMAS } from '../../src/server/schemas/tool.schemas';

test('local status distinguishes missing, corrupt and usable saved cookies without a browser', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'xhs-status-'));
  const cookiePath = join(folder, 'cookies.json');
  const config = getConfig();
  const manager = new BrowserManager(config);
  manager.createPage = async () => {
    throw new Error('browser must not be used');
  };
  const auth = new AuthService(
    { ...config, paths: { ...config.paths, cookiesFile: cookiePath } },
    manager
  );
  try {
    assert.deepEqual(auth.checkLocalStatus(), { success: true, savedSession: 'missing' });
    await writeFile(cookiePath, '{');
    assert.deepEqual(auth.checkLocalStatus(), { success: false, savedSession: 'unreadable' });
    saveCookies(
      [{ name: 'web_session', value: 'sample', domain: '.xiaohongshu.com', path: '/' }],
      cookiePath
    );
    assert.deepEqual(auth.checkLocalStatus(), { success: true, savedSession: 'present' });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('status resource reports the registered tool count without probing online login', async (t) => {
  const online = t.mock.method(AuthService.prototype, 'checkStatus', async () => {
    throw new Error('online check must not run');
  });
  const status = JSON.parse(await new ResourceHandlers().getStatusResource());
  assert.equal(status.capabilities.toolsAvailable, XHS_TOOL_SCHEMAS.length);
  assert.equal(typeof status.authentication.savedSession, 'string');
  assert.equal(typeof status.cookies.fileExists, 'boolean');
  assert.equal(typeof status.cookies.cookieCount, 'number');
  assert.equal(status.authentication.loggedIn, undefined);
  assert.equal(online.mock.callCount(), 0);
});

test('status resource still reports an existing file when saved cookies are corrupt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xhs-status-corrupt-'));
  const cookiePath = join(directory, 'cookies.json');
  const config = getConfig();
  const { setConfig } = await import('../../src/shared/config');
  try {
    await writeFile(cookiePath, '{');
    setConfig({ ...config, paths: { ...config.paths, cookiesFile: cookiePath } });
    const status = JSON.parse(await new ResourceHandlers().getStatusResource());
    assert.equal(status.authentication.savedSession, 'unreadable');
    assert.deepEqual(status.cookies, { fileExists: true, cookieCount: 0 });
  } finally {
    setConfig(config);
    await rm(directory, { recursive: true, force: true });
  }
});
