/**
 * Note service for XHS MCP Server
 * Handles user notes/feeds operations
 */

import type { Config, XHSResponse } from '../../shared/types';
import { BaseService } from '../../shared/base.service';
import { BrowserManager } from '../browser/browser.manager';
import { logger } from '../../shared/logger';
import { NoteParsingError } from '../../shared/errors';
import { navigateToCreatorCenter, verifyCreatorAuth } from '../../shared/creator-center';
import { DeleteService, DeleteResult } from '../deleting/delete.service';
import type { ElementHandle, Page } from 'puppeteer';

export interface UserNote {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly images: readonly string[];
  readonly video?: string;
  readonly publishTime: number;
  readonly updateTime: number;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly shareCount: number;
  readonly collectCount: number;
  readonly tags: readonly string[];
  readonly url: string;
  readonly visibility: 'public' | 'private' | 'friends' | 'unknown';
  readonly visibilityText?: string;
}

export interface UserNotesResult extends XHSResponse<UserNote[]> {
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string;
}

interface NoteExtractionData {
  id: string;
  title: string;
  content: string;
  images: string[];
  publishTime: number;
  updateTime: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  collectCount: number;
  tags: string[];
  url: string;
  visibility: 'public' | 'private' | 'friends' | 'unknown';
  visibilityText: string;
}

/**
 * CSS selectors for note extraction from Creator Center
 */
const NOTE_CURRENT_PAGE_SELECTOR = [
  '[class*="pagination"] [aria-current="page"]',
  '[class*="pagination"] .page-item.active',
  '[class*="pagination"] .number.is-active',
].join(', ');

const NOTE_NEXT_PAGE_SELECTOR = [
  'button[aria-label="下一页"]',
  'button[aria-label="Next page"]',
  'button.btn-next',
  '.pagination .next',
  '[class*="pagination"] [class*="page-next"]',
].join(', ');

const NOTE_SELECTORS = {
  NOTE_ELEMENTS: 'div.note',
  TITLE_ELEMENTS: '[class*="raw"], [class*="title"], [class*="name"]',
  IMAGE_ELEMENTS: 'img[class*="media"], img[class*="cover"], img[class*="thumbnail"]',
  STAT_ELEMENTS: '[class*="count"], [class*="stat"], [class*="number"]',
  TAG_ELEMENTS: '[class*="tag"], [class*="label"]',
  NOTE_LINK: 'a[href*="/explore/"], a[href*="/note/"]',
  VISIBILITY_INDICATORS:
    '[class*="private"], [class*="visibility"], [class*="lock"], [class*="eye"], [class*="public"], [class*="friends"], [class*="status"]',
  PUBLISH_TIME: '[class*="time"], [class*="date"], [class*="publish-time"]',
} as const;

function isNotesPageReady(
  context: {
    transitionKey: string;
    selector: string;
    pageSelector: string;
    previousIds: string[];
    previousPage?: string;
  },
  allowUnchangedCards: boolean
): boolean {
  if (document.querySelector('[class*="pagination"][aria-busy="true"]')) return false;
  const elements = Array.from(document.querySelectorAll(context.selector));
  const cards = elements.flatMap((element) => {
    try {
      const marker = element.getAttribute('data-impression');
      const id = marker && JSON.parse(marker)?.noteTarget?.value?.noteId;
      return typeof id === 'string' && id ? [{ id, element }] : [];
    } catch {
      return [];
    }
  });
  if (cards.length === 0) return false;

  const state = Reflect.get(window, context.transitionKey) as
    | { cards: Element[]; sawBusy: boolean }
    | undefined;
  // A full navigation starts a new document without the previous card snapshot.
  if (!state) return true;
  const { previousIds, previousPage } = context;
  if (cards.some(({ id }) => !previousIds.includes(id))) return true;
  if (cards.length !== elements.length) return false;
  if (
    cards.length === previousIds.length &&
    cards.some(({ id }, index) => id !== previousIds[index])
  )
    return true;

  const currentPage = document.querySelector(context.pageSelector)?.textContent?.trim();
  if (!previousPage || !currentPage || previousPage === currentPage) return false;
  if (state.sawBusy || cards.every(({ element }) => !state.cards.includes(element))) return true;

  // Some pages reuse unchanged cards or remove only part of the previous list.
  // Give the site the full loading window before trusting the new page indicator in that case.
  return allowUnchangedCards;
}

