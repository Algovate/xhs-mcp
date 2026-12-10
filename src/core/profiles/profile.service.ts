import type { Page } from 'puppeteer';
import { BaseService } from '../../shared/base.service';
import { getCookieScope, sameCookieScope, type CookieScope } from '../../shared/cookies';
import { NotLoggedInError, XHSError } from '../../shared/errors';
import {
  boundedListLimit,
  readPageFields,
  record,
  stringValue,
  waitForPageValue,
} from '../../shared/page-state';
import { assertFeedPageAccessible, isLoggedIn, XHS_HOME_URL } from '../../shared/xhs.utils';
import { NOTE_ID } from '../feeds/note-reference';
import { NoteReferenceStore } from '../feeds/note-reference-store';
import {
  activeProfileTab,
  collectFavorites,
  normalizeNotes,
  readIndexedNotes,
  readNoteCollection,
  unavailableFavorites,
  type FavoritesResult,
  type NoteSummary,
} from './profile-collections';

export interface PublicProfile {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  bio?: string;
  followers?: number;
  following?: number;
}

function profileIdentity(data: Record<string, unknown>): string | undefined {
  return stringValue(data.userId ?? data.user_id ?? data.id);
}

function assertProfileId(value: string): void {
  if (typeof value !== 'string' || !NOTE_ID.test(value)) {
    throw new XHSError('Provide a valid internal XiaoHongShu user ID', 'InvalidUserId');
  }
}

function identityMismatch(): XHSError {
  return new XHSError(
    'The profile page does not match the requested account',
    'ProfileIdentityMismatch'
  );
}

function unavailableProfile(): XHSError {
  return new XHSError('The requested profile data could not be verified', 'ProfileDataUnavailable');
}

