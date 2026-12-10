/**
 * Tool request handlers for XHS MCP Server
 */

import { AuthService } from '../../core/auth/auth.service';
import { FeedService } from '../../core/feeds/feed.service';
import type { SearchFilters } from '../../core/feeds/search-filters';
import type { PublishDeclarations, PublishVisibility } from '../../core/publishing/publish.types';
import { PublishService } from '../../core/publishing/publish.service';
import { NoteStatsService } from '../../core/notes/note-stats.service';
import { ProfileService } from '../../core/profiles/profile.service';
import { NoteService } from '../../core/notes/note.service';
import { BrowserManager } from '../../core/browser/browser.manager';
import { getConfig } from '../../shared/config';
import { XHSError } from '../../shared/errors';
import {
  validateRequiredParams,
  safeErrorHandler,
  createMcpToolResponse,
  createMcpErrorResponse,
} from '../../shared/utils';
import { logger } from '../../shared/logger';
import { assertTitleWidthValid } from '../../shared/title-validator';

/**
 * Tool request arguments interface
 */
export interface ToolRequestArgs {
  browser_path?: string;
  keyword?: string;
  filters?: SearchFilters;
  feed_id?: string;
  note_url?: string;
  xsec_token?: string;
  comment_limit?: number;
  note?: string;
  type?: string;
  title?: string;
  content?: string;
  media_paths?: string[];
  tags?: string;
  visibility?: PublishVisibility;
  is_original?: boolean;
  is_ai_generated?: boolean;
  limit?: number;
  cursor?: string;
  note_id?: string;
  user_id?: string;
  last_published?: boolean;
}

type TextToolResponse = ReturnType<typeof createMcpToolResponse>;
type ToolResponse = Omit<TextToolResponse, 'content'> & {
  content: Array<
    TextToolResponse['content'][number] | { type: 'image'; data: string; mimeType: string }
  >;
};

export class ToolHandlers {
  private authService: AuthService;
  private feedService: FeedService;
  private publishService: PublishService;
  private noteService: NoteService;
  private noteStatsService: NoteStatsService;
  private profileService: ProfileService;

  constructor() {
    const config = getConfig();
    const browserManager = new BrowserManager(config);
    this.authService = new AuthService(config, browserManager);
    this.feedService = new FeedService(config, browserManager);
    this.publishService = new PublishService(config, browserManager);
    this.noteService = new NoteService(config, browserManager);
    this.noteStatsService = new NoteStatsService(config, browserManager);
    this.profileService = new ProfileService(config, browserManager);
  }

  async handleAuthLogin(browserPath?: string): Promise<TextToolResponse> {
    // Start login process in background and return immediately
    // This follows the "instant response" pattern described in README
    this.authService.login(browserPath).catch((error) => {
      safeErrorHandler(error, 'Background login error', logger);
    });

    return createMcpToolResponse({
      success: true,
      message: 'Login process started. A browser window will open for you to complete the login.',
      status: 'login_started',
      action: 'browser_opened',
      instructions: [
        '1. Complete the login process in the opened browser window',
        '2. Scan QR code or enter your credentials',
        '3. Login will be automatically verified and cookies saved',
        '4. Use xhs_auth_status to check if login completed',
      ],
      note: 'The login process runs in the background. You can continue using other tools while login completes.',
    });
  }

  private async handleAuthQrcode(): Promise<ToolResponse> {
    const result = await this.authService.getLoginQrcode();
    if (result.status === 'logged_in') return createMcpToolResponse(result);

    const { png, ...metadata } = result;
    const response = createMcpToolResponse(metadata);
    return {
      ...response,
      content: [...response.content, { type: 'image', data: png, mimeType: 'image/png' }],
    };
  }

  async handleAuthLogout(): Promise<TextToolResponse> {
    const result = await this.authService.logout();
    return createMcpToolResponse(result);
  }

  async handleAuthStatus(browserPath?: string): Promise<TextToolResponse> {
    const result = await this.authService.checkStatus(browserPath);
    return createMcpToolResponse(result);
  }

  async handleDiscoverFeeds(browserPath?: string): Promise<TextToolResponse> {
    const result = await this.feedService.getFeedList(browserPath);
    return createMcpToolResponse(result);
  }

  async handleSearchNote(
    keyword?: string,
    browserPath?: string,
    filters?: SearchFilters
  ): Promise<TextToolResponse> {
    validateRequiredParams({ keyword }, ['keyword']);
    const result = await this.feedService.searchFeeds(keyword!, browserPath, filters);
    return createMcpToolResponse(result);
  }

  async handleGetNoteDetail(
    feedId?: string,
    xsecToken?: string,
    browserPath?: string,
    commentLimit?: number,
    noteUrl?: string
  ): Promise<TextToolResponse> {
    const result = await this.feedService.readNote(
      { feedId, noteUrl, xsecToken },
      browserPath,
      commentLimit
    );
    return createMcpToolResponse(result);
  }

