import type { ElementHandle, Page } from 'puppeteer';
import { PublishError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { PUBLISH_VISIBILITY_LABELS, type PublishVisibility } from './publish.types';
import { withPublishOption } from './publish-select';

const topicLinks = 'a[data-topic]';
const topicOptions = '#creator-editor-topic-container .item';

export async function insertPublishTopics(
  page: Page,
  editor: ElementHandle<Element>,
  tags: string[],
  timeout: number
): Promise<void> {
  for (const tag of tags) {
    await editor.evaluate((element) => {
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
        element.focus();
        element.setSelectionRange(element.value.length, element.value.length);
      } else if (element instanceof HTMLElement && element.isContentEditable) {
        element.focus();
        const selection = getSelection();
        selection?.selectAllChildren(element);
        selection?.collapseToEnd();
      }
    });

    const previous = await editor.$$eval(topicLinks, (links) => links.length);
    await editor.type(` #${tag}`);
    const candidate = await page
      .waitForFunction(
        (selector, topic) => {
          return (
            Array.from(document.querySelectorAll<HTMLElement>(selector)).find((row) => {
              const name = row.querySelector<HTMLElement>('.name')?.innerText ?? row.innerText;
              return (
                name.trim().replace(/^#+/, '').toLowerCase() === topic &&
                row.getClientRects().length > 0 &&
                getComputedStyle(row).visibility === 'visible'
              );
            }) ?? false
          );
        },
        { timeout },
        topicOptions,
        tag.toLowerCase()
      )
      .catch((error: Error) => {
        if (error.name === 'TimeoutError') return null;
        throw error;
      });

    if (!candidate) {
      logger.warn(`No exact topic for #${tag}; keeping it as plain text`);
      await editor.type(' ');
      continue;
    }

    try {
      const option = candidate.asElement() as ElementHandle<HTMLElement> | null;
      if (!option) throw new PublishError(`Could not select topic #${tag}`);
      await option.click();
      const added = await page.waitForFunction(
        (element, selector, count) => {
          const links = element.querySelectorAll(selector);
          if (links.length <= count) return false;
          return { count: links.length, data: links[count].getAttribute('data-topic') };
        },
        { timeout },
        editor,
        topicLinks,
        previous
      );
      try {
        const result = await added.jsonValue();
        const name = result && JSON.parse(result.data ?? 'null')?.name;
        if (
          !result ||
          result.count !== previous + 1 ||
          typeof name !== 'string' ||
          name.trim().replace(/^#+/, '').toLowerCase() !== tag.toLowerCase()
        ) {
          throw new Error('The editor inserted a different topic');
        }
      } finally {
        await added.dispose();
      }
    } catch (error) {
      throw new PublishError(
        `Could not confirm topic #${tag}`,
        { tag },
        error instanceof Error ? error : undefined
      );
    } finally {
      await candidate.dispose();
    }
  }
}

const visibilityOptions = '.d-options-wrapper .d-grid-item .custom-option';

export function validatePublishVisibility(visibility?: PublishVisibility): void {
  if (
    visibility !== undefined &&
    (typeof visibility !== 'string' || !Object.hasOwn(PUBLISH_VISIBILITY_LABELS, visibility))
  ) {
    throw new PublishError('Visibility must be public, private, or friends');
  }
}

export async function withPublishVisibility<T>(
  page: Page,
  visibility: PublishVisibility,
  timeout: number,
  run: (verify: () => Promise<void>) => Promise<T>
): Promise<T> {
  validatePublishVisibility(visibility);
  const message = `Could not confirm publish visibility: ${visibility}`;
  let selectionConfirmed = false;
  try {
    return await withPublishOption(
      page,
      {
        label: PUBLISH_VISIBILITY_LABELS[visibility],
        optionSelector: visibilityOptions,
        controlSelector: '.permission-card-wrapper',
        labelSelector: '.d-select-content',
      },
      timeout,
      async (verify) => {
        selectionConfirmed = true;
        return run(async () => {
          try {
            await verify();
          } catch (error) {
            throw new PublishError(
              message,
              { visibility },
              error instanceof Error ? error : undefined
            );
          }
        });
      }
    );
  } catch (error) {
    if (selectionConfirmed) throw error;
    throw new PublishError(message, { visibility }, error instanceof Error ? error : undefined);
  }
}
