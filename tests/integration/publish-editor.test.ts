import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { PublishBaseService } from '../../src/core/publishing/publish-base.service';
import { ImagePublishService } from '../../src/core/publishing/publish-image.service';
import { VideoPublishService } from '../../src/core/publishing/publish-video.service';
import { getConfig } from '../../src/shared/config';

let browser: Browser;

async function trackSubmissions(page: Page): Promise<void> {
  await page.evaluate(() => {
    Reflect.set(window, 'submissionCount', 0);
    const button = document.createElement('button');
    button.textContent = '发布';
    button.onclick = () => {
      Reflect.set(window, 'submissionCount', Reflect.get(window, 'submissionCount') + 1);
    };
    document.body.append(button);
  });
}
before(async () => {
  browser = await puppeteer.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

class Publisher extends PublishBaseService {
  prepare(
    page: Page,
    tags: string,
    visibility?: 'private' | 'public' | 'friends',
    declarations?: { original?: boolean; aiGenerated?: boolean }
  ) {
    return this.preparePublishForm(page, tags, visibility, declarations);
  }
  async publish(page: Page, declarations?: { original?: boolean; aiGenerated?: boolean }) {
    return this.submitConfiguredPost(page, { visibility: 'private', declarations }, 200);
  }
}

const config = getConfig();
const publisher = new Publisher({ ...config, browser: { ...config.browser, defaultTimeout: 450 } });

const fixture = `
<div class="tiptap" contenteditable="true">正文</div>
<div id="creator-editor-topic-container">
  <div class="item"><span class="name">#散步日记</span><small>1万浏览</small></div>
  <div class="item"><span class="name">#散步</span><small>8万浏览</small></div>
</div>
<div class="permission-card-wrapper"><button class="d-select-content">公开可见</button></div>
<div class="d-options-wrapper" hidden>
  <div class="d-grid-item"><button class="custom-option">仅自己可见</button></div>
  <div class="d-grid-item"><button class="custom-option">仅互关好友可见</button></div>
</div>
<script>
  const editor = document.querySelector('.tiptap');
  const topics = document.querySelector('#creator-editor-topic-container');
  topics.onclick = (e) => {
    const name = e.target.closest('.item').querySelector('.name').textContent;
    const anchor = document.createElement('a');
    anchor.setAttribute('data-topic', JSON.stringify({ name: name.slice(1) }));
    anchor.textContent = name;
    editor.append(anchor);
  };
  const select = document.querySelector('.d-select-content');
  const options = document.querySelector('.d-options-wrapper');
  select.onclick = () => { options.hidden = false; };
  options.onclick = (e) => {
    if (!window.ignoreVisibility) select.textContent = e.target.textContent;
    options.hidden = true;
  };
</script>`;

async function withEditor(run: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  await page.setContent(fixture);
  try {
    await run(page);
  } finally {
    await page.close();
  }
}

test('selects the exact topic when a similar suggestion appears first', () =>
  withEditor(async (page) => {
    await publisher.prepare(page, '#散步', 'private');
    assert.deepEqual(
      await page.$$eval('a[data-topic]', (nodes) => nodes.map((node) => node.textContent)),
      ['#散步']
    );
    assert.equal(
      await page.$eval('.d-select-content', (node) => node.textContent?.trim()),
      '仅自己可见'
    );
  }));

test('preserves unmatched topics as plain text without clicking a different suggestion', () =>
  withEditor(async (page) => {
    await publisher.prepare(page, '没有联想');
    assert.equal(await page.$('a[data-topic]'), null);
    assert.match(await page.$eval('.tiptap', (node) => node.textContent ?? ''), /#没有联想/);
  }));

test('rejects a topic that changes between selection and insertion', () =>
  withEditor(async (page) => {
    await page.evaluate(() => {
      const candidate = document.querySelector('.item:last-child .name')!;
      candidate.closest('.item')!.addEventListener('mousedown', () => {
        candidate.textContent = '#散步日记';
      });
    });
    await assert.rejects(publisher.prepare(page, '散步'), /topic.*散步/i);
  }));

test('rejects a visibility option the editor did not apply', () =>
  withEditor(async (page) => {
    await page.evaluate(() => {
      Reflect.set(window, 'ignoreVisibility', true);
    });
    await assert.rejects(publisher.prepare(page, '', 'friends'), /visibility/i);
    assert.equal(
      await page.$eval('.d-select-content', (node) => node.textContent?.trim()),
      '公开可见'
    );
  }));

test('keeps the editor default when visibility is omitted', () =>
  withEditor(async (page) => {
    await page.$eval('.d-select-content', (node) => {
      node.textContent = '仅自己可见';
    });
    await publisher.prepare(page, '');
    assert.equal(
      await page.$eval('.d-select-content', (node) => node.textContent?.trim()),
      '仅自己可见'
    );
  }));

async function addDeclarationControls(
  page: Page,
  resetOriginal = false,
  resetVisibility = false
): Promise<void> {
  await page.evaluate(
    (reset, resetAudience) => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="custom-switch-card"><span class="has-tips">原创声明</span><button class="d-switch"><input type="checkbox"></button></div><div class="footer" hidden><label class="d-checkbox"><input type="checkbox">原创声明须知</label><button class="custom-button" disabled>声明原创</button></div><div class="d-select-wrapper declaration-wrapper"><button class="d-select-content">添加内容类型声明</button></div><div class="declaration-drop-down" hidden><button class="d-option-content">笔记含AI合成内容</button></div>'
      );
      const toggle = document.querySelector<HTMLButtonElement>('.d-switch')!;
      const footer = document.querySelector<HTMLElement>('.footer')!;
      const confirm = footer.querySelector<HTMLButtonElement>('.custom-button')!;
      toggle.onclick = (event) => {
        event.preventDefault();
        footer.hidden = false;
      };
      footer.querySelector('input')!.onchange = () => {
        confirm.disabled = false;
      };
      confirm.onclick = () => {
        toggle.querySelector('input')!.checked = true;
        footer.hidden = true;
      };
      const trigger = document.querySelector<HTMLButtonElement>('.declaration-wrapper button')!;
      const menu = document.querySelector<HTMLElement>('.declaration-drop-down')!;
      trigger.onclick = () => {
        menu.hidden = false;
      };
      menu.querySelector('button')!.onclick = () => {
        trigger.textContent = '笔记含AI合成内容';
        if (reset) toggle.querySelector('input')!.checked = false;
        if (resetAudience)
          document.querySelector('.permission-card-wrapper .d-select-content')!.textContent =
            '公开可见';
        menu.hidden = true;
      };
    },
    resetOriginal,
    resetVisibility
  );
}

test('sets and confirms original and AI generated declarations', () =>
  withEditor(async (page) => {
    await addDeclarationControls(page);
    await publisher.prepare(page, '', undefined, { original: true, aiGenerated: true });
    assert(await page.$eval('.d-switch input', (input) => (input as HTMLInputElement).checked));
    assert.equal(
      await page.$eval('.declaration-wrapper button', (node) => node.textContent),
      '笔记含AI合成内容'
    );
  }));

test('does not continue when a requested AI declaration cannot be confirmed', () =>
  withEditor(async (page) => {
    await assert.rejects(
      publisher.prepare(page, '', undefined, { aiGenerated: true }),
      /AI.*declaration/i
    );
  }));

test('rejects submission preparation when selecting AI clears the requested original declaration', () =>
  withEditor(async (page) => {
    await addDeclarationControls(page, true);
    await assert.rejects(
      publisher.prepare(page, '', undefined, { original: true, aiGenerated: true }),
      /original.*declaration/i
    );
  }));

test('blocks submission when a second dropdown falsely appears to confirm private visibility', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    await page.evaluate(() => {
      Reflect.set(window, 'ignoreVisibility', true);
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="permission-card-wrapper"><button class="d-select-content">仅自己可见</button></div>'
      );
    });
    await assert.rejects(publisher.publish(page), /visibility/i);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
  }));

