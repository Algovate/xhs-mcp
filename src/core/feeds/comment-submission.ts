import { randomUUID } from 'node:crypto';
import type { Page } from 'puppeteer';
import { XHSError } from '../../shared/errors';

interface CommentInput {
  feedId: string;
  text: string;
  timeoutMs: number;
  verify?: () => void | Promise<void>;
}

const editorSelector = 'div.input-box div.content-edit p.content-input';
const placeholderSelector = 'div.input-box div.content-edit span';
const submitSelector = 'div.bottom button.submit';

function rejected(message: string): XHSError {
  return new XHSError(message, 'CommentRejected');
}

function unconfirmed(): XHSError {
  return new XHSError(
    'Comment result could not be confirmed. Check the note before submitting again.',
    'CommentUnconfirmed'
  );
}

export async function submitComment(
  page: Page,
  { feedId, text, timeoutMs, verify }: CommentInput
): Promise<void> {
  let editor = await page.$(editorSelector);
  if (!(await editor?.isVisible())) {
    await editor?.dispose().catch(() => {});
    const placeholder = await page
      .waitForSelector(placeholderSelector, {
        visible: true,
        timeout: timeoutMs,
      })
      .catch(() => null);
    if (placeholder) {
      try {
        await placeholder.click();
      } finally {
        await placeholder.dispose().catch(() => {});
      }
    }
    editor = await page
      .waitForSelector(editorSelector, { visible: true, timeout: timeoutMs })
      .catch(() => null);
  }
  if (!editor) throw rejected('Comment editor was not found');

  const key = `__xhsMcpComment_${randomUUID()}`;
  try {
    await editor.click();
    // Insert line breaks as text instead of sending Enter to the comment editor.
    await page.keyboard.sendCharacter(text);
    const button = await page.$(submitSelector);
    if (!button) throw rejected('Comment submit button was not found');
    try {
      const ready = await page.evaluate(
        (element, field, value, id, stateKey) => {
          const selectors =
            '[role="status"], [role="alert"], .toast-message, .toast-success, .toast-error';
          const seen = new WeakMap<Element, string>();
          const state = {
            clicked: false,
            receipt: '',
            cleanup() {
              observer.disconnect();
              window.removeEventListener('click', callbacks.arm, true);
              Reflect.deleteProperty(window, stateKey);
            },
          };
          const callbacks = {
            ready() {
              return (
                location.origin === 'https://www.xiaohongshu.com' &&
                [`/explore/${id}`, `/discovery/item/${id}`].includes(
                  location.pathname.replace(/\/$/, '')
                ) &&
                field.isConnected &&
                element.isConnected &&
                field.innerText.trim() === value.trim() &&
                !element.matches(':disabled, [aria-disabled="true"]') &&
                element.getClientRects().length > 0 &&
                getComputedStyle(element).visibility === 'visible'
              );
            },
            scan() {
              for (const receipt of Array.from(document.querySelectorAll<HTMLElement>(selectors))) {
                if (
                  !receipt.getClientRects().length ||
                  getComputedStyle(receipt).visibility !== 'visible'
                ) {
                  seen.delete(receipt);
                  continue;
                }
                const message = receipt.innerText.trim();
                const old = seen.get(receipt);
                seen.set(receipt, message);
                if (!state.clicked || message === old) continue;
                if (/^(?:评论|留言)(?:发布|发送|提交)?失败(?:$|[ ，！。:：])/.test(message)) {
                  state.receipt = message;
                } else if (
                  !state.receipt &&
                  /^(?:评论|留言)(?:发布|发送|提交)?成功(?:$|[ ，！。:：])/.test(message)
                ) {
                  state.receipt = message;
                }
              }
            },
            arm(event: Event) {
              if (!event.isTrusted || !event.composedPath().includes(element)) return;
              window.removeEventListener('click', callbacks.arm, true);
              if (!callbacks.ready()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                state.receipt = 'Comment target or editor changed before submission';
                return;
              }
              callbacks.scan();
              state.clicked = true;
            },
          };
          if (!callbacks.ready()) return false;
          const observer = new MutationObserver(callbacks.scan);
          observer.observe(document, {
            attributes: true,
            subtree: true,
            childList: true,
            characterData: true,
          });
          Reflect.set(window, stateKey, state);
          window.addEventListener('click', callbacks.arm, true);
          return true;
        },
        button,
        editor,
        text,
        feedId,
        key
      );
      if (!ready)
        throw rejected('Comment target, editor contents or submit button could not be verified');
      try {
        await verify?.();
        await button.click();
        const handle = await page.waitForFunction(
          (stateKey) => Reflect.get(window, stateKey)?.receipt || false,
          { timeout: timeoutMs },
          key
        );
        const receipt = await handle.jsonValue();
        await handle.dispose();
        if (/失败|^Comment target/.test(String(receipt))) throw rejected(String(receipt));
      } catch (error) {
        if (error instanceof XHSError) throw error;
        throw unconfirmed();
      }
    } finally {
      await button.dispose().catch(() => {});
    }
  } finally {
    await page
      .evaluate((stateKey) => Reflect.get(window, stateKey)?.cleanup(), key)
      .catch(() => {});
    await editor.dispose().catch(() => {});
  }
}
