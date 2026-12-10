/**
 * Publishing service for XHS MCP Server
 */

import { Page } from 'puppeteer';
import { Config } from '../../shared/types';
import { PublishError } from '../../shared/errors';
import { BaseService } from '../../shared/base.service';
import { BrowserManager } from '../browser/browser.manager';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';
import { ImageDownloader } from '../../shared/image-downloader';
import { submitPublishForm } from './publish-submission';
import { insertPublishTopics, withPublishVisibility } from './publish-editor';
import type { PublishDeclarations, PublishFormOptions, PublishVisibility } from './publish.types';
import { withPublishDeclarations } from './publish-declarations';
import {
  COMMON_STATUS_SELECTORS,
  COMMON_TEXT_PATTERNS,
  COMMON_FILE_SELECTORS,
} from '../../shared/selectors';

// Constants for video publishing
export const VIDEO_TIMEOUTS = {
  PAGE_LOAD: 3000,
  TAB_SWITCH: 2000,
  VIDEO_PROCESSING: 10000,
  CONTENT_WAIT: 1000,
  UPLOAD_READY: 1000,
  UPLOAD_START: 3000,
  PROCESSING_CHECK: 3000,
  COMPLETION_CHECK: 2000,
  PROCESSING_TIMEOUT: 120000, // 2 minutes
  COMPLETION_TIMEOUT: 300000, // 5 minutes
} as const;

export const SELECTORS = {
  FILE_INPUT: COMMON_FILE_SELECTORS.FILE_INPUT,
  SUCCESS_INDICATORS: COMMON_STATUS_SELECTORS.SUCCESS,
  ERROR_INDICATORS: COMMON_STATUS_SELECTORS.ERROR,
  PROCESSING_INDICATORS: COMMON_STATUS_SELECTORS.PROCESSING,
  COMPLETION_INDICATORS: [
    '.upload-complete',
    '.processing-complete',
    '.video-ready',
    '[class*="complete"]',
    '[class*="ready"]',
  ],
  TOAST_SELECTORS: COMMON_STATUS_SELECTORS.TOAST,
} as const;

export const TEXT_PATTERNS = COMMON_TEXT_PATTERNS;

export abstract class PublishBaseService extends BaseService {
  protected imageDownloader: ImageDownloader;

  constructor(config: Config, browserManager?: BrowserManager) {
    super(config, browserManager);
    this.imageDownloader = new ImageDownloader('./temp_images');
  }

  // Helper methods for element detection and text matching
  protected async findElementBySelectors(
    page: Page,
    selectors: readonly string[]
  ): Promise<any | null> {
    for (const selector of selectors) {
      const element = await page.$(selector);
      if (element) {
        logger.debug(`Found element with selector: ${selector}`);
        return element;
      }
    }
    return null;
  }

  protected async getElementText(element: Element): Promise<string | null> {
    try {
      return await (element as any).page().evaluate((el: Element) => el.textContent, element);
    } catch (error) {
      logger.warn(`Failed to get element text: ${error}`);
      return null;
    }
  }

  protected async checkTextPatterns(
    text: string | null,
    patterns: readonly string[]
  ): Promise<boolean> {
    if (!text) return false;
    return patterns.some((pattern) => text.includes(pattern));
  }

  protected async checkElementForPatterns(
    page: Page,
    selectors: readonly string[],
    patterns: readonly string[]
  ): Promise<{ found: boolean; text?: string; element?: any }> {
    for (const selector of selectors) {
      const element = await page.$(selector);
      if (element) {
        const text = await this.getElementText(element as unknown as Element);
        if (text && (await this.checkTextPatterns(text, patterns))) {
          return { found: true, text, element };
        }
      }
    }
    return { found: false };
  }

