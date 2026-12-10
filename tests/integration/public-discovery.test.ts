import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser } from 'puppeteer';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { ProfileService } from '../../src/core/profiles/profile.service';
import { FeedService } from '../../src/core/feeds/feed.service';
import { getConfig } from '../../src/shared/config';

const author = '0123456789abcdef01234567';
const other = '0123456789abcdef01234568';
const note = '1123456789abcdef01234567';
const nextNote = '1123456789abcdef01234568';
const config = getConfig();
const fixtureConfig = { ...config, browser: { ...config.browser, defaultTimeout: 450 } };
let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

type FixtureResponse = {
  state: object;
  script?: string;
  loggedIn?: boolean;
  redirect?: string;
  topicResponse?: object;
};
class Fixture extends BrowserManager {
  constructor(private readonly respond: (url: URL) => FixtureResponse) {
    super(fixtureConfig);
  }
  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      const fixture = this.respond(url);
      if (!request.isNavigationRequest()) {
        if (url.pathname === '/api/sns/web/v1/search/topics' && fixture.topicResponse) {
          return request.respond({
            contentType: 'application/json',
            body: JSON.stringify({ success: true, code: 0, data: fixture.topicResponse }),
          });
        }
        return request.abort();
      }
      if (fixture.redirect)
        return request.respond({ status: 302, headers: { location: fixture.redirect } });
      return request.respond({
        contentType: 'text/html; charset=utf-8',
        body: `${fixture.loggedIn ? '<div class="main-container"><div class="user"><div class="link-wrapper"><span class="channel"></span></div></div></div>' : ''}
          <div style="height: 4000px"></div>
          <script>window.__INITIAL_STATE__ = ${JSON.stringify(fixture.state)}; ${fixture.script ?? ''}</script>`,
      });
    });
    return page;
  }
}

function profileData(userId = author, notes: unknown[] = []) {
  return {
    user: {
      userPageData: { _value: { basicInfo: { userId, nickname: '作者' } } },
      notes: { _value: notes },
    },
  };
}
function selfData(loggedIn: boolean, userId = author): FixtureResponse {
  return {
    loggedIn,
    state: { user: { currentUser: { _value: { userId, nickname: '当前用户' } } } },
  };
}

test('reads only the verified public author, preserving unknown counts', async () => {
  const service = new ProfileService(
    fixtureConfig,
    new Fixture(() => ({
      state: profileData(author, [
        { noteId: note, displayTitle: '笔记', user: { userId: author }, xsecToken: 'ref' },
        { noteId: nextNote, displayTitle: '其他作者', user: { userId: other } },
      ]),
    }))
  );
  assert.deepEqual(await service.getProfile(author), { userId: author, nickname: '作者' });
  assert.deepEqual(await service.getAuthorNotes(author, 20), {
    scope: 'first_page',
    items: [{ id: note, title: '笔记', authorId: author, xsecToken: 'ref' }],
  });
  await assert.rejects(service.getProfile(other), { errorCode: 'ProfileIdentityMismatch' });
});

test('distinguishes empty public notes, unrecognized data, verification and invalid ID', async () => {
  const empty = new ProfileService(fixtureConfig, new Fixture(() => ({ state: profileData() })));
  assert.deepEqual(await empty.getAuthorNotes(author, 5), { scope: 'first_page', items: [] });
  await assert.rejects(empty.getProfile('../login'), { errorCode: 'InvalidUserId' });

  const missing = new ProfileService(fixtureConfig, new Fixture(() => ({ state: {} })));
  await assert.rejects(missing.getProfile(author), { errorCode: 'ProfileDataUnavailable' });

  const blocked = new ProfileService(
    fixtureConfig,
    new Fixture((url) => ({
      state: {},
      redirect: url.pathname.includes('captcha') ? undefined : '/website-login/captcha',
    }))
  );
  await assert.rejects(blocked.getProfile(author), { errorCode: 'PageVerificationRequired' });
});

