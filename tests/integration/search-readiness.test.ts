import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCookieScope, loadCookies, saveCookies } from '../../src/shared/cookies';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer';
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
    private readonly reply: object | ((request: Record<string, unknown>) => object) = {},
    private readonly scriptForDetail?: (url: URL) => string,
    private readonly cookieForDetail?: () => string | undefined
  ) {
    super();
  }

  protected newFixturePage() {
    return browser.newPage();
  }

  override async createPage() {
    const page = await this.newFixturePage();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      const path = url.pathname;
      if (request.isNavigationRequest()) {
        const cookie = path.startsWith('/explore/') ? this.cookieForDetail?.() : undefined;
        return request.respond({
          ...(cookie && { headers: { 'set-cookie': cookie } }),
          contentType: 'text/html; charset=utf-8',
          body:
            '<script>' +
            (path.startsWith('/explore/') ? this.scriptForDetail?.(url) : this.script) +
            '</script>',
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

const FILTER_FIXTURE = `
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
          setTimeout(() => { feeds._value = reply.data.items; }, 260);
        });
      }
      panel.onclick = (e) => {
        selected[e.target.dataset.key] = e.target.textContent.trim();
        panel.hidden = true;
        load();
      };
      load();
    });
  `;

test('applies each filter and returns only the final refreshed result', async () => {
  const requests: Record<string, unknown>[] = [];
  const fixture = new SearchFixture(FILTER_FIXTURE, (request) => {
    requests.push(request);
    return {
      success: true,
      code: 0,
      data: {
        items: [{ id: ['sort', 'type', 'time'].map((key) => request[key] || 'default').join('/') }],
      },
    };
  });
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

test('waits for the new item order even when sorting returns the same notes', async () => {
  const fixture = new SearchFixture(FILTER_FIXTURE, (request) => ({
    success: true,
    code: 0,
    data: { items: (request.sort ? ['b', 'a'] : ['a', 'b']).map((id) => ({ id })) },
  }));
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['b', 'a']
  );
});

test('waits for the new access token when filtered notes have the same IDs and order', async () => {
  const fixture = new SearchFixture(FILTER_FIXTURE, (request) => ({
    success: true,
    code: 0,
    data: { items: [{ id: 'a', xsecToken: request.sort ? 'fresh-token' : 'old-token' }] },
  }));
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.equal(Reflect.get(result.feeds[0], 'xsecToken'), 'fresh-token');
});

test('accepts a settled note-type refresh when the site changes result order', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace(
      'feeds._value = reply.data.items;',
      'feeds._value = [...reply.data.items].reverse();'
    ),
    (request) => ({
      success: true,
      code: 0,
      data: { items: (request.type ? ['c', 'b'] : ['a']).map((id) => ({ id })) },
    })
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    note_type: '视频',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['b', 'c']
  );
});

test('ignores a later request with the same keyword and previous filters', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace('function load() {', 'function load(filters = selected) {')
      .replace('...selected', '...filters')
      .replace(
        'setTimeout(() => { feeds._value = reply.data.items; }, 260);',
        'setTimeout(() => { feeds._value = reply.data.items; }, filters.sort ? 240 : 0);'
      )
      .replace(
        'panel.hidden = true;\n        load();',
        'panel.hidden = true;\n        load();\n        setTimeout(() => load({}), 50);'
      ),
    (request) => ({
      success: true,
      code: 0,
      data: { items: [{ id: request.sort ? 'sorted' : 'default' }] },
    })
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['sorted']
  );
});

test('recognizes a complete response containing only non-note suggestions as empty', async () => {
  const result = await search(
    `window.__INITIAL_STATE__ = { search: { state: 'error', feeds: { _value: [] } } }; ${request};`,
    {
      success: true,
      code: 0,
      data: { has_more: false, items: [{ id: 'suggestion', model_type: 'rec_query' }] },
    }
  );
  assert.deepEqual(result.feeds, []);
});

test('ignores a request with the previous filters before the new filter request starts', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace('function load() {', 'function load(filters = selected) {')
      .replace('...selected', '...filters')
      .replace(
        'panel.hidden = true;\n        load();',
        'panel.hidden = true;\n        load({});\n        setTimeout(load, 50);'
      ),
    (request) => ({
      success: true,
      code: 0,
      data: { items: [{ id: request.sort ? 'sorted' : 'default' }] },
    })
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['sorted']
  );
});

test('matches native filter tags and ignores a different sort started first', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace('function load() {', 'function load(sort) {')
      .replace('...selected', "filters: sort ? [{ type: 'sort_type', tags: [sort] }] : []")
      .replace(
        'panel.hidden = true;\n        load();',
        "panel.hidden = true;\n        load('popularity_descending');\n        setTimeout(() => load('time_descending'), 60);"
      ),
    (request) => {
      const filters = request.filters as { type: string; tags: string[] }[];
      return {
        success: true,
        code: 0,
        data: { items: [{ id: filters[0]?.tags[0] ?? 'default' }] },
      };
    }
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['time_descending']
  );
});