test('blocks submission when setting the AI declaration resets visibility', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    await addDeclarationControls(page, false, true);
    await assert.rejects(publisher.publish(page, { aiGenerated: true }), /visibility/i);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
  }));

test('standalone publishing services preserve the positional visibility argument', async () => {
  await assert.rejects(
    new ImagePublishService(config).publishNote(
      'test',
      'content',
      [],
      undefined,
      undefined,
      'invalid' as 'private'
    ),
    /visibility/i
  );
  await assert.rejects(
    new VideoPublishService(config).publishVideo(
      'test',
      'content',
      'unused.mp4',
      undefined,
      undefined,
      'invalid' as 'private'
    ),
    /visibility/i
  );
});

test('blocks submission when a different private control replaces the active public control', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    await page.evaluate(() => {
      const active = document.querySelector<HTMLElement>('.permission-card-wrapper')!;
      const menu = document.querySelector<HTMLElement>('.d-options-wrapper')!;
      menu.onclick = () => {
        active.hidden = true;
        menu.hidden = true;
        document.body.insertAdjacentHTML(
          'beforeend',
          '<div class="permission-card-wrapper"><button class="d-select-content">仅自己可见</button></div>'
        );
      };
    });
    await assert.rejects(publisher.publish(page), /visibility/i);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
  }));

test('rechecks visibility after the submission observer is installed', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    const installObserver = page.evaluateOnNewDocument.bind(page);
    page.evaluateOnNewDocument = async (...args) => {
      const handle = await installObserver(...args);
      await page.$eval('.permission-card-wrapper .d-select-content', (control) => {
        control.textContent = '公开可见';
      });
      return handle;
    };
    await assert.rejects(publisher.publish(page), /visibility/i);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
  }));

test('keeps the unconfirmed-result error after a valid private submission', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    await assert.rejects(publisher.publish(page), { errorCode: 'PublishUnconfirmedError' });
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 1);
  }));

test('rejects a second label inside the active visibility wrapper', () =>
  withEditor(async (page) => {
    await trackSubmissions(page);
    await page.evaluate(() => {
      const card = document.querySelector('.permission-card-wrapper')!;
      const menu = document.querySelector<HTMLElement>('.d-options-wrapper')!;
      menu.onclick = () => {
        menu.hidden = true;
        card.insertAdjacentHTML('afterbegin', '<span class="d-select-content">仅自己可见</span>');
      };
    });
    await assert.rejects(publisher.publish(page), /visibility/i);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
  }));

for (const [label, declarations] of [
  ['AI', { aiGenerated: true }],
  ['original', { original: true }],
] as const) {
  test('rechecks the ' + label + ' declaration immediately before dispatch', () =>
    withEditor(async (page) => {
      await trackSubmissions(page);
      await addDeclarationControls(page);
      const installObserver = page.evaluateOnNewDocument.bind(page);
      page.evaluateOnNewDocument = async (...args) => {
        const handle = await installObserver(...args);
        await page.evaluate(() => {
          document.querySelector('.declaration-wrapper .d-select-content')!.textContent =
            '添加内容类型声明';
          document.querySelector<HTMLInputElement>('.d-switch input')!.checked = false;
        });
        return handle;
      };
      await assert.rejects(
        publisher.publish(page, declarations),
        new RegExp(label + '.*declaration', 'i')
      );
      assert.equal(await page.evaluate(() => Reflect.get(window, 'submissionCount')), 0);
    })
  );
}
