import type { Page } from 'puppeteer';
import { XHSError } from '../../shared/errors';
import { record, stringValue, waitForPageValue } from '../../shared/page-state';
import { NOTE_ID } from '../feeds/note-reference';

export interface NoteSummary {
  id: string;
  title: string;
  authorId?: string;
  authorName?: string;
  coverUrl?: string;
  xsecToken?: string;
  xsecSource?: string;
}

export interface FavoritesResult {
  items: NoteSummary[];
  complete: boolean;
  stopReason: 'limit' | 'end' | 'stalled';
}

export function readNoteCollection(
  value: unknown
): { notes: unknown[]; hasMore?: boolean; cursor?: string | number } | undefined {
  if (Array.isArray(value)) return { notes: value };
  const item = record(value);
  const list = item.list ?? item.items ?? item.data ?? item.value;
  const hasMore = item.hasMore ?? item.has_more;
  if (!Array.isArray(list)) return;
  const cursor = item.cursor ?? item.nextCursor ?? item.next_cursor;
  return {
    notes: list,
    hasMore: typeof hasMore === 'boolean' ? hasMore : undefined,
    cursor: typeof cursor === 'string' || typeof cursor === 'number' ? cursor : undefined,
  };
}

export function activeProfileTab(value: unknown): string | undefined {
  return stringValue(value) ?? stringValue(record(value).query);
}

export function readIndexedNotes(value: unknown, activeTab: unknown) {
  const index = record(activeTab).index;
  if (!Array.isArray(value) || typeof index !== 'number' || !Number.isInteger(index) || index < 0)
    return;
  return readNoteCollection(value[index]);
}

export function normalizeNotes(items: unknown[], authorId?: string): NoteSummary[] {
  const results = new Map<string, NoteSummary>();
  for (const item of items) {
    const data = record(item);
    const card = record(data.noteCard ?? data.note_card ?? data);
    const user = record(card.user ?? data.user);
    const id = stringValue(data.id ?? data.noteId ?? data.note_id ?? card.noteId ?? card.note_id);
    const title = stringValue(card.displayTitle ?? card.display_title ?? card.title) ?? '';
    const owner = stringValue(user.userId ?? user.user_id ?? user.id);
    if (!id || !NOTE_ID.test(id) || results.has(id) || (authorId && owner && owner !== authorId))
      continue;
    const authorName = stringValue(user.nickname ?? user.nick_name);
    const cover = record(card.cover);
    const coverUrl = stringValue(
      cover.urlDefault ?? cover.url_default ?? cover.url ?? card.coverUrl
    );
    const xsecToken = stringValue(
      data.xsecToken ?? data.xsec_token ?? card.xsecToken ?? card.xsec_token
    );
    const xsecSource = stringValue(data.xsecSource ?? data.xsec_source);
    results.set(id, {
      id,
      title,
      ...((owner ?? authorId) && { authorId: owner ?? authorId }),
      ...(authorName && { authorName }),
      ...(coverUrl && { coverUrl }),
      ...(xsecToken && { xsecToken }),
      ...(xsecSource && { xsecSource }),
    });
  }
  return [...results.values()];
}

export function unavailableFavorites(): XHSError {
  return new XHSError(
    'The active collection tab or its results could not be verified',
    'FavoritesUnavailable'
  );
}

interface FavoritesPage {
  openTab(tab: 'collect' | 'fav'): Promise<void>;
  readState(): Promise<Record<string, unknown>>;
}

interface CollectionProgress {
  size: number;
  height: number;
  cursor?: string | number;
}

export async function collectFavorites(
  page: Page,
  limit: number,
  timeout: number,
  source: FavoritesPage
): Promise<FavoritesResult> {
  await source.openTab('collect');
  const items = new Map<string, NoteSummary>();
  let stopReason: FavoritesResult['stopReason'] = 'stalled';
  let usedFallbackTab = false;
  let previous: CollectionProgress | undefined;

  for (let attempt = 0; attempt < 12; attempt++) {
    const batch = await waitForPageValue(page, timeout, async () => {
      const collection = readFavoritesCollection(await source.readState());
      if (!collection) return;

      const notes = normalizeNotes(collection.notes);
      const confirmedEnd =
        collection.hasMore === false && (collection.notes.length === 0 || notes.length > 0);
      const progress = {
        size: collection.notes.length,
        height: await page.evaluate(() => document.body.scrollHeight),
        cursor: collection.cursor,
      };
      const advanced =
        previous &&
        (progress.size > previous.size ||
          progress.height > previous.height ||
          (progress.cursor !== undefined && progress.cursor !== previous.cursor));
      if (confirmedEnd || notes.some(({ id }) => !items.has(id)) || (notes.length && advanced)) {
        return { notes, confirmedEnd, progress };
      }
    });

    if (!batch) {
      if (items.size || usedFallbackTab) break;
      usedFallbackTab = true;
      await source.openTab('fav');
      continue;
    }

    previous = batch.progress;
    for (const note of batch.notes) items.set(note.id, note);
    if (batch.confirmedEnd && items.size <= limit) {
      stopReason = 'end';
      break;
    }
    if (items.size >= limit) {
      stopReason = 'limit';
      break;
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  }

  if (!items.size && stopReason === 'stalled') throw unavailableFavorites();
  return {
    items: [...items.values()].slice(0, limit),
    complete: stopReason !== 'stalled',
    stopReason,
  };
}

function readFavoritesCollection(state: Record<string, unknown>) {
  const active = record(state.activeTab);
  const subTab = stringValue(active.subTab ?? active.sub_tab);
  if (subTab && subTab !== 'note') return;

  const tab = activeProfileTab(state.activeTab);
  if (tab && !['collect', 'collections', 'favorites', 'fav'].includes(tab)) return;
  const dedicated = readNoteCollection(state.collect ?? state.collectNotes);
  return dedicated ?? (tab ? readIndexedNotes(state.notes, state.activeTab) : undefined);
}
