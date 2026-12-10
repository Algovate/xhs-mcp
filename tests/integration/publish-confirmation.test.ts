import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { PublishBaseService } from '../../src/core/publishing/publish-base.service';
import { submitPublishForm } from '../../src/core/publishing/publish-submission';
import { getConfig } from '../../src/shared/config';
import { ToolHandlers } from '../../src/server/handlers/tool.handlers';

class Publisher extends PublishBaseService {
  publish(page: Page) {
    return this.submitPost(page, 500);
  }
}

let browser: Browser;
const server = createServer((_request, response) => response.end());
let origin: string;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await puppeteer.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  server.close();
});

for (const [label, effect, expected] of [
  [
    'confirmed with ID',
    "receipt('发布成功', 'abcdef123456789012345678')",
    'abcdef123456789012345678',
  ],
  ['confirmed without ID', "receipt('发布成功')", null],
  ['delayed receipt', "setTimeout(() => receipt('发布成功'), 220)", null],
  ['receipt in the final polling interval', "setTimeout(() => receipt('发布成功'), 450)", null],
  [
    'transient receipt between polls',
    "setTimeout(() => { receipt('发布成功'); setTimeout(() => document.querySelector('.toast-message').remove(), 20); }, 35)",
    null,
  ],
  ['explicit rejection', "receipt('发布失败')", 'PublishError'],
  ['no receipt and old note', '', 'PublishUnconfirmedError'],
  ['editor disappears', "document.querySelector('button').remove()", 'PublishUnconfirmedError'],
  ['login redirect', "history.pushState({}, '', '/login')", 'PublishUnconfirmedError'],
] as const) {
  test(label, async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin + '/publish/publish');
      await page.setContent(`
        <div role="status" data-note-id="0123456789abcdef01234567">发布成功</div>
        <button>发布</button>
        <script>
          window.submissions = 0;
          function receipt(text, id) {
            const el = document.createElement('div');
            el.className = 'toast-message';
            el.setAttribute('role', 'status');
            el.textContent = text;
            if (id) el.dataset.noteId = id;
            document.body.append(el);
          }
          document.querySelector('button').onclick = () => {
            window.submissions++;
            ${effect}
          };
        </script>
      `);
      const result = new Publisher(getConfig()).publish(page);
      if (expected === 'PublishError' || expected === 'PublishUnconfirmedError') {
        await assert.rejects(result, { errorCode: expected });
      } else {
        assert.equal(await result, expected);
      }
      assert.equal(await page.evaluate(() => Reflect.get(window, 'submissions')), 1);
    } finally {
      await page.close();
    }
  });
}

test('MCP reports validation errors as tool failures', async () => {
  const result = await new ToolHandlers().handleToolRequest('xhs_publish_content', {});
  assert.equal(Reflect.get(result, 'isError'), true);
  assert.equal(JSON.parse(result.content[0].text).success, false);
});

test('submits once through an enabled custom publish widget', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin + '/publish/publish');
    await page.setContent(`
      <xhs-publish-btn is-publish="true" style="display:none">发布</xhs-publish-btn>
      <xhs-publish-btn is-publish="false" submit-text="发布">其他操作</xhs-publish-btn>
      <xhs-publish-btn is-publish="true" id="publish">发布</xhs-publish-btn>
      <script>
        window.submissions = 0;
        document.querySelector('#publish').onclick = () => {
          window.submissions++;
          const receipt = document.createElement('div');
          receipt.setAttribute('role', 'status');
          receipt.textContent = '发布成功';
          document.body.append(receipt);
        };
      </script>
    `);
    assert.equal(await new Publisher(getConfig()).publish(page), null);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissions')), 1);
  } finally {
    await page.close();
  }
});

test('ignores stale receipts inserted by pending preflight checks', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin + '/publish/publish');
    await page.setContent('<button>发布</button>');
    await assert.rejects(
      submitPublishForm(page, 300, async () => {
        await page.evaluate(() => {
          document.body.insertAdjacentHTML('beforeend', '<div role="status">发布成功</div>');
        });
      }),
      { errorCode: 'PublishUnconfirmedError' }
    );
  } finally {
    await page.close();
  }
});

test('retains the actual receipt through immediate full navigation', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin + '/publish/publish');
    await page.setContent(`
      <button onclick="document.body.insertAdjacentHTML('beforeend', '<div role=status data-note-id=abcdef123456789012345678>发布成功</div>'); location.assign('/completed')">发布</button>
    `);
    const [noteId] = await Promise.all([submitPublishForm(page, 500), page.waitForNavigation()]);
    assert.equal(noteId, 'abcdef123456789012345678');
    assert.equal(new URL(page.url()).pathname, '/completed');
  } finally {
    await page.close();
  }
});