test('waits for the page to apply updated note titles even when IDs and tokens are unchanged', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace(
      'feeds._value = reply.data.items;',
      'feeds._value = reply.data.items.map((item) => ({ id:item.id, xsecToken:item.xsec_token, noteCard:{ displayTitle:item.note_card.display_title } }));'
    ),
    (request) => ({
      success: true,
      code: 0,
      data: {
        items: [
          {
            id: 'same',
            xsec_token: 'same-token',
            note_card: { display_title: request.sort ? 'New title' : 'Old title' },
          },
        ],
      },
    })
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.equal(Reflect.get(result.feeds[0], 'noteCard').displayTitle, 'New title');
});

test('rejects extra filters when a background request also matches the requested sort', async () => {
  const fixture = new SearchFixture(
    FILTER_FIXTURE.replace('function load() {', 'function load(extra) {')
      .replace('...selected', '...selected, ...(extra ? { note_type: 1 } : {})')
      .replace(
        'feeds._value = reply.data.items; }, 260)',
        'feeds._value = reply.data.items; }, extra ? 0 : 260)'
      )
      .replace(
        'panel.hidden = true;\n        load();',
        'panel.hidden = true;\n        load(true);\n        setTimeout(load, 300);'
      ),
    (request) => ({
      success: true,
      code: 0,
      data: {
        items: [{ id: request.note_type ? 'video-only' : request.sort ? 'all-sorted' : 'default' }],
      },
    })
  );
  const result = await new FeedService(getConfig(), fixture).searchFeeds('test', undefined, {
    sort_by: '最新',
  });
  assert.deepEqual(
    result.feeds.map(({ id }) => id),
    ['all-sorted']
  );
});

test('a new service reads a confirmed search result using the saved session reference', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xhs-search-read-'));
  const original = getConfig();
  const cookiePath = join(directory, 'cookies.json');
  const config = { ...original, paths: { ...original.paths, cookiesFile: cookiePath } };
  const cookies = (value: string) => [
    { name: 'web_session', value, domain: '.xiaohongshu.com', path: '/' },
  ];
  const id = '0123456789abcdef01234567';
  const item = { id, xsec_token: 'search-reference' };
  const readerTargets: string[] = [];
  let rotateOnNavigation = false;
  let rotateBrowserCookie = false;
  class ScopedSearchFixture extends SearchFixture {
    private readonly scopes = new WeakMap<Page, ReturnType<typeof getCookieScope>>();
    protected override async newFixturePage() {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.once('close', () => void context.close().catch(() => {}));
      return page;
    }
    override async createPage() {
      const scope = getCookieScope(cookiePath);
      const page = await super.createPage();
      await page.setCookie(...(loadCookies(cookiePath) ?? []));
      this.scopes.set(page, scope);
      return page;
    }
    override getPageCookieScope(page: Page) {
      return this.scopes.get(page);
    }
  }
  try {
    saveCookies(cookies('session-one'), cookiePath);
    const originalDigest = getCookieScope(cookiePath)?.credentialDigest;
    const browserForSearch = new ScopedSearchFixture(
      `
      window.__INITIAL_STATE__ = { search: { state: 'success', feeds: { _value: [${JSON.stringify(item)}] } } };
      ${request};
    `,
      { success: true, code: 0, data: { items: [item] } }
    );
    const browserForRead = new ScopedSearchFixture(
      '',
      {},
      (url) => {
        readerTargets.push(url.searchParams.get('xsec_token') ?? '');
        if (rotateOnNavigation) saveCookies(cookies('session-two'), cookiePath);
        return `window.__INITIAL_STATE__ = { note: { noteDetailMap: { "${id}": { note: { id: "${id}" } } } } };`;
      },
      () =>
        rotateBrowserCookie
          ? 'web_session=browser-replacement; Domain=xiaohongshu.com; Path=/; Secure'
          : undefined
    );

    await new FeedService(config, browserForSearch).searchFeeds('test');
    const reader = new FeedService(config, browserForRead);
    assert.equal((await reader.readNote({ feedId: id })).feedId, id);
    assert.deepEqual(readerTargets, ['search-reference']);

    rotateBrowserCookie = true;
    await assert.rejects(reader.readNote({ feedId: id }), { errorCode: 'NoteReferenceMissing' });
    assert.equal(getCookieScope(cookiePath)?.credentialDigest, originalDigest);

    rotateBrowserCookie = false;
    rotateOnNavigation = true;
    await assert.rejects(reader.readNote({ feedId: id }), { errorCode: 'NoteReferenceMissing' });
    assert.deepEqual(readerTargets, ['search-reference', 'search-reference', 'search-reference']);
    await assert.rejects(reader.readNote({ feedId: id }), { errorCode: 'NoteReferenceMissing' });
    assert.equal(readerTargets.length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
