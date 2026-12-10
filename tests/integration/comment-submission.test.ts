import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser } from 'puppeteer';
import { submitComment } from '../../src/core/feeds/comment-submission';

let browser: Browser;
before(async () => {
  browser = await puppeteer.launch();
});
after(async () => {
  await browser?.close();
});

const noteId = 'abcdef123456789012345678';

for (const fixture of [
  { name: 'missing button', button: '', effect: '', expected: 'CommentRejected', clicks: 0 },
  {
    name: 'disabled button',
    button: '<button disabled class="submit">发送</button>',
    effect: '',
    expected: 'CommentRejected',
    clicks: 0,
  },
  {
    name: 'collapsed editor',
    effect: "status.textContent = '评论失败';",
    expected: 'CommentRejected',
    clicks: 1,
  },
  {
    name: 'target changes during dispatch',
    effect: "status.textContent = '评论失败';",
    expected: 'CommentRejected',
    clicks: 0,
  },
  { name: 'new explicit receipt', effect: "status.textContent = '评论成功';", clicks: 1 },
  {
    name: 'old receipt and changed count',
    effect: "count.textContent = '9';",
    expected: 'CommentUnconfirmed',
    clicks: 1,
  },
  {
    name: 'explicit rejection',
    effect: "status.textContent = '评论失败';",
    expected: 'CommentRejected',
    clicks: 1,
  },
]) {
  test(fixture.name, async () => {
    const page = await browser.newPage();
    try {
      const target = `https://www.xiaohongshu.com/explore/${noteId}`;
      await page.setRequestInterception(true);
      page.on('request', (request) =>
        request.isNavigationRequest()
          ? request.respond({ body: '<html></html>', contentType: 'text/html' })
          : request.abort()
      );
      await page.goto(target);
      await page.setContent(`
        <div class="input-box"><div class="content-edit">
          <span>评论</span>${fixture.name === 'collapsed editor' ? '' : '<p class="content-input" contenteditable="true"></p>'}
        </div></div>
        <div class="bottom">${fixture.button ?? '<button class="submit">发送</button>'}</div>
        <div role="status">评论成功</div><span id="count">8</span>
        <script>
          window.clicks = 0;
          document.querySelector('.content-edit span').onclick = (event) => {
            if (!document.querySelector('.content-input')) event.target.insertAdjacentHTML('afterend', '<p class="content-input" contenteditable="true"></p>');
          };
          ${fixture.name === 'target changes during dispatch' ? "document.querySelector('button').onmousedown = () => history.pushState({}, '', '/explore/abcdef123456789012345679');" : ''}

          const status = document.querySelector('[role=status]');
          const count = document.querySelector('#count');
          document.querySelector('button')?.addEventListener('click', () => {
            window.clicks++;
            ${fixture.name === 'new explicit receipt' ? "status.remove(); const newStatus = document.createElement('div'); newStatus.setAttribute('role','status'); newStatus.textContent='评论成功'; document.body.append(newStatus);" : fixture.effect}
          });
        </script>
      `);
      const submission = submitComment(page, { feedId: noteId, text: '测试评论', timeoutMs: 450 });
      if (fixture.expected) await assert.rejects(submission, { errorCode: fixture.expected });
      else await submission;
      assert.equal(await page.evaluate(() => Reflect.get(window, 'clicks')), fixture.clicks);
    } finally {
      await page.close();
    }
  });
}
