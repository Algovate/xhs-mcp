import type { Page } from 'puppeteer';
import { XHSError } from '../../shared/errors';
import { sleep } from '../../shared/utils';
import { assertFeedPageAccessible } from '../../shared/xhs.utils';

export const MAX_COMMENT_LIMIT = 100;

const LOAD_BUDGET_MS = 8000;
const SCROLL_BUDGET = 12;
const MAX_STALLED_SCROLLS = 2;
const SCROLL_WAIT_MS = 850;
const POLL_INTERVAL_MS = 100;

type PrimaryComment = { id: string } & Record<string, unknown>;
type CommentSnapshot = { list: PrimaryComment[]; hasMore: boolean | null };
type CommentPage = CommentSnapshot & { count: number; stopReason: 'limit' | 'end' | 'stalled' };

export function validateCommentLimit(limit?: number): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_COMMENT_LIMIT)) {
    throw new XHSError(
      `comment_limit must be an integer between 1 and ${MAX_COMMENT_LIMIT}`,
      'InvalidCommentLimit'
    );
  }
}

async function readComments(page: Page, feedId: string): Promise<CommentSnapshot> {
  assertFeedPageAccessible(page);
  const snapshot = await page.evaluate((id) => {
    const note = Reflect.get(window, '__INITIAL_STATE__')?.note?.noteDetailMap?.[id];
    const raw = note?.comments?.value ?? note?.comments?._value ?? note?.comments;
    const source = raw?.list?.value ?? raw?.list?._value ?? raw?.list;
    const list: PrimaryComment[] = [];
    if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item?.id !== 'string' || !item.id) continue;
        const comment = { ...item } as PrimaryComment;
        delete comment.subComments;
        delete comment.sub_comments;
        list.push(comment);
      }
    }
    const end = Array.from(
      document.querySelectorAll('.comments-container .end-container, .no-comments-text')
    ).some(
      (marker) =>
        marker.getClientRects().length > 0 && getComputedStyle(marker).visibility === 'visible'
    );
    const hasMore = raw?.hasMore?.value ?? raw?.hasMore?._value ?? raw?.hasMore;
    return JSON.stringify({
      list,
      hasMore: end ? false : typeof hasMore === 'boolean' ? hasMore : null,
    });
  }, feedId);
  assertFeedPageAccessible(page);
  return JSON.parse(snapshot) as CommentSnapshot;
}

async function advanceComments(page: Page): Promise<void> {
  await page.evaluate(() => {
    const area = document.querySelector('.comments-container');
    const rows = area?.querySelectorAll('.parent-comment');
    const tail = rows?.length ? rows[rows.length - 1] : area;
    tail?.scrollIntoView({ block: 'end' });

    const scroll = Array.from(
      document.querySelectorAll('.note-scroller, .comments-container')
    ).find((element) => element.scrollHeight > element.clientHeight);
    if (scroll) scroll.scrollBy(0, Math.max(100, scroll.clientHeight));
    else window.scrollBy(0, 400);
  });
}

async function waitForCommentProgress(
  page: Page,
  feedId: string,
  comments: ReadonlyMap<string, PrimaryComment>,
  deadline: number
): Promise<{ snapshot: CommentSnapshot; advanced: boolean }> {
  const nextCheck = Math.min(deadline, Date.now() + SCROLL_WAIT_MS);
  let snapshot: CommentSnapshot;
  do {
    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, nextCheck - Date.now())));
    snapshot = await readComments(page, feedId);
    if (snapshot.list.some(({ id }) => !comments.has(id))) return { snapshot, advanced: true };
    if (snapshot.hasMore === false) break;
  } while (Date.now() < nextCheck);
  return { snapshot, advanced: false };
}

export async function loadFeedComments(
  page: Page,
  feedId: string,
  limit: number,
  timeout: number
): Promise<CommentPage> {
  const deadline = Date.now() + Math.min(timeout, LOAD_BUDGET_MS);
  const comments = new Map<string, PrimaryComment>();
  let snapshot = await readComments(page, feedId);
  let stalled = 0;

  for (let attempt = 0; ; attempt++) {
    for (const comment of snapshot.list) comments.set(comment.id, comment);
    let stopReason: CommentPage['stopReason'] | undefined;
    if (comments.size >= limit) stopReason = 'limit';
    else if (snapshot.hasMore === false) stopReason = 'end';
    else if (attempt >= SCROLL_BUDGET || stalled >= MAX_STALLED_SCROLLS || Date.now() >= deadline)
      stopReason = 'stalled';

    if (stopReason) {
      const list = Array.from(comments.values()).slice(0, limit);
      return {
        list,
        count: list.length,
        hasMore: comments.size > limit ? true : snapshot.hasMore,
        stopReason,
      };
    }

    await advanceComments(page);
    const next = await waitForCommentProgress(page, feedId, comments, deadline);
    snapshot = next.snapshot;
    stalled = next.advanced ? 0 : stalled + 1;
  }
}
