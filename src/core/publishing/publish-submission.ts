import { randomUUID } from 'node:crypto';
import type { Page } from 'puppeteer';
import { PublishError, PublishUnconfirmedError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';

type PublishReceipt = { text: string; noteId: string | null; rejected: boolean };

function observePublishReceipts(expectedOrigin: string, binding: string, button?: Element): void {
  if (window !== window.top || location.origin !== expectedOrigin) return;

  // The same-origin result page can recover a toast from the editor after navigation.
  const state: { clicked: boolean; receipts: PublishReceipt[] } = { clicked: false, receipts: [] };
  try {
    const stored = sessionStorage.getItem(binding);
    if (!button && stored) Object.assign(state, JSON.parse(stored));
  } catch {
    // Some documents have no accessible session storage.
  }
  Reflect.set(window, `${binding}State`, state);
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
  const callbacks = {
    persist() {
      try {
        sessionStorage.setItem(binding, JSON.stringify(state));
      } catch {
        // The current document remains readable through its in-memory state.
      }
    },
    arm(event: Event) {
      if (!button || !event.isTrusted || !event.composedPath().includes(button)) return;
      for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        if (
          element.getClientRects().length > 0 &&
          getComputedStyle(element).visibility === 'visible'
        ) {
          observed.set(element, JSON.stringify([element.innerText.trim(), element.dataset.noteId]));
        }
      }
      state.clicked = true;
      window.removeEventListener('click', callbacks.arm, true);
      callbacks.persist();
    },
    scan() {
      if (!state.clicked) return;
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
          /^(?:发布成功|提交成功|已提交审核|published successfully)(?:$|[，！。!,. :：])/i.test(
            text
          );
        if (rejected || confirmed) {
          state.receipts.push({
            text,
            noteId: !rejected && /^[a-f0-9]{24}$/i.test(id) ? id : null,
            rejected,
          });
          callbacks.persist();
        }
      }
    },
  };
  if (button) window.addEventListener('click', callbacks.arm, true);
  const observer = new MutationObserver(callbacks.scan);
  window.addEventListener('pagehide', callbacks.scan);
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  Reflect.set(window, `${binding}Cleanup`, () => {
    observer.disconnect();
    window.removeEventListener('pagehide', callbacks.scan);
    window.removeEventListener('click', callbacks.arm, true);
  });
}

export async function submitPublishForm(
  page: Page,
  timeout: number,
  verify?: () => Promise<void>
): Promise<string | null> {
  const button = await findPublishButton(page);
  if (!button) throw new PublishError('Could not find an available publish button');

  const origin = new URL(page.url()).origin;
  const binding = `__xhsMcpPublishReceipt_${randomUUID().replaceAll('-', '')}`;
  let script: Awaited<ReturnType<Page['evaluateOnNewDocument']>> | undefined;
  try {
    script = await page.evaluateOnNewDocument(observePublishReceipts, origin, binding);
    await page.evaluate(observePublishReceipts, origin, binding, button);
    await verify?.();
    try {
      await button.click();
    } catch (error) {
      logger.debug('Publish dispatch could not be observed, waiting for a receipt:', error);
    }

    const deadline = Date.now() + timeout;
    while (!page.isClosed()) {
      const receipts = await page
        .evaluate((key) => {
          const state = Reflect.get(window, `${key}State`) as
            | { receipts: PublishReceipt[] }
            | undefined;
          return state?.receipts ?? [];
        }, binding)
        .catch(() => []);
      const rejection = receipts.find(({ rejected }) => rejected);
      if (rejection) throw new PublishError(rejection.text);
      if (receipts.length > 0) return receipts[0].noteId;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(100, remaining));
    }

    throw new PublishUnconfirmedError();
  } finally {
    if (script) {
      await page.removeScriptToEvaluateOnNewDocument(script.identifier).catch(() => {});
    }
    await page
      .evaluate((key) => {
        Reflect.get(window, `${key}Cleanup`)?.();
        Reflect.deleteProperty(window, `${key}Cleanup`);
        Reflect.deleteProperty(window, `${key}State`);
        sessionStorage.removeItem(key);
      }, binding)
      .catch(() => {});
    await button.dispose().catch(() => {});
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
