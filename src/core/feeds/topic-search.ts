import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer';
import { XHSError } from '../../shared/errors';
import { readPageFields, record, stringValue, waitForPageValue } from '../../shared/page-state';
import { XHS_HOME_URL } from '../../shared/xhs.utils';

export interface TopicSummary {
  id: string;
  name: string;
  url?: string;
}

function topicList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  const data = record(value);
  const items = data.items ?? data.list ?? data.value ?? data.data;
  return Array.isArray(items) ? items : undefined;
}

function topicLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value, XHS_HOME_URL);
    if (
      url.origin !== XHS_HOME_URL ||
      url.username ||
      url.password ||
      !/^\/(?:topic|page\/topics)(?:\/|$)/.test(url.pathname)
    )
      return;
    return url.origin + url.pathname;
  } catch {
    return;
  }
}

function normalizeTopics(raw: unknown[], dedicated: boolean): TopicSummary[] {
  const results = new Map<string, TopicSummary>();
  for (const value of raw) {
    const item = record(value);
    const tag = stringValue(item.model_type ?? item.modelType ?? item.type);
    if (tag !== 'topic' && (tag || !dedicated)) continue;
    const topic = record(item.topic ?? item.topicCard ?? item.topic_card ?? item);
    const id = stringValue(topic.id ?? topic.topicId ?? topic.topic_id ?? item.id);
    const name = stringValue(topic.name ?? topic.topicName ?? topic.topic_name ?? topic.title);
    if (!id || !name || results.has(id)) continue;
    const url = topicLink(topic.url ?? topic.link);
    results.set(id, { id, name, ...(url && { url }) });
  }
  return [...results.values()];
}

function isTopicRequest(request: HTTPRequest, keyword: string): boolean {
  const url = new URL(request.url());
  const route = url.pathname.match(/^\/api\/sns\/web\/v[12]\/search\/(topics?|notes)$/)?.[1];
  if (!route || url.protocol !== 'https:' || !url.hostname.endsWith('.xiaohongshu.com'))
    return false;
  const method = request.method();
  if (method !== 'GET' && method !== 'POST') return false;
  try {
    const body = method === 'POST' ? record(JSON.parse(request.postData() ?? '{}')) : {};
    const query = stringValue(body.keyword) ?? url.searchParams.get('keyword');
    const type = stringValue(body.type ?? body.search_type) ?? url.searchParams.get('type');
    return query === keyword && (route !== 'notes' || type === 'topic');
  } catch {
    return false;
  }
}

async function readTopicResponse(response: HTTPResponse): Promise<TopicSummary[] | undefined> {
  if (!response.ok()) throw new Error('Topic request failed');
  const body = await response.json();
  if (body?.success !== true || body.code !== 0) throw new Error('Topic request was rejected');
  const data = record(body.data);
  const dedicated = topicList(data.topics);
  const raw = dedicated ?? topicList(data.items ?? data.feeds);
  if (!raw) return;
  const topics = normalizeTopics(raw, dedicated !== undefined);
  if (
    topics.length ||
    (dedicated && !raw.length) ||
    (!raw.length && (data.has_more === false || data.hasMore === false))
  )
    return topics;
}

export async function readTopicResults(
  page: Page,
  keyword: string,
  limit: number,
  timeout: number,
  navigate: () => Promise<void>
): Promise<{ items: TopicSummary[] }> {
  let observed: { request?: HTTPRequest; topics?: TopicSummary[]; failed?: boolean } = {};
  const onRequest = (request: HTTPRequest) => {
    if (isTopicRequest(request, keyword)) observed = { request };
  };
  const onResponse = async (response: HTTPResponse) => {
    const current = observed;
    if (response.request() !== current.request) return;
    try {
      current.topics = await readTopicResponse(response);
    } catch {
      current.failed = true;
    }
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  try {
    await navigate();
    const items = await waitForPageValue(page, timeout, async () => {
      const address = new URL(page.url());
      if (
        address.origin !== XHS_HOME_URL ||
        address.pathname !== '/search_result' ||
        address.searchParams.get('type') !== 'topic' ||
        address.searchParams.get('keyword') !== keyword
      )
        return;
      const state = await readPageFields(page, 'search', [
        'searchContext',
        'state',
        'topics',
        'feeds',
      ]);
      const context = record(state.searchContext);
      const type = stringValue(context.type ?? context.searchType);
      const query = stringValue(context.keyword);
      if ((query && query !== keyword) || (type && type !== 'topic')) return;
      if (observed.failed) {
        throw new XHSError('The platform reported a topic search error', 'TopicSearchFailed');
      }
      if (state.state !== 'success') return;

      const dedicated = topicList(state.topics);
      const raw =
        dedicated ?? (type === 'topic' || observed.request ? topicList(state.feeds) : undefined);
      if (!raw) return;
      const topics = normalizeTopics(raw, dedicated !== undefined);
      if (observed.topics) {
        if (observed.topics.length === 0) {
          if (raw.length === 0) return [];
          return;
        }
        // Hydration may leave results from the previous query in the other state branch.
        const visible = [topics, normalizeTopics(topicList(state.feeds) ?? [], false)];
        const expected = observed.topics.slice(0, limit);
        for (const candidates of visible) {
          const current = new Map(candidates.map((topic) => [topic.id, topic]));
          if (expected.every(({ id, name }) => current.get(id)?.name === name)) {
            return expected.map((topic) => current.get(topic.id)!);
          }
        }
        return;
      }
      const embedded = record(state.topics);
      if (
        !observed.request &&
        dedicated &&
        stringValue(embedded.keyword) === keyword &&
        (!raw.length || topics.length)
      ) {
        return topics.slice(0, limit);
      }
    });
    if (items === undefined) {
      throw new XHSError(
        'Topic results could not be confirmed for this keyword',
        'TopicSearchUnconfirmed'
      );
    }
    return { items };
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
  }
}
