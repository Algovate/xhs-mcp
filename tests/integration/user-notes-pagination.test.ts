import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser } from 'puppeteer';
import { BrowserManager } from '../../src/core/browser/browser.manager';
import { NoteService } from '../../src/core/notes/note.service';
import { getConfig } from '../../src/shared/config';

let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

const html = `
  <div class="avatar">Account</div>
  <div class="pagination" data-total="4"><span aria-current="page"></span></div>
  <div id="notes"></div>
  <button aria-label="下一页">下一页</button>
  <script>
    const batches = [['a', 'b'], ['a', 'b'], ['b', 'c', 'd']];
    let current = 0;
    const next = document.querySelector('button');
    next.onclick = () => {
      next.disabled = true;
      setTimeout(() => render(++current), 80);
    };
    function render(index) {
      document.querySelector('[aria-current=page]').textContent = index + 1;
      const list = document.querySelector('#notes');
      list.replaceChildren();
      for (const id of batches[index]) {
        const note = document.createElement('div');
        note.className = 'note';
        note.dataset.impression = JSON.stringify({ noteTarget: { value: { noteId: id } } });
        list.append(note);
      }
      next.disabled = current >= batches.length - 1;
    }
    render(current);
  </script>
`;

class Fixture extends BrowserManager {
  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) =>
      request.isNavigationRequest()
        ? request.respond({ contentType: 'text/html; charset=utf-8', body: html })
        : request.abort()
    );
    return page;
  }
}

const service = new NoteService(getConfig(), new Fixture());

test('continues across overlapping platform pages using the previous last ID', async () => {
  const first = await service.getUserNotes(2);
  assert.deepEqual(
    first.data?.map(({ id }) => id),
    ['a', 'b']
  );
  assert.equal(first.total, 4);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextCursor, 'b');
  const last = await service.getUserNotes(2, first.nextCursor);
  assert.deepEqual(
    last.data?.map(({ id }) => id),
    ['c', 'd']
  );
  assert.equal(last.hasMore, false);
  assert.equal(last.nextCursor, undefined);
});

test('reports a stale cursor instead of returning page one', async () => {
  const result = await service.getUserNotes(2, 'missing');
  assert.equal(result.success, false);
  assert.match(result.error ?? '', /restart from the first page/i);
});
