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

class Fixture extends BrowserManager {
  constructor(
    private readonly more: boolean,
    private readonly scroll: boolean,
    private readonly empty = false,
    private readonly marker = ''
  ) {
    super();
  }

  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (!request.isNavigationRequest()) return request.abort();
      return request.respond({
        contentType: 'text/html; charset=utf-8',
        body: `
          <div class="comments-container" style="height: 80px; overflow: auto">
            <div class="parent-comment" style="margin-top: 100px">Comment</div>
            ${this.marker}
          </div>
          <script>
            const comments = { list: ${JSON.stringify(this.empty ? [] : [{ id: 'one', content: 'First', subComments: [{ id: 'reply' }] }])}, hasMore: ${this.more} };
            window.__INITIAL_STATE__ = { note: { noteDetailMap: { id: { note: { title: 'A note' }, comments } } } };
            if (${this.scroll}) {
              document.querySelector('.comments-container').addEventListener('scroll', () => {
                comments.list.push({id:'two', content:'Second'}, {id:'three', content:'Third'});
                comments.hasMore = false;
              }, { once: true });
            }
          </script>
        `,
      });
    });
    return page;
  }
}

function detail(manager: BrowserManager, limit?: number) {
  return new FeedService(getConfig(), manager).getFeedDetail(
    'id',
    'fixture-token',
    undefined,
    limit
  );
}

test('comment listing requests stop at the limit and omit replies', async () => {
  const result = await detail(new Fixture(true, true), 2);
  assert.deepEqual(result.detail.comments, {
    list: [
      { id: 'one', content: 'First' },
      { id: 'two', content: 'Second' },
    ],
    count: 2,
    hasMore: true,
    stopReason: 'limit',
  });
});

test('reports a confirmed empty comment list', async () => {
  const result = await detail(new Fixture(false, false, true), 4);
  assert.deepEqual(result.detail.comments, {
    list: [],
    count: 0,
    hasMore: false,
    stopReason: 'end',
  });
});

test('reports a short list as complete at the end', async () => {
  const result = await detail(new Fixture(false, false), 3);
  assert.deepEqual(result.detail.comments, {
    list: [{ id: 'one', content: 'First' }],
    count: 1,
    hasMore: false,
    stopReason: 'end',
  });
});

test('returns a partial list if loading stalls', async () => {
  const result = await detail(new Fixture(true, false), 3);
  assert.deepEqual(result.detail.comments, {
    list: [{ id: 'one', content: 'First' }],
    count: 1,
    hasMore: true,
    stopReason: 'stalled',
  });
});

test('omitting the limit preserves the original detail payload', async () => {
  const result = await detail(new Fixture(false, false));
  assert.deepEqual(result.detail.comments, {
    list: [{ id: 'one', content: 'First', subComments: [{ id: 'reply' }] }],
    hasMore: false,
  });
});

test('rejects an invalid comment limit before opening a page', async () => {
  const manager = new Fixture(false, false);
  manager.createPage = async () => {
    throw new Error('Unexpected browser launch');
  };
  await assert.rejects(detail(manager, 0), { errorCode: 'InvalidCommentLimit' });
});

test('ignores hidden end markers when the page says more comments are available', async () => {
  const result = await detail(
    new Fixture(
      true,
      true,
      false,
      '<div class="end-container" style="visibility:hidden">THE END</div>'
    ),
    2
  );
  assert.equal(Reflect.get(result.detail.comments as object, 'count'), 2);
  assert.equal(Reflect.get(result.detail.comments as object, 'hasMore'), true);
});

test('returns completed empty results when comments are closed', async () => {
  const result = await detail(
    new Fixture(true, false, true, '<div class="no-comments-text">评论已关闭</div>'),
    2
  );
  assert.deepEqual(result.detail.comments, {
    list: [],
    count: 0,
    hasMore: false,
    stopReason: 'end',
  });
});
