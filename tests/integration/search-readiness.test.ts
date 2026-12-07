import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser } from 'puppeteer';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { FeedService } from '../../src/core/feeds/feed.service';
import { getConfig } from '../../src/shared/config';

let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

class SearchFixture extends BrowserManager {
  constructor(
    private readonly script: string,
    private readonly reply: object = {}
  ) {
    super();
  }

  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.isNavigationRequest()) {
        return request.respond({
          contentType: 'text/html',
          body: '<script>' + this.script + '</script>',
        });
      }
      if (path === '/api/sns/web/v1/search/notes') {
        return request.respond({
          contentType: 'application/json',
          body: JSON.stringify(this.reply),
        });
      }
      return request.abort();
    });
    return page;
  }
}
const request =
  "fetch('/api/sns/web/v1/search/notes', { method: 'POST', body: JSON.stringify({ keyword: 'test', page: 1 }) })";

function search(script: string, reply?: object) {
  const config = getConfig();
  return new FeedService(
    { ...config, browser: { ...config.browser, defaultTimeout: 700 } },
    new SearchFixture(script, reply)
  ).searchFeeds('test');
}

test('ignores stale feed IDs after the new search response', async () => {
  const result = await search(
    `
    const search = { searchContext: { _value: { keyword: 'test' } }, state: { _value: 'success' }, feeds: { _value: [{ id: 'overlap' }, { id: 'old' }] } };
    window.__INITIAL_STATE__ = { search };
    ${request}.then(() => setTimeout(() => {
      search.searchContext._value.keyword = 'test';
      search.feeds._value = [{ id: 'overlap' }, { id: 'new' }];
      search.state._value = 'success';
    }, 180));
  `,
    { success: true, code: 0, data: { items: [{ id: 'overlap' }, { id: 'new' }] } }
  );
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['overlap', 'new']
  );
});

test('returns empty only after the corresponding request confirms it', async () => {
  const result = await search(
    `
    window.__INITIAL_STATE__ = { search: { state: 'error', feeds: { _value: [] } } };
    ${request};
  `,
    { success: true, code: 0, data: { has_more: false } }
  );
  assert.equal(result.count, 0);
});

test('reports search backend failure', async () => {
  await assert.rejects(
    search(
      `
    window.__INITIAL_STATE__ = { search: { state: 'error', feeds: { _value: [] } } };
    ${request};
  `,
      { success: false, code: -1 }
    ),
    { errorCode: 'SearchRequestError' }
  );
});

for (const [path, errorCode] of [
  ['/login', 'AuthenticationError'],
  ['/website-login/captcha', 'PageVerificationRequired'],
]) {
  test('detects delayed redirect to ' + path, async () => {
    await assert.rejects(search(`setTimeout(() => history.pushState({}, '', '${path}'), 100)`), {
      errorCode,
    });
  });
}

test('reports timeout for an initial empty loading state', async () => {
  await assert.rejects(
    search("window.__INITIAL_STATE__ = { search: { state: 'loading', feeds: { _value: [] } } }"),
    { errorCode: 'SearchTimeoutError' }
  );
});
