import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { AuthService } from '../../src/core/auth/auth.service';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { getConfig, setConfig } from '../../src/shared/config';
import { getCookiesFilePath, loadCookies } from '../../src/shared/cookies';

let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

const loggedIn =
  '<div class="main-container"><div class="user"><div class="link-wrapper"><div class="channel"></div></div></div></div>';
const qr =
  '<div class="login-container"><img class="qrcode-img" width="50" height="50" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div>';

class Fixture extends BrowserManager {
  pages: Page[] = [];
  saves = 0;

  constructor(private readonly html: string = qr) {
    super();
  }

  override async createPage() {
    const page = await browser.newPage();
    this.pages.push(page);
    await page.setRequestInterception(true);
    page.on('request', (request) =>
      request.isNavigationRequest()
        ? request.respond({ contentType: 'text/html', body: this.html })
        : request.abort()
    );
    return page;
  }

  override async saveCookiesFromPage(_page: Page, shouldSave = () => true) {
    if (shouldSave()) this.saves++;
  }
}

async function waitUntil(predicate: () => boolean) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (predicate()) return;
    await delay(25);
  }
  assert(predicate());
}

test('an authenticated account needs no QR code', async () => {
  const fixture = new Fixture(loggedIn);
  assert.deepEqual(await new AuthService(getConfig(), fixture).getLoginQrcode(), {
    status: 'logged_in',
  });
  assert.equal(fixture.pages[0].isClosed(), true);
});

