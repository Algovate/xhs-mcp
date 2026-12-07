import type { ElementHandle, Page } from 'puppeteer';
import { XHSError } from '../../shared/errors';
import { assertFeedPageAccessible } from '../../shared/xhs.utils';

export const SEARCH_FILTER_GROUPS = {
  sort_by: { label: '排序依据', values: ['综合', '最新', '最多点赞', '最多评论', '最多收藏'] },
  note_type: { label: '笔记类型', values: ['不限', '视频', '图文'] },
  publish_time: { label: '发布时间', values: ['不限', '一天内', '一周内', '半年内'] },
} as const;

type Field = keyof typeof SEARCH_FILTER_GROUPS;
export type SearchFilters = { [K in Field]?: (typeof SEARCH_FILTER_GROUPS)[K]['values'][number] };
type FilterOption = { group: string; value: string };

export function resolveSearchFilters(filters?: SearchFilters): FilterOption[] {
  if (filters === undefined) return [];
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) {
    throw new XHSError('Search filters must be an object', 'InvalidSearchFilters');
  }
  for (const field of Object.keys(filters)) {
    if (!Object.hasOwn(SEARCH_FILTER_GROUPS, field)) {
      throw new XHSError(`Unknown search filter: ${field}`, 'InvalidSearchFilters', { field });
    }
  }
  const options: FilterOption[] = [];
  for (const field of Object.keys(SEARCH_FILTER_GROUPS) as Field[]) {
    const value = filters[field];
    if (value === undefined) continue;
    const { label, values } = SEARCH_FILTER_GROUPS[field];
    if (!(values as readonly string[]).includes(value)) {
      throw new XHSError(
        `Invalid value for ${field}. Expected one of: ${values.join(', ')}`,
        'InvalidSearchFilters',
        { field, value }
      );
    }
    if (value !== values[0]) options.push({ group: label, value });
  }
  return options;
}

export async function openSearchFilter(
  page: Page,
  { group, value }: FilterOption,
  timeout: number
): Promise<ElementHandle<HTMLElement>> {
  assertFeedPageAccessible(page);
  try {
    const trigger = await page.waitForSelector('div.filter', { visible: true, timeout });
    if (!trigger) throw new Error('Search filter control is missing');
    try {
      await trigger.hover();
    } finally {
      await trigger.dispose();
    }

    const handle = await page.waitForFunction(
      (label, expected) => {
        for (const section of Array.from(
          document.querySelectorAll('div.filter-panel div.filters')
        )) {
          if (section.querySelector(':scope > span')?.textContent?.trim() !== label) continue;
          const option = Array.from(section.querySelectorAll<HTMLElement>('div.tags')).find(
            (item) =>
              item.innerText.trim() === expected &&
              item.getClientRects().length > 0 &&
              getComputedStyle(item).visibility === 'visible'
          );
          if (option) return option;
        }
        return false;
      },
      { timeout },
      group,
      value
    );

    const option = handle.asElement() as ElementHandle<HTMLElement> | null;
    if (!option) {
      await handle.dispose();
      throw new Error('Search filter option is missing');
    }
    return option;
  } catch (error) {
    assertFeedPageAccessible(page);
    throw new XHSError(
      `Could not select ${group}: ${value}`,
      'SearchFilterUnavailable',
      { group, value },
      error instanceof Error ? error : undefined
    );
  }
}
