import type { Page } from 'puppeteer';
/**
 * Feed operations service for XHS MCP Server
 */

import {
  Config,
  FeedListResult,
  SearchResult,
  FeedDetailResult,
  CommentResult,
  FeedItem,
} from '../../shared/types';
import {
  BrowserNavigationError,
  FeedError,
  FeedParsingError,
  FeedNotFoundError,
  NotLoggedInError,
  XHSError,
} from '../../shared/errors';
import { BaseService } from '../../shared/base.service';
import { BrowserManager } from '../browser/browser.manager';
import {
  makeSearchUrl,
  makeFeedDetailUrl,
  extractInitialState,
  isLoggedIn,
  assertFeedPageAccessible,
} from '../../shared/xhs.utils';
import { getCookieScope, sameCookieScope } from '../../shared/cookies';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';
import { parseNoteReference, type NoteReference, type NoteReferenceInput } from './note-reference';
import { NoteReferenceStore, type ResolvedNoteReference } from './note-reference-store';
import { submitComment } from './comment-submission';
import { loadSearchResults } from './search-results';
import { boundedListLimit } from '../../shared/page-state';
import { readTopicResults } from './topic-search';
import { loadFeedComments, validateCommentLimit } from './feed-comments';
import {
  matchesSearchFilters,
  openSearchFilter,
  resolveSearchFilters,
  type SearchFilters,
} from './search-filters';

export class FeedService extends BaseService {
  constructor(config: Config, browserManager?: BrowserManager) {
    super(config, browserManager);
  }

  private readonly noteReferences = new NoteReferenceStore(this.config.paths.cookiesFile);

  private async resolveNote(page: Page, reference: NoteReference): Promise<ResolvedNoteReference> {
    if (reference.xsecToken) return { ...reference, xsecToken: reference.xsecToken };
    const stored = this.noteReferences.lookup(
      await this.browserManager.getActivePageCookieScope(page),
      reference.feedId
    );
    if (!stored) {
      throw new XHSError(
        'Search for the note in this session or provide a note URL with its token',
        'NoteReferenceMissing'
      );
    }
    return stored;
  }

  private async openNotePage(page: Page, detailUrl: string): Promise<void> {
    try {
      await this.browserManager.navigateWithRetry(page, detailUrl);
    } catch {
      const target = new URL(detailUrl);
      throw new BrowserNavigationError('Could not open the note page', {
        url: target.origin + target.pathname,
      });
    }
  }

  private async assertNoteSession(page: Page, reference: NoteReference): Promise<void> {
    if (reference.xsecToken) return;
    const scope = await this.browserManager.getActivePageCookieScope(page);
    if (!scope || !sameCookieScope(scope, getCookieScope(this.config.paths.cookiesFile))) {
      throw new XHSError(
        'The saved login session changed. Search for the note again.',
        'NoteReferenceMissing'
      );
    }
  }

