import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer';
import type { FeedItem } from '../../shared/types';
import { XHSError } from '../../shared/errors';
import { assertFeedPageAccessible } from '../../shared/xhs.utils';
import { sleep } from '../../shared/utils';

interface SearchNote {
  id: string;
  token?: string;
  title?: string;
}

type SearchOutcome = 'pending' | 'empty' | SearchNote[] | XHSError;
interface SearchRefresh {
  matchesRequest: (body: Record<string, unknown>) => boolean;
  sorted: boolean;
}

function isSearchRequest(request: HTTPRequest, keyword: string, refresh?: SearchRefresh): boolean {
  const url = new URL(request.url());
  if (
    !url.hostname.endsWith('.xiaohongshu.com') ||
    !/^\/api\/sns\/web\/v[12]\/search\/notes$/.test(url.pathname) ||
    request.method() !== 'POST'
  )
    return false;

  try {
    const body = JSON.parse(request.postData() ?? '');
    return (
      body.keyword === keyword && body.page === 1 && (!refresh || refresh.matchesRequest(body))
    );
  } catch {
    return false;
  }
}

async function readSearchResponse(response: HTTPResponse): Promise<SearchNote[] | 'empty'> {
  if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
  const body = await response.json();
  if (body?.success !== true || body.code !== 0 || !body.data) {
    throw new Error('The site rejected the search request');
  }

  const { items, has_more } = body.data;
  if (Array.isArray(items) && items.length > 0) {
    const notes = new Map<string, SearchNote>();
    let hasNoteItem = false;
    for (const item of items) {
      if (item?.model_type && item.model_type !== 'note') continue;
      hasNoteItem = true;
      const id = item?.id ?? item?.note_id;
      if (typeof id !== 'string' || notes.has(id)) continue;
      const token = item.xsec_token ?? item.xsecToken;
      const title = item.note_card?.display_title ?? item.noteCard?.displayTitle;
      notes.set(id, {
        id,
        token: typeof token === 'string' && token ? token : undefined,
        title: typeof title === 'string' ? title : undefined,
      });
    }
    if (notes.size) return Array.from(notes.values());
    if (!hasNoteItem && has_more === false) return 'empty';
    throw new Error('Search response did not contain usable note identities');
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
  navigate: () => Promise<void>,
  refresh?: SearchRefresh
): Promise<FeedItem[]> {
  let search: { request?: HTTPRequest; outcome: SearchOutcome } = { outcome: 'pending' };

  const onRequest = (request: HTTPRequest) => {
    if (isSearchRequest(request, keyword, refresh)) search = { request, outcome: 'pending' };
  };
  const onResponse = async (response: HTTPResponse) => {
    const request = response.request();
    if (request !== search.request) return;
    const outcome = await readSearchResponse(response).catch(
      (error) => new XHSError(String(error), 'SearchRequestError', { keyword })
    );
    if (request === search.request) search = { ...search, outcome };
  };
  const onFailed = (request: HTTPRequest) => {
    if (request !== search.request) return;
    search = {
      ...search,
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
        const notes = new Map<string, FeedItem>();
        for (const feed of feeds) {
          const type = Reflect.get(feed, 'modelType');
          if ((!type || type === 'note') && !notes.has(feed.id)) notes.set(feed.id, feed);
        }
        if (notes.size === 0 && outcome === 'empty') return [];
        if (state.status !== 'error' && Array.isArray(outcome) && notes.size === outcome.length) {
          const order = Array.from(notes.keys());
          const matches = outcome.every(({ id, token, title }, index) => {
            const note = notes.get(id);
            if (!note) return false;
            const view = note as FeedItem & {
              xsecToken?: string;
              xsec_token?: string;
              noteCard?: { displayTitle?: string };
              note_card?: { display_title?: string };
            };
            return (
              (!refresh?.sorted || id === order[index]) &&
              (token === undefined || token === (view.xsecToken ?? view.xsec_token)) &&
              (title === undefined ||
                title ===
                  (view.noteCard?.displayTitle ?? view.note_card?.display_title ?? view.title))
            );
          });
          if (matches) return feeds;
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