export class NoteService extends BaseService {
  private deleteService: DeleteService;

  constructor(config: Config, browserManager?: BrowserManager) {
    super(config, browserManager);
    this.deleteService = new DeleteService(config, this.browserManager);
  }

  /**
   * Get current user's published notes from creator center
   * @param limit - Maximum number of notes to return (default: 20)
   * @param cursor - Pagination cursor for next page
   * @param browserPath - Optional custom browser path
   * @returns Promise<UserNotesResult> - User notes with pagination info
   */
  async getUserNotes(
    limit: number = 20,
    cursor?: string,
    browserPath?: string
  ): Promise<UserNotesResult> {
    this.validateGetUserNotesParams(limit);

    const page = await this.getBrowserManager().createPage(true, browserPath, true);

    try {
      // Navigate to creator center note manager
      await navigateToCreatorCenter(page);
      await verifyCreatorAuth(page, this.getConfig().xhs.loginOkSelector);

      const { notes, total } = await this.collectNotes(page, limit, cursor);
      const hasMore = notes.length > limit;
      const limitedNotes = this.limitNotes(notes, limit);

      return {
        success: true,
        data: limitedNotes,
        total,
        hasMore,
        ...(hasMore ? { nextCursor: limitedNotes[limitedNotes.length - 1].id } : {}),
        operation: 'getUserNotes',
      } as unknown as UserNotesResult;
    } catch (error) {
      logger.error(`Failed to get user notes: ${error}`);
      return {
        success: false,
        data: [],
        total: 0,
        hasMore: false,
        error: error instanceof Error ? error.message : String(error),
        operation: 'getUserNotes',
      } as unknown as UserNotesResult;
    } finally {
      await page.close();
    }
  }

