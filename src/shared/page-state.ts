import type { Page } from 'puppeteer';
import { XHSError } from './errors';
import { sleep } from './utils';
import { assertFeedPageAccessible } from './xhs.utils';

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function boundedListLimit(limit: number = 20): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new XHSError('limit must be an integer between 1 and 50', 'InvalidLimit');
  }
  return limit;
}

export async function readPageFields(
  page: Page,
  domain: string,
  fields: readonly string[]
): Promise<Record<string, unknown>> {
  return page.evaluate(
    (key, names) => {
      const state = Reflect.get(globalThis, '__INITIAL_STATE__');
      let remaining = 10_000;
      const reader = {
        unwrap(value: unknown, depth: number): unknown {
          if (--remaining < 0) return undefined;
          if (value == null || typeof value !== 'object') return value;
          if (depth === 0) return undefined;
          if (Array.isArray(value))
            return value.slice(0, 150).map((item) => reader.unwrap(item, depth - 1));
          const object = value as Record<string, unknown>;
          if (
            '_rawValue' in object ||
            '_value' in object ||
            object.__v_isRef === true ||
            ('value' in object &&
              Object.keys(object).every((key) => key === 'value' || key === 'dep'))
          ) {
            return reader.unwrap(object._rawValue ?? object._value ?? object.value, depth - 1);
          }
          return Object.fromEntries(
            Object.entries(object)
              .filter(([key]) => key !== 'dep' && key !== '__proto__')
              .map(([key, value]) => [key, reader.unwrap(value, depth - 1)])
          );
        },
      };
      const section = state?.[key];
      return Object.fromEntries(names.map((name) => [name, reader.unwrap(section?.[name], 8)]));
    },
    domain,
    fields
  );
}

export async function waitForPageValue<T>(
  page: Page,
  timeout: number,
  read: () => Promise<T | undefined>
): Promise<T | undefined> {
  const deadline = Date.now() + timeout;
  do {
    assertFeedPageAccessible(page);
    try {
      const current = await read();
      if (current !== undefined) return current;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/execution context was destroyed|cannot find context|cannot find default execution context/i.test(
          error.message
        )
      ) {
        throw error;
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(Math.min(80, deadline - Date.now()));
  } while (!page.isClosed());
  return undefined;
}
