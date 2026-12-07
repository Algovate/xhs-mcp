import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer';
import type { FeedItem } from '../../shared/types';
import { XHSError } from '../../shared/errors';
import { assertFeedPageAccessible } from '../../shared/xhs.utils';
import { sleep } from '../../shared/utils';

type SearchOutcome = 'pending' | 'empty' | Set<string> | XHSError;

function isSearchRequest(request: HTTPRequest, keyword: string): boolean {
  const url = new URL(request.url());
  if (
    !url.hostname.endsWith('.xiaohongshu.com') ||
    !/^\/api\/sns\/web\/v[12]\/search\/notes$/.test(url.pathname) ||
    request.method() !== 'POST'
  )
    return false;

  try {
    const body = JSON.parse(request.postData() ?? '');
    return body.keyword === keyword && body.page === 1;
  } catch {
    return false;
  }
}

async function readSearchResponse(response: HTTPResponse): Promise<Set<string> | 'empty'> {
  if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
  const body = await response.json();
  if (body?.success !== true || body.code !== 0 || !body.data) {
    throw new Error('The site rejected the search request');
  }

  const { items, has_more } = body.data;
  if (Array.isArray(items) && items.length > 0) {
    return new Set(
      items.flatMap((item: { id?: unknown; note_id?: unknown; model_type?: unknown }) => {
        if (item?.model_type && item.model_type !== 'note') return [];
        const id = item?.id ?? item?.note_id;
        return typeof id === 'string' ? [id] : [];
      })
    );
  }
  if (has_more === false) return 'empty';
  throw new Error('The response did not confirm an empty search');
}

async function readSearchPage(page: Page, keyword: string) {
  return page
    .evaluate((query) => {
      const search = Reflect.get(window, '__INITIAL_STATE__')?.search;
      const [context, feeds, status] = [search?.searchContext, search?.feeds, search?.state].map(
        (value) => value?.value ?? value?._value ?? value
      );
      const currentKeyword = context?.keyword ?? new URL(location.href).searchParams.get('keyword');
      return {
        feeds: currentKeyword === query && Array.isArray(feeds) ? JSON.stringify(feeds) : null,
        status,
      };
    }, keyword)
    .catch((error: Error) => {
      if (/execution context was destroyed|cannot find context/i.test(error.message)) return null;
      throw error;
    });
}

export async function loadSearchResults(
  page: Page,
  keyword: string,
  timeout: number,
  navigate: () => Promise<void>
): Promise<FeedItem[]> {
  let search: { request?: HTTPRequest; outcome: SearchOutcome } = { outcome: 'pending' };

  const onRequest = (request: HTTPRequest) => {
    if (isSearchRequest(request, keyword)) search = { request, outcome: 'pending' };
  };
  const onResponse = async (response: HTTPResponse) => {
    const request = response.request();
    if (request !== search.request) return;
    const outcome = await readSearchResponse(response).catch(
      (error) => new XHSError(String(error), 'SearchRequestError', { keyword })
    );
    if (request === search.request) search = { request, outcome };
  };
  const onFailed = (request: HTTPRequest) => {
    if (request !== search.request) return;
    search = {
      request,
      outcome: new XHSError('The search request failed to load', 'SearchRequestError', { keyword }),
    };
  };

  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  try {
    await navigate();
    const deadline = Date.now() + timeout;
    do {
      assertFeedPageAccessible(page);
      const snapshot = search;
      const state = await readSearchPage(page, keyword);
      assertFeedPageAccessible(page);
      // A newer request or response invalidates the state read across the browser round trip.
      if (snapshot !== search) continue;

      const { outcome } = snapshot;
      if (outcome instanceof XHSError) throw outcome;
      if (state?.feeds && state.status !== 'loading') {
        const feeds = JSON.parse(state.feeds) as FeedItem[];
        if (feeds.length === 0 && outcome === 'empty') return feeds;
        if (state.status !== 'error' && outcome instanceof Set && outcome.size > 0) {
          const noteIds = new Set(
            feeds.flatMap((feed) => {
              const type = Reflect.get(feed, 'modelType');
              return type && type !== 'note' ? [] : [feed.id];
            })
          );
          if (noteIds.size === outcome.size && Array.from(noteIds).every((id) => outcome.has(id))) {
            return feeds;
          }
        }
      }
      await sleep(100);
    } while (Date.now() < deadline);

    throw new XHSError('Timed out waiting for search results', 'SearchTimeoutError', { keyword });
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
  }
}