test('whoami rejects guest state and verifies the profile of the signed-in account', async () => {
  const guest = new ProfileService(fixtureConfig, new Fixture(() => selfData(false)));
  await assert.rejects(guest.getSelfProfile(), { errorCode: 'AuthenticationError' });

  const account = new ProfileService(
    fixtureConfig,
    new Fixture((url) =>
      url.pathname.startsWith('/user/profile/') ? { state: profileData() } : selfData(true)
    )
  );
  assert.equal((await account.getSelfProfile()).userId, author);
});

test('favorites deduplicate successive batches and distinguish the limit from the last page', async () => {
  const service = new ProfileService(
    fixtureConfig,
    new Fixture((url) => {
      if (!url.pathname.startsWith('/user/profile/')) return selfData(true);
      return {
        state: {
          user: {
            ...profileData().user,
            currentUser: { userId: author, nickname: '当前用户' },
            collect: { list: [{ noteId: note, title: '收藏' }], hasMore: true },
          },
        },
        script: `addEventListener('scroll', () => {
        window.__INITIAL_STATE__.user.collect = {
          list: [{ noteId: '${note}', title: '收藏' }, { noteId: '${nextNote}', title: '第二条' }],
          hasMore: false
        };
      }, { once: true });`,
      };
    })
  );
  assert.equal((await service.listFavorites(1)).stopReason, 'limit');
  const result = await service.listFavorites(3);
  assert.deepEqual(
    result.items.map(({ id }) => id),
    [note, nextNote]
  );
  assert.equal(result.stopReason, 'end');
  assert.equal(result.complete, true);
});

test('favorites reject the wrong account or tab and separate empty from stalled', async () => {
  const service = (input: object, currentUserId = author) =>
    new ProfileService(
      fixtureConfig,
      new Fixture((url) =>
        url.pathname.startsWith('/user/profile/')
          ? {
              state: {
                user: { ...profileData().user, currentUser: { userId: currentUserId }, ...input },
              },
            }
          : selfData(true)
      )
    );
  await assert.rejects(service({ collect: { list: [], hasMore: false } }, other).listFavorites(5), {
    errorCode: 'ProfileIdentityMismatch',
  });
  await assert.rejects(
    service({ activeTab: 'notes', collect: { list: [], hasMore: false } }).listFavorites(5),
    {
      errorCode: 'FavoritesUnavailable',
    }
  );
  assert.deepEqual(await service({ collectNotes: { list: [], hasMore: false } }).listFavorites(5), {
    items: [],
    complete: true,
    stopReason: 'end',
  });
  assert.equal(
    (await service({ collect: [{ noteId: note, title: '收藏' }] }).listFavorites(5)).stopReason,
    'stalled'
  );
});

test('topics wait for the requested topic state and discard unrelated cards', async () => {
  const fixture = new Fixture(() => ({
    state: {
      search: {
        searchContext: { keyword: '露营', type: 'topic' },
        state: 'success',
        topics: [{ id: 'old-topic', name: 'Old' }],
      },
    },
    topicResponse: { topics: [{ id: 'camp', name: '露营' }] },
    script: `fetch('/api/sns/web/v1/search/topics?keyword=' + encodeURIComponent('露营'));
    setTimeout(() => {
      window.__INITIAL_STATE__.search = {
        searchContext: { keyword: '露营', type: 'topic' },
        state: 'success',
        feeds: [
          { model_type: 'note', id: '${note}', name: 'Not a topic' },
          { model_type: 'topic', id: 'camp', name: '露营' },
          { model_type: 'topic', id: 'camp', name: '重复' }
        ],
      };
    }, 220);`,
  }));
  assert.deepEqual(await new FeedService(fixtureConfig, fixture).searchTopics('露营', 20), {
    items: [{ id: 'camp', name: '露营' }],
  });
});