  async getFeedList(browserPath?: string): Promise<FeedListResult> {
    try {
      const page = await this.getBrowserManager().createPage(true, browserPath, true);

      try {
        await this.getBrowserManager().navigateWithRetry(page, this.getConfig().xhs.homeUrl);
        await sleep(1000);
        assertFeedPageAccessible(page);

        // Check if logged in
        if (!(await isLoggedIn(page))) {
          throw new NotLoggedInError('Must be logged in to access feed list', {
            operation: 'get_feed_list',
          });
        }

        // Extract feed data using a more targeted approach
        let feedData: string | null = null;
        let attempts = 0;
        const maxAttempts = 10;

        while (attempts < maxAttempts && !feedData) {
          assertFeedPageAccessible(page);
          await sleep(2000); // Wait 2 seconds between attempts
          attempts++;

          feedData = (await page.evaluate(`
            (() => {
              if (window.__INITIAL_STATE__ && window.__INITIAL_STATE__.feed && window.__INITIAL_STATE__.feed.feeds && window.__INITIAL_STATE__.feed.feeds._value) {
                try {
                  // Try to serialize just the feeds data to avoid circular reference issues
                  const feedsData = window.__INITIAL_STATE__.feed.feeds._value;
                  return JSON.stringify(feedsData);
                } catch (e) {
                  logger.warn('Failed to serialize feeds data:', e.message);
                  return null;
                }
              }
              return null;
            })()
          `)) as string | null;

          if (feedData) {
            logger.info(`Feed results loaded after ${attempts} attempts`);
            break;
          }
        }

        if (!feedData) {
          throw new FeedParsingError(
            `Could not extract feed data after ${maxAttempts} attempts. The page may not be fully loaded or the state structure has changed.`,
            {
              url: this.getConfig().xhs.homeUrl,
              suggestion: 'Try logging in first using xhs_auth_login tool',
            }
          );
        }

        const feedsValue = JSON.parse(feedData) as unknown[];
        this.noteReferences.remember(
          await this.browserManager.getActivePageCookieScope(page),
          feedsValue
        );

        return {
          success: true,
          feeds: feedsValue as FeedItem[],
          count: feedsValue.length,
          source: 'home_page',
          url: this.getConfig().xhs.homeUrl,
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      if (error instanceof XHSError) {
        throw error;
      }
      logger.error(`Failed to get feed list: ${error}`);
      throw new XHSError(
        `Failed to get feed list: ${error}`,
        'GetFeedListError',
        {},
        error as Error
      );
    }
  }

  async searchFeeds(
    keyword: string,
    browserPath?: string,
    filters?: SearchFilters
  ): Promise<SearchResult> {
    if (!keyword || !keyword.trim()) {
      throw new FeedError('Search keyword cannot be empty');
    }

    const trimmedKeyword = keyword.trim();
    const options = resolveSearchFilters(filters);

    try {
      const page = await this.getBrowserManager().createPage(true, browserPath, true);

      try {
        const searchUrl = makeSearchUrl(trimmedKeyword);
        const timeout = this.config.browser.defaultTimeout;
        let feeds = await loadSearchResults(page, trimmedKeyword, timeout, () =>
          this.getBrowserManager().navigateWithRetry(page, searchUrl, 'domcontentloaded')
        );

        const applied: typeof options = [];
        for (const filter of options) {
          applied.push(filter);
          const option = await openSearchFilter(page, filter, Math.min(timeout, 5000));
          try {
            feeds = await loadSearchResults(page, trimmedKeyword, timeout, () => option.click(), {
              matchesRequest: (body) => matchesSearchFilters(body, applied),
              sorted: applied[0].field === 'sort_by',
            });
          } finally {
            await option.dispose();
          }
        }

        this.noteReferences.remember(
          await this.browserManager.getActivePageCookieScope(page),
          feeds
        );
        return {
          success: true,
          keyword: trimmedKeyword,
          feeds,
          count: feeds.length,
          searchUrl,
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      if (error instanceof XHSError) {
        throw error;
      }
      logger.error(`Feed search failed for keyword '${trimmedKeyword}': ${error}`);
      throw new XHSError(
        `Feed search failed: ${error}`,
        'SearchFeedsError',
        { keyword: trimmedKeyword },
        error as Error
      );
    }
  }

  async searchTopics(keyword: string, limit = 20, browserPath?: string) {
    const query = typeof keyword === 'string' ? keyword.trim() : '';
    if (!query) throw new FeedError('Topic keyword cannot be empty');
    boundedListLimit(limit);
    const url = new URL(makeSearchUrl(query));
    url.searchParams.set('type', 'topic');
    const page = await this.browserManager.createPage(true, browserPath, true);
    try {
      return await readTopicResults(page, query, limit, this.config.browser.defaultTimeout, () =>
        this.browserManager.navigateWithRetry(page, url.toString(), 'domcontentloaded')
      );
    } finally {
      await page.close();
    }
  }

  async getFeedDetail(
    feedId: string,
    xsecToken: string,
    browserPath?: string,
    commentLimit?: number
  ): Promise<FeedDetailResult> {
    return this.readNote({ feedId, xsecToken }, browserPath, commentLimit);
  }

  async readNote(
    input: NoteReferenceInput,
    browserPath?: string,
    commentLimit?: number
  ): Promise<FeedDetailResult> {
    const reference = parseNoteReference(input);
    const { feedId } = reference;
    validateCommentLimit(commentLimit);

    try {
      const page = await this.getBrowserManager().createPage(true, browserPath, true);

      try {
        const { xsecToken, xsecSource } = await this.resolveNote(page, reference);
        const detailUrl = makeFeedDetailUrl(feedId, xsecToken, xsecSource);
        await this.openNotePage(page, detailUrl);
        assertFeedPageAccessible(page);
        const state = await extractInitialState(page);
        assertFeedPageAccessible(page);

        const noteData = state?.note as Record<string, unknown>;
        if (!state || !noteData || !noteData.noteDetailMap) {
          throw new FeedParsingError(`Could not extract note details for feed: ${feedId}`, {
            feedId,
          });
        }

        const noteDetailMap = noteData.noteDetailMap as Record<string, unknown>;
        if (!Object.hasOwn(noteDetailMap, feedId)) {
          throw new FeedNotFoundError(`Feed ${feedId} not found in note details`, {
            feedId,
            availableFeeds: Object.keys(noteDetailMap),
          });
        }

        const detail = noteDetailMap[feedId] as Record<string, unknown>;
        if (commentLimit !== undefined) {
          detail.comments = await loadFeedComments(
            page,
            feedId,
            commentLimit,
            this.config.browser.defaultTimeout
          );
        }

        await this.assertNoteSession(page, reference);
        return {
          success: true,
          feedId,
          detail,
          url: detailUrl,
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      if (error instanceof XHSError) {
        throw error;
      }
      logger.error(`Failed to get feed detail for ${feedId}: ${error}`);
      throw new XHSError(
        `Failed to get feed detail: ${error}`,
        'GetFeedDetailError',
        { feedId },
        error as Error
      );
    }
  }

  async commentOnFeed(
    feedId: string,
    xsecToken: string,
    note: string,
    browserPath?: string
  ): Promise<CommentResult> {
    return this.commentOnNoteReference({ feedId, xsecToken }, note, browserPath);
  }

  async commentOnNoteReference(
    input: NoteReferenceInput,
    note: string,
    browserPath?: string
  ): Promise<CommentResult> {
    const reference = parseNoteReference(input);
    const { feedId } = reference;
    if (typeof note !== 'string' || !note.trim())
      throw new FeedError('Comment note cannot be empty');

    try {
      const page = await this.getBrowserManager().createPage(false, browserPath, true);

      try {
        const { xsecToken, xsecSource } = await this.resolveNote(page, reference);
        const detailUrl = makeFeedDetailUrl(feedId, xsecToken, xsecSource);
        await this.openNotePage(page, detailUrl);
        await sleep(1000);
        assertFeedPageAccessible(page);

        // Check if logged in
        if (!(await isLoggedIn(page))) {
          throw new NotLoggedInError('Must be logged in to comment on feeds', {
            operation: 'comment_on_feed',
            feedId,
          });
        }

        await submitComment(page, {
          feedId,
          text: note,
          timeoutMs: this.config.browser.defaultTimeout,
          verify: () => this.assertNoteSession(page, reference),
        });

        return {
          success: true,
          message: 'Comment submitted successfully',
          feedId,
          note,
          url: detailUrl,
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      if (error instanceof XHSError) {
        throw error;
      }
      logger.error(`Failed to comment on feed ${feedId}: ${error}`);
      throw new XHSError(
        `Failed to comment on feed: ${error}`,
        'CommentOnFeedError',
        { feedId },
        error as Error
      );
    }
  }
}
