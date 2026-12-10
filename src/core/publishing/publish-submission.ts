import type { Page } from 'puppeteer';
import { PublishError, PublishUnconfirmedError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';

type PublishReceipt = { text: string; noteId: string | null; rejected: boolean };

function observePublishReceipts(expectedOrigin: string, ignoreExisting: boolean): void {
  const receipts: PublishReceipt[] = [];
  Reflect.set(window, '__xhsMcpPublishReceipts', receipts);
  if (location.origin !== expectedOrigin) return;

  const selector = [
    '[role="status"]',
    '[role="alert"]',
    '.publish-success',
    '.publish-error',
    '.success-message',
    '.error-message',
    '.toast-success',
    '.toast-error',
    '.toast-message',
    '[data-testid="publish-success"]',
    '[data-testid="publish-error"]',
  ].join(', ');
  const observed = new WeakMap<HTMLElement, string>();
  if (ignoreExisting) {
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible'
      ) {
        observed.set(element, JSON.stringify([element.innerText.trim(), element.dataset.noteId]));
      }
    }
  }

  const observer = new MutationObserver(() => {
    if (
      /^\/(?:website-login|login|captcha|verify|security-verification)(?:[/-]|$)/i.test(
        location.pathname
      )
    )
      return;

    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (
        element.getClientRects().length === 0 ||
        getComputedStyle(element).visibility !== 'visible'
      ) {
        observed.delete(element);
        continue;
      }
      const text = element.innerText.trim();
      const id = element.dataset.noteId ?? '';
      const signature = JSON.stringify([text, element.dataset.noteId]);
      if (observed.get(element) === signature) continue;
      observed.set(element, signature);
      const rejected = /发布失败|提交失败|publish failed/i.test(text);
      const confirmed =
        /^(?:发布成功|提交成功|已提交审核|published successfully)(?:$|[，！。!,. :：])/i.test(text);
      if (rejected || confirmed) {
        receipts.push({
          text,
          noteId: !rejected && /^[a-f0-9]{24}$/i.test(id) ? id : null,
          rejected,
        });
      }
    }
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  Reflect.set(window, '__xhsMcpReceiptObserver', observer);
}

export async function submitPublishForm(
  page: Page,
  timeout: number,
  verify?: () => Promise<void>
): Promise<string | null> {
  const button = await findPublishButton(page);
  if (!button) throw new PublishError('Could not find an available publish button');

  const origin = new URL(page.url()).origin;
  const script = await page.evaluateOnNewDocument(observePublishReceipts, origin, false);
  try {
    await page.evaluate(observePublishReceipts, origin, true);
    await verify?.();
    try {
      await button.click();
    } catch (error) {
      if (page.isClosed()) throw new PublishUnconfirmedError();
      logger.debug('Publish dispatch could not be observed, waiting for a receipt:', error);
    }

    const deadline = Date.now() + timeout;
    do {
      const receipts = await page
        .evaluate(() => (Reflect.get(window, '__xhsMcpPublishReceipts') ?? []) as PublishReceipt[])
        .catch(() => []);
      const rejection = receipts.find(({ rejected }) => rejected);
      if (rejection) throw new PublishError(rejection.text);
      if (receipts.length > 0) return receipts[0].noteId;
      if (page.isClosed()) break;
      await sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    } while (Date.now() < deadline);

    throw new PublishUnconfirmedError();
  } finally {
    await page.removeScriptToEvaluateOnNewDocument(script.identifier).catch(() => {});
    await page
      .evaluate(() => Reflect.get(window, '__xhsMcpReceiptObserver')?.disconnect())
      .catch(() => {});
  }
}

async function findPublishButton(page: Page) {
  const widgets = await page.$$(
    'xhs-publish-btn[is-publish="true"], xhs-publish-btn[submit-text="发布"]:not([is-publish="false"])'
  );
  const buttons = await page.$$('button, [role="button"], .submit-btn, .publish-btn, div.submit');
  for (const candidate of [...widgets, ...buttons]) {
    const matches = await candidate.evaluate((element) => {
      const style = getComputedStyle(element);
      const publishControl =
        element.tagName === 'XHS-PUBLISH-BTN' ||
        /^(发布|发布笔记|发布视频|发表)$/.test(element.textContent?.trim() ?? '');
      return (
        publishControl &&
        element.getClientRects().length > 0 &&
        style.visibility === 'visible' &&
        style.pointerEvents !== 'none' &&
        !element.matches(':disabled, [disabled], [aria-disabled="true"], [submit-disabled="true"]')
      );
    });
    if (matches) return candidate;
  }
  return null;
}