function exactCount(value: unknown): number | undefined {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

export class ProfileService extends BaseService {
  private readonly references = new NoteReferenceStore(this.config.paths.cookiesFile);

  async getProfile(userId: string, browserPath?: string): Promise<PublicProfile> {
    assertProfileId(userId);
    return this.withPage(browserPath, async (page) => {
      await this.navigateProfile(page, userId);
      return (await this.readProfile(page, userId, false)).profile;
    });
  }

  async getAuthorNotes(
    userId: string,
    limit = 20,
    browserPath?: string
  ): Promise<{ items: NoteSummary[]; scope: 'first_page' }> {
    assertProfileId(userId);
    boundedListLimit(limit);
    return this.withPage(browserPath, async (page) => {
      await this.navigateProfile(page, userId);
      const { notes = [] } = await this.readProfile(page, userId, true);
      const items = normalizeNotes(notes, userId).slice(0, limit);
      if (notes.length && !items.length) throw unavailableProfile();
      this.references.remember(await this.browserManager.getActivePageCookieScope(page), items);
      return { items, scope: 'first_page' };
    });
  }

  async getSelfProfile(browserPath?: string): Promise<PublicProfile> {
    return this.withPage(browserPath, async (page) => {
      const scope = this.browserManager.getPageCookieScope(page);
      const userId = await this.getSelfId(page);
      await this.navigateProfile(page, userId);
      const { profile } = await this.readProfile(page, userId, false, true);
      await this.assertCurrentScope(page, scope);
      return profile;
    });
  }

  async listFavorites(limit = 20, browserPath?: string): Promise<FavoritesResult> {
    boundedListLimit(limit);
    return this.withPage(browserPath, async (page) => {
      const scope = this.browserManager.getPageCookieScope(page);
      const id = await this.getSelfId(page);
      const result = await collectFavorites(
        page,
        limit,
        Math.min(3500, this.config.browser.defaultTimeout),
        {
          openTab: (tab) => this.navigateProfile(page, id, tab),
          readState: () => this.readOwnedFavoritesState(page, id),
        }
      );
      await this.assertCurrentScope(page, scope);
      this.references.remember(scope, result.items);
      return result;
    });
  }

  private async readOwnedFavoritesState(page: Page, id: string): Promise<Record<string, unknown>> {
    this.assertProfileRoute(page, id, 'collect');
    const state = await readPageFields(page, 'user', [
      'userPageData',
      'currentUser',
      'activeTab',
      'collect',
      'collectNotes',
      'notes',
    ]);
    const owner = this.profileOwner(state.userPageData);
    this.assertCurrentUser(state.currentUser, id);
    if (owner && owner !== id) throw identityMismatch();
    return state;
  }

  private async withPage<T>(
    browserPath: string | undefined,
    read: (page: Page) => Promise<T>
  ): Promise<T> {
    const page = await this.browserManager.createPage(true, browserPath, true);
    try {
      return await read(page);
    } finally {
      await page.close();
    }
  }

  private async navigateProfile(page: Page, id: string, tab?: string): Promise<void> {
    const url = new URL(`/user/profile/${id}`, XHS_HOME_URL);
    if (tab) url.searchParams.set('tab', tab);
    if (tab === 'fav') url.searchParams.set('subTab', 'note');
    await this.browserManager.navigateWithRetry(page, url.toString(), 'domcontentloaded');
    this.assertProfileRoute(page, id, tab);
  }

  private assertProfileRoute(page: Page, id: string, tab?: string): void {
    assertFeedPageAccessible(page);
    const url = new URL(page.url());
    if (url.origin !== XHS_HOME_URL || url.pathname.replace(/\/$/, '') !== `/user/profile/${id}`) {
      throw identityMismatch();
    }
    if (tab) {
      const subTab = url.searchParams.get('subTab');
      if (
        !['collect', 'fav'].includes(url.searchParams.get('tab') ?? '') ||
        (subTab !== null && subTab !== 'note')
      ) {
        throw unavailableFavorites();
      }
    }
  }

  private profileOwner(value: unknown): string | undefined {
    const data = record(value);
    return profileIdentity(record(data.basicInfo ?? data.basic_info)) ?? profileIdentity(data);
  }

  private assertCurrentUser(value: unknown, id: string): void {
    const actual = profileIdentity(record(value));
    if (actual && actual !== id) throw identityMismatch();
  }

  private async assertCurrentScope(page: Page, scope: CookieScope | undefined): Promise<void> {
    if (
      scope &&
      (!sameCookieScope(scope, await this.browserManager.getActivePageCookieScope(page)) ||
        !sameCookieScope(scope, getCookieScope(this.config.paths.cookiesFile)))
    ) {
      throw new NotLoggedInError('The login session changed. Retry under the current account.');
    }
  }

  private async getSelfId(page: Page): Promise<string> {
    await this.browserManager.navigateWithRetry(
      page,
      this.config.xhs.exploreUrl,
      'domcontentloaded'
    );
    const id = await waitForPageValue(page, this.config.browser.defaultTimeout, async () => {
      if (new URL(page.url()).origin !== XHS_HOME_URL || !(await isLoggedIn(page))) return;
      const [user, sidebar] = await Promise.all([
        readPageFields(page, 'user', ['currentUser', 'loginUser', 'userInfo']),
        readPageFields(page, 'sidebar', ['user']),
      ]);
      for (const candidate of [user.currentUser, user.loginUser, sidebar.user, user.userInfo]) {
        const data = record(candidate);
        const id = profileIdentity(data);
        if (id && NOTE_ID.test(id) && stringValue(data.nickname ?? data.nick_name)) return id;
      }
    });
    if (!id) throw new NotLoggedInError('Sign in before requesting the current account');
    return id;
  }

  private async readProfile(page: Page, id: string, withNotes: boolean, self = false) {
    const snapshot = await waitForPageValue(page, this.config.browser.defaultTimeout, async () => {
      this.assertProfileRoute(page, id);
      const state = await readPageFields(page, 'user', [
        'userPageData',
        'notes',
        'currentUser',
        'activeTab',
      ]);
      if (self) this.assertCurrentUser(state.currentUser, id);
      const data = record(state.userPageData);
      const owner = this.profileOwner(data);
      if (owner && owner !== id) throw identityMismatch();
      const basic = record(data.basicInfo ?? data.basic_info);
      const nickname = stringValue(basic.nickname ?? basic.nick_name);
      const tab = activeProfileTab(state.activeTab);
      if (withNotes && tab && !['note', 'notes'].includes(tab)) return;
      const indexed = tab ? readIndexedNotes(state.notes, state.activeTab) : undefined;
      const notes = (
        indexed ??
        (Array.isArray(state.notes) && state.notes.some(Array.isArray)
          ? undefined
          : readNoteCollection(state.notes))
      )?.notes;
      if (!owner && notes?.length) {
        const authors = normalizeNotes(notes).flatMap(({ authorId }) =>
          authorId ? [authorId] : []
        );
        if (authors.length && authors.every((authorId) => authorId !== id))
          throw identityMismatch();
      }
      if (!nickname || (withNotes && !notes)) return;
      const interactions = Array.isArray(data.interactions) ? data.interactions.map(record) : [];
      const followers = exactCount(
        basic.followers ?? interactions.find(({ type }) => type === 'fans')?.count
      );
      const following = exactCount(
        basic.following ?? interactions.find(({ type }) => type === 'follows')?.count
      );
      const avatarUrl = stringValue(basic.imageb ?? basic.avatar ?? basic.image);
      const bio = stringValue(basic.desc ?? basic.bio);
      const profile: PublicProfile = {
        userId: id,
        nickname,
        ...(avatarUrl && { avatarUrl }),
        ...(bio && { bio }),
        ...(followers !== undefined && { followers }),
        ...(following !== undefined && { following }),
      };
      return { profile, notes };
    });
    if (!snapshot) throw unavailableProfile();
    return snapshot;
  }
}
