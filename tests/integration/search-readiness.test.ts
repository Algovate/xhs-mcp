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
    private readonly reply: object | ((request: Record<string, unknown>) => object) = {}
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
          contentType: 'text/html; charset=utf-8',
          body: '<script>' + this.script + '</script>',
        });
      }
      if (path === '/api/sns/web/v1/search/notes') {
        return request.respond({
          contentType: 'application/json',
          body: JSON.stringify(
            typeof this.reply === 'function'
              ? this.reply(JSON.parse(request.postData() ?? '{}'))
              : this.reply
          ),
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

test('applies each filter and returns only the final refreshed result', async () => {
  const requests: Record<string, unknown>[] = [];
  const fixture = new SearchFixture(
    `
    document.addEventListener('DOMContentLoaded', () => {
      const feeds = { _value: [] };
      window.__INITIAL_STATE__ = { search: { feeds } };
      const selected = {};
      document.body.innerHTML = \`
        <div class="filter">筛选</div>
        <div class="filter-panel" hidden>
          <div class="filters"><span>排序依据</span><div class="tags" hidden>最新</div><div class="tags" data-key="sort">最新</div></div>
          <div class="filters"><span>笔记类型</span><div class="tags" data-key="type">视频</div></div>
          <div class="filters"><span>发布时间</span><div class="tags" data-key="time">一周内</div></div>
        </div>\`;
      const panel = document.querySelector('.filter-panel');
      document.querySelector('.filter').onmouseenter = () => { panel.hidden = false; };
      function load() {
        fetch('/api/sns/web/v1/search/notes', {
          method: 'POST',
          body: JSON.stringify({ keyword: 'test', page: 1, ...selected }),
        }).then((response) => response.json()).then((reply) => {
          setTimeout(() => { feeds._value = reply.data.items; }, 60);
        });
      }
      panel.onclick = (e) => {
        selected[e.target.dataset.key] = e.target.textContent.trim();
        panel.hidden = true;
        load();
      };
      load();
    });
  `,
    (request) => {
      requests.push(request);
      return {
        success: true,
        code: 0,
        data: {
          items: [
            { id: ['sort', 'type', 'time'].map((key) => request[key] || 'default').join('/') },
          ],
        },
      };
    }
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
    note_type: '视频',
    publish_time: '一周内',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['最新/视频/一周内']
  );
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.at(-1), {
    keyword: 'test',
    page: 1,
    sort: '最新',
    type: '视频',
    time: '一周内',
  });
});

test('rejects invalid filters before opening the browser', async () => {
  const fixture = new SearchFixture('');
  fixture.createPage = async () => {
    throw new Error('Browser should not open');
  };
  await assert.rejects(
    new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
      note_type: 'unknown',
    }),
    { errorCode: 'InvalidSearchFilters' }
  );
});
