/**
 * Tool schemas for XHS MCP Server
 */

import { MAX_COMMENT_LIMIT } from '../../core/feeds/feed-comments';
import { SEARCH_FILTER_GROUPS } from '../../core/feeds/search-filters';
import { PUBLISH_VISIBILITY_LABELS } from '../../core/publishing/publish.types';

export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
    anyOf?: Array<{ required: string[] }>;
  };
}

const discoveryBrowserPath = { type: 'string', description: 'Optional custom browser binary path' };
const discoveryLimit = { type: 'integer', minimum: 1, maximum: 50, default: 20 };
const internalUserId = {
  type: 'string',
  pattern: '^[a-fA-F0-9]{24}$',
  description: 'Internal XiaoHongShu user ID, not the displayed account number',
};

export const XHS_TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: 'xhs_auth_login',
    description: 'Start XiaoHongShu login process.',
    inputSchema: {
      type: 'object',
      properties: {
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
    },
  },
  {
    name: 'xhs_auth_qrcode',
    description:
      'Display a login QR code in the MCP client and report its expiration. Check completion with xhs_auth_status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'xhs_auth_logout',
    description: 'Logout from XiaoHongShu (clears saved cookies).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'xhs_auth_status',
    description: 'Check XiaoHongShu login status (fast check with browser).',
    inputSchema: {
      type: 'object',
      properties: {
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
    },
  },
  {
    name: 'xhs_discover_feeds',
    description: 'Get home page feed list.',
    inputSchema: {
      type: 'object',
      properties: {
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
    },
  },
  {
    name: 'xhs_search_note',
    description: 'Search for notes by keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: {
          type: 'string',
          description: 'Search keyword (required)',
        },
        filters: {
          type: 'object',
          additionalProperties: false,
          properties: Object.fromEntries(
            Object.entries(SEARCH_FILTER_GROUPS).map(([field, group]) => [
              field,
              { type: 'string', enum: group.values, description: group.label },
            ])
          ),
          description: 'Optional sorting, note type, and publication time filters',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
      required: ['keyword'],
    },
  },
  {
    name: 'xhs_get_note_detail',
    description: 'Get detailed information about a specific note.',
    inputSchema: {
      type: 'object',
      properties: {
        feed_id: {
          type: 'string',
          description: 'Feed ID from search or feeds',
        },
        note_url: { type: 'string', description: 'Full XiaoHongShu note URL' },
        xsec_token: {
          type: 'string',
          description: 'Optional if available from the note URL or current session',
        },
        comment_limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_COMMENT_LIMIT,
          description: 'Optionally load up to this many top-level comments, with no nested replies',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
      anyOf: [{ required: ['feed_id'] }, { required: ['note_url'] }],
    },
  },
  {
    name: 'xhs_comment_on_note',
    description: 'Comment on a note.',
    inputSchema: {
      type: 'object',
      properties: {
        feed_id: {
          type: 'string',
          description: 'Feed ID from search or feeds',
        },
        note_url: { type: 'string', description: 'Full XiaoHongShu note URL' },
        xsec_token: {
          type: 'string',
          description: 'Optional if available from the note URL or current session',
        },
        note: {
          type: 'string',
          description: 'Comment note (required)',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
      required: ['note'],
      anyOf: [{ required: ['feed_id'] }, { required: ['note_url'] }],
    },
  },
  {
    name: 'xhs_publish_content',
    description: 'Publish content to XiaoHongShu (supports both images and videos).',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['image', 'video'],
          description: 'Content type: "image" for images, "video" for videos (required)',
        },
        title: {
          type: 'string',
          description: 'Content title (required, max 20 characters)',
          maxLength: 20,
        },
        content: {
          type: 'string',
          description: 'Content description (required, max 1000 characters)',
          maxLength: 1000,
        },
        media_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'List of media file paths (required, non-empty). For images: 1-18 image files. For videos: exactly 1 video file.',
          maxItems: 18,
        },
        tags: {
          type: 'string',
          description: 'Comma-separated tags (optional)',
        },
        visibility: {
          type: 'string',
          enum: Object.keys(PUBLISH_VISIBILITY_LABELS),
          description:
            'Optional audience: public, private (only yourself), or friends (mutual follows)',
        },
        is_original: {
          type: 'boolean',
          description: 'Set true to declare the note as original',
        },
        is_ai_generated: {
          type: 'boolean',
          description: 'Set true to declare that the note contains AI-generated content',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
      required: ['type', 'title', 'content', 'media_paths'],
    },
  },
  {
    name: 'xhs_get_self_profile',
    description: 'Read the profile of the current signed-in account.',
    inputSchema: { type: 'object', properties: { browser_path: discoveryBrowserPath } },
  },
  {
    name: 'xhs_get_public_profile',
    description: 'Read a public author profile by internal user ID.',
    inputSchema: {
      type: 'object',
      properties: { user_id: internalUserId, browser_path: discoveryBrowserPath },
      required: ['user_id'],
    },
  },
  {
    name: 'xhs_get_author_notes',
    description:
      'Read up to the requested number of notes from the first page of a public author profile.',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: internalUserId,
        limit: discoveryLimit,
        browser_path: discoveryBrowserPath,
      },
      required: ['user_id'],
    },
  },
  {
    name: 'xhs_list_favorites',
    description:
      'Read collected notes for the current signed-in account. stopReason distinguishes the limit, end and stalled loading.',
    inputSchema: {
      type: 'object',
      properties: { limit: discoveryLimit, browser_path: discoveryBrowserPath },
    },
  },
  {
    name: 'xhs_search_topics',
    description: 'Search for verified topic candidates by keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string' },
        limit: discoveryLimit,
        browser_path: discoveryBrowserPath,
      },
      required: ['keyword'],
    },
  },
  {
    name: 'xhs_get_user_notes',
    description: 'Get current user notes list.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Number of notes to fetch (default: 20)',
        },
        cursor: {
          type: 'string',
          description: 'Pagination cursor for next page',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
    },
  },
  {
    name: 'xhs_get_note_stats',
    description:
      'Read Creator Center metrics for one of your notes. Use a note ID from xhs_get_user_notes.',
    inputSchema: {
      type: 'object',
      properties: {
        note_id: { type: 'string', description: 'ID of a note in your Creator Center' },
      },
      required: ['note_id'],
    },
  },
  {
    name: 'xhs_delete_note',
    description: 'Delete a user note by ID or delete the last published note.',
    inputSchema: {
      type: 'object',
      properties: {
        note_id: {
          type: 'string',
          description: 'Specific note ID to delete (optional if last_published is true)',
        },
        last_published: {
          type: 'boolean',
          description: 'Deprecated shortcut. Prefer note_id to identify the target.',
        },
        browser_path: {
          type: 'string',
          description: 'Optional custom browser binary path',
        },
      },
    },
  },
];

export const XHS_RESOURCE_SCHEMAS = [
  {
    uri: 'xhs://cookies',
    name: 'XHS Authentication Cookies',
    description: 'Current XiaoHongShu authentication cookies and info',
    mimeType: 'application/json',
  },
  {
    uri: 'xhs://config',
    name: 'XHS Server Configuration',
    description: 'XHS MCP server configuration',
    mimeType: 'application/json',
  },
  {
    uri: 'xhs://status',
    name: 'XHS Server Status',
    description:
      'Current server and saved session status. Use xhs_auth_status for online verification.',
    mimeType: 'application/json',
  },
];