test('concurrent callers share a QR code and scanning saves the session once', async () => {
  const fixture = new Fixture();
  const service = new AuthService(getConfig(), fixture);
  const [first, second] = await Promise.all([
    service.getLoginQrcode(undefined, 2000),
    service.getLoginQrcode(),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.status, 'pending');
  if (first.status === 'pending') assert(first.png.startsWith('iVBOR'));
  assert.equal(fixture.pages.length, 1);
  await fixture.pages[0].evaluate((html) => {
    document.body.innerHTML = html;
  }, loggedIn);
  await waitUntil(() => fixture.pages[0].isClosed());
  assert.equal(fixture.saves, 1);
});

test('expiry releases the browser page without saving cookies', async () => {
  const fixture = new Fixture();
  await new AuthService(getConfig(), fixture).getLoginQrcode(undefined, 100);
  await waitUntil(() => fixture.pages[0].isClosed());
  assert.equal(fixture.saves, 0);
});

test('logout cancels pending QR login and a new QR gets a separate page', async () => {
  const original = getConfig();
  const dir = await mkdtemp(join(tmpdir(), 'xhs-qrcode-test-'));
  const cookiesFile = join(dir, 'cookies.json');
  const config = { ...original, paths: { ...original.paths, appDataDir: dir, cookiesFile } };
  setConfig(config);

  try {
    await writeFile(cookiesFile, '[]');
    const fixture = new Fixture();
    const service = new AuthService(config, fixture);
    await service.getLoginQrcode(undefined, 2000);
    assert.equal((await service.logout()).success, true);
    await waitUntil(() => fixture.pages[0].isClosed());
    assert.equal(fixture.saves, 0);
    assert.equal((await service.getLoginQrcode(undefined, 2000)).status, 'pending');
    assert.equal(fixture.pages.length, 2);
    await fixture.pages[1].evaluate((html) => {
      document.body.innerHTML = html;
    }, loggedIn);
    await waitUntil(() => fixture.pages[1].isClosed());
    assert.equal(fixture.saves, 1);
  } finally {
    setConfig(original);
    await rm(dir, { recursive: true, force: true });
  }
});

test('browser pages have isolated cookie storage', async () => {
  const manager = new BrowserManager(getConfig());
  try {
    const first = await manager.createPage(true, undefined, false);
    const second = await manager.createPage(true, undefined, false);
    const url = 'https://www.xiaohongshu.com/';
    await first.setCookie({ name: 'fixture', value: '1', url });
    assert(!(await second.cookies(url)).some(({ name }) => name === 'fixture'));
  } finally {
    await manager.cleanup();
  }
});

test('saving a browser context preserves both XiaoHongShu hosts and honors logout', async () => {
  const original = getConfig();
  const dir = await mkdtemp(join(tmpdir(), 'xhs-cookie-test-'));
  const cookiesFile = join(dir, 'cookies.json');
  const config = { ...original, paths: { ...original.paths, appDataDir: dir, cookiesFile } };
  setConfig(config);
  const manager = new BrowserManager(config);
  try {
    const page = await manager.createPage(true, undefined, false);
    await page.setCookie(
      { name: 'explore', value: '1', url: 'https://www.xiaohongshu.com/' },
      { name: 'creator', value: '1', url: 'https://creator.xiaohongshu.com/' },
      { name: 'unrelated', value: '1', url: 'https://example.com/' }
    );
    await manager.saveCookiesFromPage(page);
    const activeFile = getCookiesFilePath();
    assert.deepEqual(
      JSON.parse(await readFile(activeFile, 'utf8'))
        .map(({ name }: { name: string }) => name)
        .sort(),
      ['creator', 'explore']
    );
    assert.equal(
      (await new AuthService(config, new BrowserManager(config)).logout()).success,
      true
    );
    await manager.saveCookiesFromPage(page);
    await assert.rejects(readFile(activeFile), { code: 'ENOENT' });
    assert.equal(loadCookies(), null);

    const fresh = await manager.createPage(true, undefined, false);
    await fresh.setCookie({ name: 'fresh', value: '1', url: 'https://www.xiaohongshu.com/' });
    await manager.saveCookiesFromPage(fresh);
    await manager.saveCookiesFromPage(page);
    assert.deepEqual(
      loadCookies()?.map(({ name }) => name),
      ['fresh']
    );
  } finally {
    await manager.cleanup();
    setConfig(original);
    await rm(dir, { recursive: true, force: true });
  }
});

test('logout interrupts initial QR navigation', async () => {
  let startNavigation!: () => void;
  const navigationStarted = new Promise<void>((resolve) => {
    startNavigation = resolve;
  });
  class HangingNavigation extends BrowserManager {
    page?: Page;

    override async createPage() {
      const page = await browser.newPage();
      this.page = page;
      await page.setRequestInterception(true);
      page.on('request', () => startNavigation());
      return page;
    }
  }
  const original = getConfig();
  const dir = await mkdtemp(join(tmpdir(), 'xhs-qrcode-cancel-'));
  const config = {
    ...original,
    paths: { ...original.paths, cookiesFile: join(dir, 'cookies.json') },
  };
  const fixture = new HangingNavigation(config);
  try {
    const service = new AuthService(config, fixture);
    const pending = assert.rejects(service.getLoginQrcode());
    await navigationStarted;
    assert.equal((await service.logout()).success, true);
    await waitUntil(() => fixture.page?.isClosed() === true);
    await pending;
  } finally {
    await fixture.page?.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('an independent logout invalidates a cached QR code', async () => {
  const original = getConfig();
  const dir = await mkdtemp(join(tmpdir(), 'xhs-qrcode-shared-'));
  const config = {
    ...original,
    paths: { ...original.paths, cookiesFile: join(dir, 'cookies.json') },
  };
  const fixture = new Fixture();
  const service = new AuthService(config, fixture);
  try {
    const first = await service.getLoginQrcode();
    assert.equal((await new AuthService(config).logout()).success, true);
    const next = await service.getLoginQrcode();
    assert.equal(first.status, 'pending');
    assert.equal(next.status, 'pending');
    assert.equal(fixture.pages.length, 2);
    await waitUntil(() => fixture.pages[0].isClosed());
  } finally {
    await service.logout();
    await rm(dir, { recursive: true, force: true });
  }
});

test('an independent logout invalidates a QR screenshot in flight', async () => {
  let startScreenshot!: () => void;
  let releaseScreenshot!: () => void;
  const screenshotStarted = new Promise<void>((resolve) => {
    startScreenshot = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseScreenshot = resolve;
  });
  class PausedScreenshot extends Fixture {
    override async createPage() {
      const page = await super.createPage();
      const find = page.$.bind(page);
      page.$ = async (selector) => {
        const handle = await find(selector);
        if (handle && String(selector).includes('qrcode-img')) {
          const capture = handle.screenshot.bind(handle);
          handle.screenshot = async (...args) => {
            startScreenshot();
            await released;
            return capture(...args);
          };
        }
        return handle;
      };
      return page;
    }
  }

  const original = getConfig();
  const dir = await mkdtemp(join(tmpdir(), 'xhs-qrcode-screenshot-'));
  const config = {
    ...original,
    paths: { ...original.paths, cookiesFile: join(dir, 'cookies.json') },
  };
  const fixture = new PausedScreenshot();
  try {
    const service = new AuthService(config, fixture);
    const pending = assert.rejects(service.getLoginQrcode(), /Request a new QR code/i);
    await screenshotStarted;
    assert.equal((await new AuthService(config).logout()).success, true);
    releaseScreenshot();
    await pending;
    assert.equal(fixture.pages[0].isClosed(), true);
  } finally {
    releaseScreenshot();
    await fixture.pages[0]?.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
