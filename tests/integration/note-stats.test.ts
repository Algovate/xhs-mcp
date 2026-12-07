import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser } from 'puppeteer';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { NoteStatsService } from '../../src/core/notes/note-stats.service';
import { getConfig } from '../../src/shared/config';

let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

const id = '0123456789abcdef01234567';
const base = '/api/galaxy/creator/datacenter/note/base';
const permission = '/api/galaxy/creator/datacenter/permission/query';
class Fixture extends BrowserManager {
  constructor(
    private readonly path: string,
    private readonly response: object
  ) {
    super();
  }
  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.isNavigationRequest()) {
        return request.respond({
          contentType: 'text/html',
          body: '<script>fetch(' + JSON.stringify(this.path) + ')</script>',
        });
      }
      if (new URL(request.url()).pathname === this.path) {
        return request.respond({
          contentType: 'application/json',
          body: JSON.stringify(this.response),
        });
      }
      return request.abort();
    });
    return page;
  }
}
function stats(path: string, data: object) {
  return new NoteStatsService(getConfig(), new Fixture(path, { success: true, data })).getNoteStats(
    id
  );
}

test('returns known metrics and preserves zero or unavailable values', async () => {
  const result = await stats(base, {
    note_info: { id, desc: 'Title' },
    impl_count: -1,
    like_count: 0,
    view_count: 30,
  });
  assert.equal(result.noteId, id);
  assert.equal(result.title, 'Title');
  assert.deepEqual(result.metrics, { impressions: -1, views: 30, likes: 0 });
});
test('describes missing permission independently of an absent stats response', async () => {
  await assert.rejects(stats(permission, { status: 0 }), { errorCode: 'NoteStatsPermissionError' });
});
test('rejects mismatched or absent note identity', async () => {
  for (const data of [{ note_info: { id: 'other' } }, { view_count: 3 }]) {
    await assert.rejects(stats(base, data), { errorCode: 'NoteStatsResponseError' });
  }
});