  /**
   * Validate parameters for getUserNotes method
   */
  private validateGetUserNotesParams(limit: number): void {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new NoteParsingError('Limit must be a positive integer', { limit });
    }
    if (limit > 100) {
      throw new NoteParsingError('Limit cannot exceed 100', { limit });
    }
  }

  /**
   * Extract notes from creator center page
   */
  private async extractNotesFromCreatorCenter(page: Page): Promise<NoteExtractionData[]> {
    try {
      const notesData = await page.evaluate((selectors: typeof NOTE_SELECTORS) => {
        const notes: NoteExtractionData[] = [];

        // Find note elements using the creator center selector
        const noteElements = Array.from(document.querySelectorAll(selectors.NOTE_ELEMENTS));

        noteElements.forEach((element: Element) => {
          try {
            // Extract note data from element
            const publishTime = Date.now();
            const note: NoteExtractionData = {
              id: '',
              title: '',
              content: '',
              images: [],
              publishTime,
              updateTime: publishTime,
              likeCount: 0,
              commentCount: 0,
              shareCount: 0,
              collectCount: 0,
              tags: [],
              url: '',
              visibility: 'unknown',
              visibilityText: '',
            };

            // Extract note ID from data attributes or impression data
            const impressionData = element.getAttribute('data-impression');
            if (impressionData) {
              try {
                const parsed = JSON.parse(impressionData);
                const noteId = parsed?.noteTarget?.value?.noteId;
                if (noteId) {
                  note.id = noteId;
                  note.url = `https://www.xiaohongshu.com/explore/${noteId}`;
                }
              } catch (e) {
                // Ignore parsing errors
              }
            }

            // Extract title/content
            const titleElement = element.querySelector(selectors.TITLE_ELEMENTS);
            if (titleElement) {
              const title = titleElement.textContent?.trim() ?? '';
              note.title = title;
              note.content = title;
            }

            // Extract images - try multiple approaches for creator center
            const imageSelectors = [
              selectors.IMAGE_ELEMENTS,
              'img', // Try all img elements
              '[class*="image"]',
              '[class*="photo"]',
              '[class*="pic"]',
              '[class*="img"]',
              '[style*="background-image"]', // Background images
              'div[class*="cover"] img',
              'div[class*="thumbnail"] img',
              'div[class*="media"] img',
            ];

            let imageElements: any[] = [];
            for (const selector of imageSelectors) {
              const elements = element.querySelectorAll(selector);
              if (elements.length > 0) {
                imageElements = Array.from(elements);
                break;
              }
            }

            imageElements.forEach((img: Element) => {
              let src = '';

              // Try different ways to get image source
              const htmlImg = img as HTMLImageElement;
              if (htmlImg.src) {
                src = htmlImg.src;
              } else if (htmlImg.style && htmlImg.style.backgroundImage) {
                // Extract from background-image CSS
                const bgMatch = htmlImg.style.backgroundImage.match(/url\(['"]?([^'"]+)['"]?\)/);
                if (bgMatch) {
                  src = bgMatch[1];
                }
              } else if (img.getAttribute('data-src')) {
                // Lazy loaded images
                src = img.getAttribute('data-src') || '';
              } else if (img.getAttribute('data-original')) {
                // Another lazy loading attribute
                src = img.getAttribute('data-original') || '';
              }

              if (
                src &&
                !src.includes('avatar') &&
                !src.includes('icon') &&
                !src.includes('logo') &&
                !src.includes('placeholder') &&
                src.startsWith('http')
              ) {
                note.images.push(src);
              }
            });

            // Extract stats - look for numbers in the element
            const allText = element.textContent || '';
            const numbers = allText.match(/\d+/g) || [];

            // Try to extract stats from text content
            if (numbers.length >= 4) {
              // Assuming order: like, comment, share, collect, view
              note.likeCount = parseInt(numbers[0] || '0') || 0;
              note.commentCount = parseInt(numbers[1]) || 0;
              note.shareCount = parseInt(numbers[2]) || 0;
              note.collectCount = parseInt(numbers[3]) || 0;
            }

            // Extract publish time
            const timeElement = element.querySelector(selectors.PUBLISH_TIME);
            if (timeElement) {
              const timeText = timeElement.textContent?.trim() || '';
              if (timeText.includes('发布于')) {
                // Parse Chinese date format
                const dateMatch = timeText.match(
                  /(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})/
                );
                if (dateMatch) {
                  const [, year, month, day, hour, minute] = dateMatch;
                  const publishDate = new Date(
                    parseInt(year),
                    parseInt(month) - 1,
                    parseInt(day),
                    parseInt(hour),
                    parseInt(minute)
                  );
                  note.publishTime = publishDate.getTime();
                  note.updateTime = publishDate.getTime();
                }
              }
            }

            // Extract visibility information
            const elementText = element.textContent?.toLowerCase() || '';
            if (elementText.includes('仅自己可见')) {
              note.visibility = 'private';
              note.visibilityText = '仅自己可见';
            } else if (elementText.includes('朋友可见')) {
              note.visibility = 'friends';
              note.visibilityText = '朋友可见';
            } else if (elementText.includes('公开')) {
              note.visibility = 'public';
              note.visibilityText = '公开';
            } else {
              // Default to public for notes without explicit visibility indicators
              note.visibility = 'public';
              note.visibilityText = '公开';
            }

            // Extract tags
            const tagElements = element.querySelectorAll(selectors.TAG_ELEMENTS);
            tagElements.forEach((tag: Element) => {
              const tagText = tag.textContent?.trim();
              if (tagText?.startsWith('#')) {
                note.tags.push(tagText);
              }
            });

            if (note.id) {
              notes.push(note);
            }
          } catch (error) {
            // Ignore extraction errors for individual notes
          }
        });

        return notes;
      }, NOTE_SELECTORS);

      return notesData;
    } catch (error) {
      throw new NoteParsingError(
        'Failed to extract notes from creator center',
        { operation: 'extractNotesFromCreatorCenter' },
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  /**
   * Limit notes array to specified count
   */
  private limitNotes(notes: NoteExtractionData[], limit: number): UserNote[] {
    return notes.slice(0, limit).map((note) => ({
      id: note.id,
      title: note.title,
      content: note.content,
      images: Object.freeze([...note.images]),
      publishTime: note.publishTime,
      updateTime: note.updateTime,
      likeCount: note.likeCount,
      commentCount: note.commentCount,
      shareCount: note.shareCount,
      collectCount: note.collectCount,
      tags: Object.freeze([...note.tags]),
      url: note.url,
      visibility: note.visibility,
      visibilityText: note.visibilityText,
    }));
  }

  private async collectNotes(page: Page, limit: number, cursor?: string) {
    const seen = new Set<string>();
    const visited = new Set<string>();
    const notes: NoteExtractionData[] = [];
    let pastCursor = !cursor;
    const total = await page
      .$eval('[class*="pagination"][data-total]', (element) =>
        Number(element.getAttribute('data-total'))
      )
      .catch(() => undefined);

    while (notes.length <= limit) {
      const current = await this.extractNotesFromCreatorCenter(page);
      const activePage = await page
        .$eval(NOTE_CURRENT_PAGE_SELECTOR, (element) => element.textContent?.trim())
        .catch(() => undefined);
      const fingerprint = JSON.stringify([activePage, current.map(({ id }) => id)]);
      if (visited.has(fingerprint)) break;
      visited.add(fingerprint);

      for (const note of current) {
        if (seen.has(note.id)) continue;
        seen.add(note.id);
        if (pastCursor) notes.push(note);
        else if (note.id === cursor) pastCursor = true;
      }
      if (notes.length > limit) break;

      const next = await page.$(NOTE_NEXT_PAGE_SELECTOR);
      if (!next) break;
      const enabled = await next.evaluate(
        (element) =>
          !element.matches(
            ':disabled, [disabled], [aria-disabled="true"], .disabled, .is-disabled'
          ) && element.getClientRects().length > 0
      );
      if (!enabled) {
        await next.dispose();
        break;
      }

      try {
        await this.advanceNotesPage(
          page,
          next,
          current.map(({ id }) => id),
          activePage
        );
      } finally {
        await next.dispose();
      }
    }

    if (!pastCursor) {
      throw new NoteParsingError('Note cursor was not found. Restart from the first page.', {
        cursor,
      });
    }
    const knownTotal = typeof total === 'number' && Number.isSafeInteger(total) ? total : 0;
    return { notes, total: Math.max(knownTotal, seen.size) };
  }

  private async advanceNotesPage(
    page: Page,
    next: ElementHandle<Element>,
    previousIds: string[],
    previousPage?: string
  ) {
    const transitionKey = '__xhsMcpNotePageTransition';
    await page.evaluate(
      (selector, key) => {
        const busySelector = '[class*="pagination"][aria-busy="true"]';
        const cards = Array.from(document.querySelectorAll(selector));
        const state = {
          cards,
          sawBusy: Boolean(document.querySelector(busySelector)),
          stop() {
            observer.disconnect();
          },
        };
        const observer = new MutationObserver((records) => {
          state.sawBusy ||=
            Boolean(document.querySelector(busySelector)) ||
            records.some(
              (record) =>
                record.oldValue === 'true' &&
                record.target instanceof Element &&
                record.target.matches('[class*="pagination"]')
            );
        });
        observer.observe(document, {
          subtree: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['aria-busy'],
        });
        Reflect.set(window, key, state);
      },
      NOTE_SELECTORS.NOTE_ELEMENTS,
      transitionKey
    );

    const context = {
      transitionKey,
      selector: NOTE_SELECTORS.NOTE_ELEMENTS,
      pageSelector: NOTE_CURRENT_PAGE_SELECTOR,
      previousIds,
      previousPage,
    };
    try {
      await next.click();
      const updated = await page.waitForFunction(
        isNotesPageReady,
        { timeout: this.config.browser.defaultTimeout },
        context,
        false
      );
      await updated.dispose();
    } catch (error) {
      if (
        !(error instanceof Error && error.name === 'TimeoutError') ||
        !(await page.evaluate(isNotesPageReady, context, true))
      ) {
        throw error;
      }
    } finally {
      await page
        .evaluate((key) => {
          Reflect.get(window, key)?.stop();
          Reflect.deleteProperty(window, key);
        }, transitionKey)
        .catch(() => {});
    }
  }

  /**
   * Delete a specific note by ID
   * @param noteId - The ID of the note to delete
   * @param browserPath - Optional custom browser path
   * @returns Promise<DeleteResult> - Delete operation result
   */
  async deleteNote(noteId: string, browserPath?: string): Promise<DeleteResult> {
    return this.deleteService.deleteNote(noteId, browserPath);
  }

  /**
   * Delete the last published note
   * @param browserPath - Optional custom browser path
   * @returns Promise<DeleteResult> - Delete operation result
   */
  async deleteLastPublishedNote(browserPath?: string): Promise<DeleteResult> {
    return this.deleteService.deleteLastPublishedNote(browserPath);
  }
}
