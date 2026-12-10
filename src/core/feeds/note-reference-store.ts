import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  atomicWrite,
  cookieSessionDirectory,
  getCookieScope,
  sameCookieScope,
  type CookieScope,
} from '../../shared/cookies';
import { logger } from '../../shared/logger';
import { NOTE_ID, type NoteReference } from './note-reference';

const TTL = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;
export type ResolvedNoteReference = NoteReference & { xsecToken: string };

export class NoteReferenceStore {
  constructor(
    private readonly cookiePath: string,
    private readonly now: () => number = Date.now
  ) {}

  remember(scope: CookieScope | undefined, items: readonly unknown[]): void {
    if (!scope) return;
    try {
      if (!sameCookieScope(scope, getCookieScope(this.cookiePath))) return;
      const directory = this.directory(scope);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!sameCookieScope(scope, getCookieScope(this.cookiePath))) return;

      const expiresAt = this.now() + TTL;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const data = item as Record<string, unknown>;
        const id = data.id ?? data.noteId ?? data.note_id;
        const token = data.xsecToken ?? data.xsec_token;
        const source = data.xsecSource ?? data.xsec_source;
        if (typeof id !== 'string' || !NOTE_ID.test(id) || typeof token !== 'string' || !token)
          continue;
        atomicWrite(
          join(directory, `${id}.json`),
          JSON.stringify({
            xsecToken: token,
            xsecSource: typeof source === 'string' ? source : undefined,
            expiresAt,
          })
        );
      }
      const entries = readdirSync(directory)
        .filter((name) => NOTE_ID.test(name.replace(/\.json$/, '')) && name.endsWith('.json'))
        .map((name) => {
          const path = join(directory, name);
          return { path, modified: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 };
        })
        .sort((a, b) => b.modified - a.modified);
      for (const { path } of entries.slice(MAX_ENTRIES)) rmSync(path, { force: true });
    } catch {
      logger.debug('Could not update the current note reference cache');
    }
  }

  lookup(scope: CookieScope | undefined, feedId: string): ResolvedNoteReference | undefined {
    if (!scope || !NOTE_ID.test(feedId)) return;
    try {
      const path = join(this.directory(scope), `${feedId}.json`);
      const entry = JSON.parse(readFileSync(path, 'utf8'));
      if (
        sameCookieScope(scope, getCookieScope(this.cookiePath)) &&
        typeof entry?.expiresAt === 'number' &&
        entry.expiresAt > this.now() &&
        typeof entry.xsecToken === 'string' &&
        entry.xsecToken
      ) {
        return { feedId, xsecToken: entry.xsecToken, xsecSource: entry.xsecSource };
      }
    } catch {
      // An absent, invalid or inaccessible entry is a cache miss.
    }
  }

  private directory(scope: CookieScope): string {
    return join(
      cookieSessionDirectory(this.cookiePath, scope.generation),
      'note-references',
      scope.credentialDigest
    );
  }
}
