/**
 * Cookie management for XHS MCP Server
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { Cookie, CookiesInfo } from './types';
import { XHSError } from './errors';
import { getConfig } from './config';
import { logger } from './logger';

const INITIAL_SESSION = 'initial';
const SESSION_ID = /^[a-f0-9-]{36}$/;

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function getCookieSession(path = getConfig().paths.cookiesFile): string {
  try {
    const session = readFileSync(`${path}.session`, 'utf8');
    if (!SESSION_ID.test(session)) throw new Error('Invalid cookie session marker');
    return session;
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    return INITIAL_SESSION;
  }
}

export function cookieSessionDirectory(path: string, session: string): string {
  return join(`${path}.sessions`, session);
}

function sessionCookiePath(path: string, session: string): string {
  return join(cookieSessionDirectory(path, session), 'cookies.json');
}

function activeCookiePath(path: string, session: string): string {
  const scoped = sessionCookiePath(path, session);
  return session === INITIAL_SESSION && !statSync(scoped, { throwIfNoEntry: false })
    ? path
    : scoped;
}

export function getCookiesFilePath(): string {
  const path = getConfig().paths.cookiesFile;
  return activeCookiePath(path, getCookieSession(path));
}

export function loadCookies(
  path = getConfig().paths.cookiesFile,
  session = getCookieSession(path)
): Cookie[] | null {
  try {
    const content = readFileSync(activeCookiePath(path, session), 'utf8');
    return session === getCookieSession(path) ? (JSON.parse(content) as Cookie[]) : null;
  } catch (error) {
    if (!isMissingFile(error)) {
      logger.error(`Could not read the saved Cookie file at ${path}`);
    }
    return null;
  }
}

export interface CookieScope {
  generation: string;
  credentialDigest: string;
}

export function scopeForCookies(
  generation: string,
  cookies: readonly Cookie[] | null
): CookieScope | undefined {
  if (!Array.isArray(cookies)) return;
  const credentials = new Set<string>();
  for (const cookie of cookies) {
    if (
      cookie?.name === 'web_session' &&
      typeof cookie.value === 'string' &&
      cookie.value &&
      /^\.?(?:www\.)?xiaohongshu\.com$/i.test(cookie.domain) &&
      (cookie.expires === undefined || cookie.expires < 0 || cookie.expires * 1000 > Date.now())
    ) {
      credentials.add(cookie.value);
    }
  }
  if (credentials.size !== 1) return;
  const [credential] = credentials;
  return {
    generation,
    credentialDigest: createHash('sha256').update(credential).digest('hex'),
  };
}

export function inspectSavedSession(path: string): 'present' | 'missing' | 'unreadable' {
  try {
    const generation = getCookieSession(path);
    const cookies: unknown = JSON.parse(readFileSync(activeCookiePath(path, generation), 'utf8'));
    if (!Array.isArray(cookies)) return 'unreadable';
    if (generation !== getCookieSession(path)) return 'missing';
    return scopeForCookies(generation, cookies) ? 'present' : 'missing';
  } catch (error) {
    return isMissingFile(error) ? 'missing' : 'unreadable';
  }
}

export function getCookieScope(path: string): CookieScope | undefined {
  const generation = getCookieSession(path);
  return scopeForCookies(generation, loadCookies(path, generation));
}

export function sameCookieScope(left: CookieScope, right: CookieScope | undefined): boolean {
  return left.generation === right?.generation && left.credentialDigest === right.credentialDigest;
}

export function atomicWrite(path: string, content: string): void {
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(staging, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

export function saveCookies(
  cookies: Cookie[],
  path = getConfig().paths.cookiesFile,
  session = getCookieSession(path)
): void {
  if (!cookies?.length || session !== getCookieSession(path)) return;

  try {
    mkdirSync(cookieSessionDirectory(path, session), { recursive: true, mode: 0o700 });
    if (session !== getCookieSession(path)) return;

    // Each session has its own destination. An in-flight write cannot replace a later session.
    atomicWrite(sessionCookiePath(path, session), JSON.stringify(cookies, null, 2));
  } catch (error) {
    if (session !== getCookieSession(path)) return;
    logger.error(`Failed to save cookies to ${path}: ${error}`);
    throw new XHSError(`Failed to save cookies: ${error}`, 'CookieSaveError', {}, error as Error);
  }
}

export function deleteCookiesFile(path = getConfig().paths.cookiesFile): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const sessions = `${path}.sessions`;
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    atomicWrite(`${path}.session`, randomUUID());
    rmSync(path, { force: true });
    for (const session of readdirSync(sessions)) {
      if (
        (session === INITIAL_SESSION || SESSION_ID.test(session)) &&
        session !== getCookieSession(path)
      ) {
        rmSync(cookieSessionDirectory(path, session), { recursive: true, force: true });
      }
    }
    return true;
  } catch (error) {
    logger.error(`Failed to delete cookies file ${path}: ${error}`);
    return false;
  }
}

export function getCookiesInfo(): CookiesInfo {
  const path = getConfig().paths.cookiesFile;
  const session = getCookieSession(path);
  const filePath = activeCookiePath(path, session);
  const cookies = loadCookies(path, session);
  const stats = statSync(filePath, { throwIfNoEntry: false });

  return {
    filePath,
    fileExists: Boolean(stats),
    cookieCount: cookies?.length ?? 0,
    lastModified: stats?.mtime.getTime(),
  };
}
