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
  constructor(private readonly body: string | ((url: string) => string) = html) {
    super();
  }

  override async createPage() {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) =>
      request.isNavigationRequest()
        ? request.respond({
            contentType: 'text/html; charset=utf-8',
            body: typeof this.body === 'string' ? this.body : this.body(request.url()),
          })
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

test('waits for the cards when the last page indicator advances early', async () => {
  const body = html
    .replace("[['a', 'b'], ['a', 'b'], ['b', 'c', 'd']]", "[['a', 'b'], ['c', 'd']]")
    .replace(
      'setTimeout(() => render(++current), 80);',
      `
      document.querySelector('[aria-current=page]').textContent = ++current + 1;
      const list = document.querySelector('#notes');
      const stale = list.firstElementChild.cloneNode(true);
      list.replaceChildren(stale, Object.assign(document.createElement('div'), { className: 'note' }));
      setTimeout(() => render(current), 500);
    `
    );
  const delayed = new NoteService(getConfig(), new Fixture(body));
  const first = await delayed.getUserNotes(2);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextCursor, 'b');
  const last = await delayed.getUserNotes(2, first.nextCursor);
  assert.deepEqual(
    last.data?.map(({ id }) => id),
    ['c', 'd']
  );
  assert.equal(last.hasMore, false);
});

test('accepts identical reused cards after the pager finishes loading', async () => {
  const body = html.replace(
    'setTimeout(() => render(++current), 80);',
    `
      if (current > 0) {
        setTimeout(() => render(++current), 80);
        return;
      }
      const pagination = document.querySelector('.pagination');
      pagination.setAttribute('aria-busy', 'true');
      pagination.querySelector('[aria-current=page]').textContent = ++current + 1;
      setTimeout(() => {
        pagination.setAttribute('aria-busy', 'false');
        next.disabled = false;
      }, 100);
  `
  );
  const reused = new NoteService(getConfig(), new Fixture(body));
  const result = await reused.getUserNotes(2, 'b');
  assert.deepEqual(
    result.data?.map(({ id }) => id),
    ['c', 'd']
  );
  assert.equal(result.hasMore, false);
});

test('supports a next-page link that loads a new document', async () => {
  const body = (url: string) => {
    const last = new URL(url).searchParams.get('page') === '2';
    const cards = (last ? ['c', 'd'] : ['a', 'b']).map((noteId) => {
      const impression = JSON.stringify({ noteTarget: { value: { noteId } } });
      return `<div class="note" data-impression='${impression}'></div>`;
    });
    return `<div class="avatar">Account</div>
      <div class="pagination" data-total="4">
        <span aria-current="page">${last ? 2 : 1}</span>
        ${last ? '' : '<a class="next" href="?page=2">下一页</a>'}
      </div>${cards.join('')}`;
  };
  const navigation = new NoteService(getConfig(), new Fixture(body));
  const result = await navigation.getUserNotes(2, 'b');
  assert.deepEqual(
    result.data?.map(({ id }) => id),
    ['c', 'd']
  );
  assert.equal(result.hasMore, false);
});

test('keeps usable notes when a page contains a permanently malformed card', async () => {
  const body = html
    .replace("[['a', 'b'], ['a', 'b'], ['b', 'c', 'd']]", "[['a', 'b'], ['c', 'd']]")
    .replace(
      'next.disabled = current >= batches.length - 1;',
      `
      if (index === 1) list.insertAdjacentHTML('beforeend', '<div class="note" data-impression="invalid"></div>');
      next.disabled = current >= batches.length - 1;
    `
    );
  const partial = new NoteService(getConfig(), new Fixture(body));
  const result = await partial.getUserNotes(2, 'b');
  assert.deepEqual(
    result.data?.map(({ id }) => id),
    ['c', 'd']
  );
  assert.equal(result.hasMore, false);
});

test('accepts a settled final page that only reuses a subset of the previous cards', async () => {
  const body = html.replace(
    'setTimeout(() => render(++current), 80);',
    `
    document.querySelector('[aria-current=page]').textContent = ++current + 1;
    document.querySelector('#notes').firstElementChild.remove();
  `
  );
  const config = getConfig();
  const subset = new NoteService(
    { ...config, browser: { ...config.browser, defaultTimeout: 250 } },
    new Fixture(body)
  );
  const result = await subset.getUserNotes(2);
  assert.deepEqual(
    result.data?.map(({ id }) => id),
    ['a', 'b']
  );
  assert.equal(result.hasMore, false);
});
