import { BaseService } from '../../shared/base.service';
import { NotLoggedInError, XHSError } from '../../shared/errors';

const creatorOrigin = 'https://creator.xiaohongshu.com';
const basePath = '/api/galaxy/creator/datacenter/note/base';
const permissionPath = '/api/galaxy/creator/datacenter/permission/query';
const metricKeys = {
  impressions: 'impl_count',
  views: 'view_count',
  coverClickRate: 'cover_click_rate',
  averageViewTime: 'view_time_avg',
  completionRate: 'full_view_rate',
  interactionRate: 'interaction_rate',
  likes: 'like_count',
  comments: 'comment_count',
  collects: 'collect_count',
  shares: 'share_count',
  followersGained: 'rise_fans_count',
} as const;

export interface NoteStats {
  readonly noteId: string;
  readonly title?: string;
  readonly updatedAt?: number;
  readonly metrics: Partial<Record<keyof typeof metricKeys, number>>;
}

export class NoteStatsService extends BaseService {
  async getNoteStats(noteId: string): Promise<NoteStats> {
    const id = typeof noteId === 'string' ? noteId.trim() : '';
    if (!id) throw new XHSError('A note ID is required', 'InvalidNoteId');

    const manager = this.getBrowserManager();
    const page = await manager.createPage(true);
    const detail = new URL('/statistics/note-detail', creatorOrigin);
    detail.searchParams.set('noteId', id);

    try {
      const response = page.waitForResponse(
        async (candidate) => {
          const url = new URL(candidate.url());
          if (url.origin !== creatorOrigin) return false;
          if (url.pathname === basePath) return true;
          if (url.pathname !== permissionPath) return false;

          const payload = await candidate.json().catch(() => null);
          const permission = payload?.data?.status;
          if (typeof permission === 'number' && permission !== 2) {
            throw new XHSError(
              permission === 1
                ? 'Access to Creator Center data is pending'
                : 'This account cannot access Creator Center data',
              'NoteStatsPermissionError'
            );
          }
          return false;
        },
        { timeout: this.config.browser.defaultTimeout }
      );

      const navigation = manager.navigateWithRetry(page, detail.href, 'domcontentloaded');
      const denied = page
        .waitForFunction(
          () => {
            if (/^\/(?:login|website-login)(?:\/|$)/.test(location.pathname)) return 'login';
            if (document.body?.innerText.includes('暂无访问权限')) return 'permission';
            return false;
          },
          { timeout: this.config.browser.defaultTimeout }
        )
        .then(async (handle) => {
          const reason = await handle.jsonValue();
          await handle.dispose();
          if (reason === 'login') {
            throw new NotLoggedInError('Log in before reading Creator Center data');
          }
          throw new XHSError(
            'This account cannot access Creator Center data',
            'NoteStatsPermissionError'
          );
        });

      const [result] = await Promise.all([Promise.race([response, denied]), navigation]);
      if (result.status() === 401 || result.status() === 403) {
        throw new XHSError(
          'This account cannot access Creator Center data',
          'NoteStatsPermissionError'
        );
      }
      const payload = result.ok() ? await result.json().catch(() => null) : null;
      const data = payload?.data;
      if (payload?.success !== true || data?.note_info?.id !== id) {
        throw new XHSError(
          'The stats response did not confirm the requested note',
          'NoteStatsResponseError',
          { noteId: id }
        );
      }

      const metrics: NoteStats['metrics'] = {};
      for (const key of Object.keys(metricKeys) as (keyof typeof metricKeys)[]) {
        const value = data[metricKeys[key]];
        if (typeof value === 'number' && Number.isFinite(value)) metrics[key] = value;
      }
      return {
        noteId: id,
        title: typeof data.note_info.desc === 'string' ? data.note_info.desc : undefined,
        updatedAt:
          typeof data.data_last_update_time === 'number' ? data.data_last_update_time : undefined,
        metrics,
      };
    } catch (error) {
      if (error instanceof XHSError) throw error;
      throw new XHSError(
        'Could not read Creator Center note data',
        'NoteStatsReadError',
        { noteId: id },
        error instanceof Error ? error : undefined
      );
    } finally {
      await page.close();
    }
  }
}