  protected async waitForCondition(
    condition: () => Promise<boolean>,
    timeout: number,
    checkInterval: number = 1000,
    errorMessage: string
  ): Promise<void> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      if (await condition()) {
        return;
      }
      await sleep(checkInterval);
    }

    throw new PublishError(errorMessage);
  }

  protected async fillTitle(page: Page, title: string): Promise<void> {
    // Wait for a likely title input to appear
    try {
      await page.waitForSelector(
        'input.c-input_inner, input.c-input, input[placeholder*="标题"], .title-input input, input[class*="title"]',
        { timeout: 10000 }
      );
    } catch (error) {
      // Continue without waiting if not found purely by selector
    }

    const titleSelectors = [
      'input.c-input_inner', // specific for recent Xiaohongshu creator UI
      'input.c-input',
      'input[placeholder*="标题"]',
      'input[placeholder*="填写标题会有更多赞哦"]',
      'input[placeholder*="title"]',
      'input[data-placeholder*="标题"]',
      '.title-input input',
      'input[placeholder*="请输入标题"]',
      'input[name="title"]',
      'input[id*="title"]',
      'input[class*="title"]',
      'input[type="text"]', // Fallbacks
      'div[contenteditable="true"]',
      'textarea[placeholder*="标题"]',
      'textarea[placeholder*="title"]',
    ];

    for (const selector of titleSelectors) {
      try {
        const titleInput = await page.$(selector);
        if (titleInput) {
          // Scroll into view just in case it's off screen
          await page.evaluate((el) => {
            if (el && typeof el.scrollIntoView === 'function') {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }, titleInput);
          await sleep(500);

          const isVisible = await titleInput.isIntersectingViewport();

          if (isVisible) {
            await titleInput.click();
            await sleep(500); // Wait for focus

            // clear existing input if any
            await titleInput.click({ clickCount: 3 });
            await titleInput.press('Backspace');

            await titleInput.type(title);
            return;
          }
        }
      } catch (error) {
        // Continue to next selector
      }
    }

    // If no specific input found, try to find any visible input or textarea on the page
    try {
      const allInputs = await page.$$('input, textarea');

      for (let i = 0; i < allInputs.length; i++) {
        const input = allInputs[i];
        try {
          const type = await page.evaluate((el) => el.getAttribute('type'), input);

          // avoid file inputs or hidden inputs
          if (type !== 'file' && type !== 'hidden') {
            await page.evaluate((el) => {
              if (el && typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            }, input);
            await sleep(500);

            const isVisible = await input.isIntersectingViewport();

            if (isVisible) {
              await input.click();
              await sleep(500);

              // clear existing input if any
              await input.click({ clickCount: 3 });
              await input.press('Backspace');

              await input.type(title);
              return;
            }
          }
        } catch (error) {
          // Continue to next input
        }
      }
    } catch (error) {
      // Fall through to error
    }

    throw new PublishError('Could not find title input field');
  }

  protected async findContentElement(page: Page): Promise<any | null> {
    try {
      // Strategy 1: Try div[contenteditable="true"] (simple and direct)
      const contentEditable = await page.$('div[contenteditable="true"]');
      if (contentEditable) {
        const isVisible = await contentEditable.isIntersectingViewport();
        if (isVisible) {
          return contentEditable;
        }
      }

      // Strategy 2: Try div.tiptap.ProseMirror (primary selector for creator platform)
      const tiptapEditor = await page.$('div.tiptap.ProseMirror');
      if (tiptapEditor) {
        const isVisible = await tiptapEditor.isIntersectingViewport();
        if (isVisible) {
          return tiptapEditor;
        }
      }

      // Strategy 3: Try div[role="textbox"][contenteditable="true"] (specific selector)
      const roleTextbox = await page.$('div[role="textbox"][contenteditable="true"]');
      if (roleTextbox) {
        const isVisible = await roleTextbox.isIntersectingViewport();
        if (isVisible) {
          return roleTextbox;
        }
      }

      // Strategy 4: Try div.ql-editor (legacy selector)
      const qlEditor = await page.$('div.ql-editor');
      if (qlEditor) {
        return qlEditor;
      }

      // Strategy 5: Try to find textarea or contenteditable
      const contentSelectors = [
        '.tiptap.ProseMirror',
        'textarea[placeholder*="正文"]',
        'textarea[multiline]',
        'div[data-placeholder*="正文"]',
        '.content-editor',
        'div[role="textbox"]',
        'textbox[role="textbox"]',
        'textbox[multiline]',
      ];

      for (const selector of contentSelectors) {
        const element = await page.$(selector);
        if (element) {
          return element;
        }
      }

      // Strategy 6: Try to find any multiline textbox (fallback)
      const multilineTextboxes = await page.$$('textbox[multiline]');
      for (const element of multilineTextboxes) {
        const isVisible = await element.isIntersectingViewport();
        if (isVisible) {
          return element;
        }
      }

      return null;
    } catch (error) {
      return null;
    }
  }

  protected async findTextboxByPlaceholder(page: Page): Promise<any | null> {
    try {
      // Find all p elements
      const pElements = await page.$$('p');

      // Look for element with data-placeholder containing "输入正文描述"
      for (const p of pElements) {
        const placeholder = await page.evaluate((el) => el.getAttribute('data-placeholder'), p);
        if (placeholder?.includes('输入正文描述')) {
          return p;
        }
      }

      return null;
    } catch (error) {
      return null;
    }
  }

  protected async findTextboxParent(page: Page, element: Element): Promise<any> {
    try {
      return await page.evaluateHandle((el) => el.parentElement, element);
    } catch (error) {
      return null;
    }
  }

  protected async fillContent(page: Page, content: string): Promise<void> {
    // Wait for content area to appear
    try {
      await page.waitForSelector(
        'div[role="textbox"][contenteditable="true"], .tiptap.ProseMirror, div[contenteditable="true"], textarea, [role="textbox"], .ql-editor, textbox[multiline]',
        { timeout: 10000 }
      );
    } catch (error) {
      // Continue without waiting
    }

    let contentElement = await this.findContentElement(page);

    if (!contentElement) {
      // Try alternative approach
      const textboxElement = await this.findTextboxByPlaceholder(page);
      if (textboxElement) {
        contentElement = await this.findTextboxParent(page, textboxElement);
      }
    }

    if (!contentElement) {
      // Try to find any contenteditable or textarea element
      try {
        const allContentElements = await page.$$(
          'div[role="textbox"][contenteditable="true"], .tiptap.ProseMirror, div[contenteditable="true"], textarea, [role="textbox"], .ql-editor, p[contenteditable="true"], textbox[multiline]'
        );

        for (let i = 0; i < allContentElements.length; i++) {
          const element = allContentElements[i];
          try {
            const isVisible = await element.isIntersectingViewport();
            const tagName = await page.evaluate((el) => el.tagName, element);
            const contentEditable = await page.evaluate(
              (el) => el.getAttribute('contenteditable'),
              element
            );
            const role = await page.evaluate((el) => el.getAttribute('role'), element);
            const className = await page.evaluate((el) => el.className, element);
            const multiline = await page.evaluate((el) => el.getAttribute('multiline'), element);

            if (
              isVisible &&
              (contentEditable === 'true' ||
                tagName === 'TEXTAREA' ||
                role === 'textbox' ||
                className.includes('ql-editor') ||
                className.includes('tiptap') ||
                multiline === '')
            ) {
              contentElement = element;
              break;
            }
          } catch (error) {
            // Continue to next element
          }
        }
      } catch (error) {
        // Continue to next strategy
      }
    }

    if (!contentElement) {
      // Last resort: try to find any element that might be for content
      try {
        const allElements = await page.$$('*');

        for (let i = 0; i < Math.min(allElements.length, 50); i++) {
          // Limit to first 50 elements
          const element = allElements[i];
          try {
            const isVisible = await element.isIntersectingViewport();
            const tagName = await page.evaluate((el) => el.tagName, element);
            const contentEditable = await page.evaluate(
              (el) => el.getAttribute('contenteditable'),
              element
            );
            const className = await page.evaluate((el) => el.className, element);
            const placeholder = await page.evaluate(
              (el) => el.getAttribute('placeholder'),
              element
            );

            if (
              isVisible &&
              (contentEditable === 'true' ||
                tagName === 'TEXTAREA' ||
                className.includes('content') ||
                className.includes('editor') ||
                placeholder?.includes('内容') ||
                placeholder?.includes('正文'))
            ) {
              contentElement = element;
              break;
            }
          } catch (error) {
            // Ignore errors for individual elements
          }
        }
      } catch (error) {
        // Fall through to error
      }
    }

    if (!contentElement) {
      throw new PublishError('Could not find content input field');
    }

    try {
      await contentElement.click();
      await sleep(500); // Wait for focus
      await (contentElement as any).type(content);
    } catch (error) {
      throw new PublishError(`Failed to fill content: ${error}`);
    }
  }

  protected preparePublishForm(
    page: Page,
    tags: string,
    visibility?: PublishVisibility,
    declarations?: PublishDeclarations
  ): Promise<void> {
    return this.withPublishFormOptions(page, { tags, visibility, declarations }, async () => {});
  }

  protected submitConfiguredPost(
    page: Page,
    options: PublishFormOptions,
    timeout?: number
  ): Promise<string | null> {
    return this.withPublishFormOptions(page, options, (verify) =>
      this.submitPost(page, timeout, verify)
    );
  }

  private async withPublishFormOptions<T>(
    page: Page,
    { tags = '', visibility, declarations }: PublishFormOptions,
    submit: (verify?: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    const topicNames = tags
      .split(',')
      .map((tag) => tag.trim().replace(/^#+/, '').trim())
      .filter(Boolean);
    if (topicNames.length > 0) {
      const editor = await this.findContentElement(page);
      if (!editor) throw new PublishError('Could not find the topic editor');
      await insertPublishTopics(
        page,
        editor,
        topicNames,
        Math.min(this.config.browser.defaultTimeout, 2500)
      );
    }
    const timeout = Math.min(this.config.browser.defaultTimeout, 5000);
    const finish = async (verifyVisibility?: () => Promise<void>) => {
      if (!declarations?.original && !declarations?.aiGenerated) return submit(verifyVisibility);

      return withPublishDeclarations(page, declarations, timeout, async (verifyDeclarations) => {
        const verify = async () => {
          await verifyDeclarations();
          await verifyVisibility?.();
        };
        await verify();
        return submit(verify);
      });
    };
    if (visibility === undefined) return finish();
    return withPublishVisibility(page, visibility, timeout, finish);
  }

  protected submitPost(
    page: Page,
    timeout = 60_000,
    verify?: () => Promise<void>
  ): Promise<string | null> {
    return submitPublishForm(page, timeout, verify);
  }
}