test('topics distinguish an acknowledged empty result from an unrelated loaded notes tab', async () => {
  const topics = (search: object) =>
    new FeedService(fixtureConfig, new Fixture(() => ({ state: { search } }))).searchTopics('露营');
  assert.deepEqual(
    await topics({
      searchContext: { keyword: '露营', type: 'topic' },
      state: 'success',
      topics: { keyword: '露营', items: [] },
    }),
    { items: [] }
  );
  await assert.rejects(
    topics({
      searchContext: { keyword: '露营', type: 'note' },
      state: 'success',
      feeds: [],
      hasMore: false,
    }),
    { errorCode: 'TopicSearchUnconfirmed' }
  );
});

test('new discovery tool names appear in MCP and reject invalid inputs without browser startup', async () => {
  const { ToolHandlers } = await import('../../src/server/handlers/tool.handlers');
  const { XHS_TOOL_SCHEMAS } = await import('../../src/server/schemas/tool.schemas');
  const names = XHS_TOOL_SCHEMAS.map(({ name }) => name);
  for (const name of [
    'xhs_get_public_profile',
    'xhs_get_author_notes',
    'xhs_get_self_profile',
    'xhs_list_favorites',
    'xhs_search_topics',
  ])
    assert(names.includes(name), name);
  const handlers = new ToolHandlers();
  assert.equal(
    (await handlers.handleToolRequest('xhs_get_public_profile', { user_id: '../' })).isError,
    true
  );
  assert.equal(
    (await handlers.handleToolRequest('xhs_list_favorites', { limit: 51 })).isError,
    true
  );
});

test('reads route-bound profile data and the active indexed notes rather than other tabs', async () => {
  const service = new ProfileService(
    fixtureConfig,
    new Fixture(() => ({
      state: {
        user: {
          userPageData: { value: { basicInfo: { nickname: '作者', redId: 'display-number' } } },
          activeTab: { value: { index: 0, query: 'note' } },
          notes: {
            value: [
              [{ id: note, noteCard: { displayTitle: '公开笔记', user: { userId: author } } }],
              [{ id: nextNote, noteCard: { displayTitle: '收藏项' } }],
            ],
          },
        },
      },
    }))
  );
  assert.deepEqual(await service.getProfile(author), { userId: author, nickname: '作者' });
  assert.deepEqual(
    (await service.getAuthorNotes(author, 10)).items.map(({ id }) => id),
    [note]
  );
});

test('favorites continue through an overlapping batch containing only known notes', async () => {
  const service = new ProfileService(
    fixtureConfig,
    new Fixture((url) => {
      if (!url.pathname.startsWith('/user/profile/')) return selfData(true);
      return {
        state: {
          user: { ...profileData().user, collect: { list: [{ id: note }], hasMore: true } },
        },
        script: `let batch = 0;
        addEventListener('scroll', () => {
          batch++;
          const collection = window.__INITIAL_STATE__.user.collect;
          if (batch === 1) {
            collection.list.push({ id: '${note}' });
            document.body.style.height = '7000px';
          } else {
            collection.list.push({ id: '${nextNote}' });
            collection.hasMore = false;
          }
        });`,
      };
    })
  );
  const result = await service.listFavorites(3);
  assert.deepEqual(
    result.items.map(({ id }) => id),
    [note, nextNote]
  );
  assert.equal(result.stopReason, 'end');
});

test('favorites reject an explicitly different collection subtab', async () => {
  const service = new ProfileService(
    fixtureConfig,
    new Fixture((url) => {
      if (!url.pathname.startsWith('/user/profile/')) return selfData(true);
      if (!url.searchParams.has('subTab')) {
        return { state: {}, redirect: `${url.pathname}?tab=fav&subTab=board` };
      }
      return {
        state: {
          user: { ...profileData().user, collect: { list: [{ id: note }], hasMore: false } },
        },
      };
    })
  );
  await assert.rejects(service.listFavorites(5), { errorCode: 'FavoritesUnavailable' });
});