  async handleCommentOnNote(
    feedId?: string,
    xsecToken?: string,
    note?: string,
    browserPath?: string,
    noteUrl?: string
  ): Promise<TextToolResponse> {
    validateRequiredParams({ note }, ['note']);
    const result = await this.feedService.commentOnNoteReference(
      { feedId, noteUrl, xsecToken },
      note!,
      browserPath
    );
    return createMcpToolResponse(result);
  }

  async handlePublishContent(
    type?: string,
    title?: string,
    content?: string,
    mediaPaths?: string[],
    tags?: string,
    browserPath?: string,
    visibility?: PublishVisibility,
    declarations?: PublishDeclarations
  ): Promise<TextToolResponse> {
    validateRequiredParams({ type, title, content, mediaPaths }, [
      'type',
      'title',
      'content',
      'mediaPaths',
    ]);

    // Validate content type
    if (type !== 'image' && type !== 'video') {
      throw new Error('Content type must be "image" or "video"');
    }

    // Validate parameter constraints using width-aware title validation
    assertTitleWidthValid(title!);
    if (content!.length > 1000) {
      throw new Error('Content must be 1000 characters or less');
    }

    // Execute unified publishing process
    const result = await this.publishService.publishContent(
      type,
      title!,
      content!,
      mediaPaths!,
      tags,
      browserPath,
      visibility,
      declarations
    );
    return createMcpToolResponse(result);
  }

  async handleGetUserNotes(
    limit?: number,
    cursor?: string,
    browserPath?: string
  ): Promise<TextToolResponse> {
    const result = await this.noteService.getUserNotes(limit, cursor, browserPath);
    return createMcpToolResponse(result);
  }

  private async handleGetNoteStats(noteId?: string): Promise<TextToolResponse> {
    const data = await this.noteStatsService.getNoteStats(noteId!);
    return createMcpToolResponse({ success: true, data });
  }

  async handleDeleteNote(
    noteId?: string,
    lastPublished?: boolean,
    browserPath?: string
  ): Promise<TextToolResponse> {
    if (Boolean(noteId) === Boolean(lastPublished)) {
      throw new XHSError('Specify exactly one of note_id or last_published', 'InvalidDeleteTarget');
    }
    if (lastPublished) {
      const result = await this.noteService.deleteLastPublishedNote(browserPath);
      return createMcpToolResponse(result);
    }
    const result = await this.noteService.deleteNote(noteId!, browserPath);
    return createMcpToolResponse(result);
  }

  async handleToolRequest(name: string, args: ToolRequestArgs = {}): Promise<ToolResponse> {
    try {
      switch (name) {
        case 'xhs_auth_login':
          return await this.handleAuthLogin(args?.browser_path);

        case 'xhs_auth_qrcode':
          return await this.handleAuthQrcode();

        case 'xhs_auth_logout':
          return await this.handleAuthLogout();

        case 'xhs_auth_status':
          return await this.handleAuthStatus(args?.browser_path);

        case 'xhs_discover_feeds':
          return await this.handleDiscoverFeeds(args?.browser_path);

        case 'xhs_search_note':
          return await this.handleSearchNote(args?.keyword, args?.browser_path, args?.filters);

        case 'xhs_get_note_detail':
          return await this.handleGetNoteDetail(
            args?.feed_id,
            args?.xsec_token,
            args?.browser_path,
            args?.comment_limit,
            args?.note_url
          );

        case 'xhs_comment_on_note':
          return await this.handleCommentOnNote(
            args?.feed_id,
            args?.xsec_token,
            args?.note,
            args?.browser_path,
            args?.note_url
          );

        case 'xhs_publish_content':
          return await this.handlePublishContent(
            args?.type,
            args?.title,
            args?.content,
            args?.media_paths,
            args?.tags,
            args?.browser_path,
            args?.visibility,
            { original: args?.is_original, aiGenerated: args?.is_ai_generated }
          );

        case 'xhs_get_self_profile':
          return createMcpToolResponse({
            success: true,
            data: await this.profileService.getSelfProfile(args.browser_path),
          });

        case 'xhs_get_public_profile':
          return createMcpToolResponse({
            success: true,
            data: await this.profileService.getProfile(args.user_id!, args.browser_path),
          });

        case 'xhs_get_author_notes':
          return createMcpToolResponse({
            success: true,
            ...(await this.profileService.getAuthorNotes(
              args.user_id!,
              args.limit,
              args.browser_path
            )),
          });

        case 'xhs_list_favorites':
          return createMcpToolResponse({
            success: true,
            ...(await this.profileService.listFavorites(args.limit, args.browser_path)),
          });

        case 'xhs_search_topics':
          return createMcpToolResponse({
            success: true,
            ...(await this.feedService.searchTopics(args.keyword!, args.limit, args.browser_path)),
          });

        case 'xhs_get_user_notes':
          return await this.handleGetUserNotes(args?.limit, args?.cursor, args?.browser_path);

        case 'xhs_get_note_stats':
          return await this.handleGetNoteStats(args.note_id);

        case 'xhs_delete_note':
          return await this.handleDeleteNote(
            args?.note_id,
            args?.last_published,
            args?.browser_path
          );

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } catch (error) {
      if (error instanceof XHSError) {
        return createMcpToolResponse(error.toJSON());
      }
      return createMcpErrorResponse(error);
    }
  }
}
