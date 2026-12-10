#!/usr/bin/env node

/**
 * Unified CLI for XiaoHongShu operations
 */

import { Command, Option } from 'commander';
import { XHSError } from '../shared/errors';
import { getConfig } from '../shared/config';
import { AuthService } from '../core/auth/auth.service';
import puppeteer from 'puppeteer';
import { spawnSync } from 'node:child_process';
import { XHSMCPServer, XHSHTTPMCPServer } from '../server/index';
import { XHS_TOOL_SCHEMAS } from '../server/schemas/tool.schemas';
import { FeedService } from '../core/feeds/feed.service';
import { SEARCH_FILTER_GROUPS, type SearchFilters } from '../core/feeds/search-filters';
import type { PublishVisibility } from '../core/publishing/publish.types';
import { PublishService } from '../core/publishing/publish.service';
import { ProfileService } from '../core/profiles/profile.service';
import { NoteService } from '../core/notes/note.service';

/**
 * CLI utility functions
 */
class CLIUtils {
  constructor(private program: Command) {}

  formatErrorMessage(error: unknown): string {
    const raw = error instanceof Error ? (error.stack ?? error.message) : String(error);

    // Handle specific error patterns
    if (/Executable doesn't exist|puppeteer browsers install/i.test(raw)) {
      return 'Chromium is not installed. Run: npx puppeteer browsers install chrome or xhs-mcp browser';
    }

    // For user-facing errors, just return the message without stack trace
    if (error instanceof Error) {
      // Check if it's a known error type that should show just the message
      if (
        error.message.includes('Either --note-id or --last-published must be specified') ||
        error.message.includes('Please specify either') ||
        error.message.includes('User not logged in') ||
        error.message.includes('Note not found') ||
        error.message.includes('Delete button not found')
      ) {
        return error.message;
      }

      // For other errors, show a cleaner version
      const condensed = raw
        .replace(
          /[\s\S]*?Looks like Puppeteer[\s\S]*?Please run the following command to download new browsers:[\s\S]*?npx puppeteer browsers install[\s\S]*?(Puppeteer Team[\s\S]*?)*?/m,
          ''
        )
        .replace(/[\u2500-\u257F]+/g, '') // box-drawing characters
        .replace(/\s+at\s+.*$/gm, '') // Remove stack trace lines
        .trim();

      return condensed || error.message;
    }

    return String(error);
  }

  writeJson(output: unknown, exitCode = 0): void {
    const compact = this.program.getOptionValue?.('compact') === true;
    const json = compact ? JSON.stringify(output) : JSON.stringify(output, null, 2);
    process.stdout.write(`${json}\n`);
    // Flush stdout before exiting to ensure output is visible
    if (process.stdout.writable) {
      process.stdout.end();
    }
    process.exit(exitCode);
  }

  printSuccess(result: unknown, message?: string): void {
    // If result already has success field, print it directly
    if (result && typeof result === 'object' && 'success' in result) {
      this.writeJson(result, 0);
    } else {
      // Otherwise, wrap it
      const payload = {
        success: true,
        message: message ?? (result as { message?: string })?.message ?? undefined,
        data: result,
      };
      this.writeJson(payload, 0);
    }
  }

  printError(error: unknown, code?: string): void {
    const message = this.formatErrorMessage(error);
    const payload = {
      success: false,
      message,
      code: code ?? (error instanceof XHSError ? error.errorCode : undefined),
      status: 'error',
    } as const;
    this.writeJson(payload, 1);
  }

  printUsageError(command: string, message: string): void {
    const payload = {
      success: false,
      message,
      status: 'error',
      usage: `Use 'xhs-mcp ${command} --help' for more information`,
    } as const;
    this.writeJson(payload, 1);
  }
}

async function main(): Promise<void> {
  const config = getConfig();
  const program = new Command();
  const utils = new CLIUtils(program);

  program
    .name('xhs-mcp')
    .description('XiaoHongShu CLI with subcommands')
    .option('--compact', 'Output compact one-line JSON (no pretty print)')
    .showHelpAfterError();

  program
    .command('login')
    .description('Start XiaoHongShu login flow (opens browser, saves cookies)')
    .option('-t, --timeout <seconds>', 'Login timeout in seconds', `${config.browser.loginTimeout}`)
    .action(async (opts: { timeout?: string }) => {
      const browserPath = undefined;
      const timeoutSec = opts.timeout ? parseInt(opts.timeout, 10) : config.browser.loginTimeout;
      const authService = new AuthService(config);
      try {
        const result = await authService.login(browserPath, timeoutSec);
        utils.printSuccess(result);
      } catch (error) {
        utils.printError(error);
      }
    });

  program
    .command('logout')
    .description('Logout from XiaoHongShu and clear saved cookies')
    .action(async () => {
      const authService = new AuthService(config);
      try {
        const result = await authService.logout();
        utils.printSuccess(result);
      } catch (error) {
        utils.printError(error);
      }
    });

  program
    .command('status')
    .description('Check current XiaoHongShu login status')
    .option('--local', 'Inspect the saved session without starting Chromium')
    .action(async (opts: { local?: boolean }) => {
      const browserPath = undefined;
      const authService = new AuthService(config);
      try {
        if (opts.local) {
          const result = authService.checkLocalStatus();
          utils.writeJson(result, result.success ? 0 : 1);
          return;
        }
        const result = await authService.checkStatus(browserPath);
        utils.printSuccess(result);
      } catch (error) {
        utils.printError(error);
      }
    });

  program
    .command('browser')
    .description('Ensure Puppeteer Chromium is installed and launchable; installs if missing')
    .option('--with-deps', 'Install OS-level dependencies as well (may require sudo)')
    .action(async (opts: { withDeps?: boolean }) => {
      async function canLaunchChromium(): Promise<{ canLaunch: boolean; executablePath?: string }> {
        try {
          // Get the executable path before launching
          const executablePath = puppeteer.executablePath();

          const browser = await puppeteer.launch({ headless: true });
          await browser.close();

          return { canLaunch: true, executablePath };
        } catch {
          return { canLaunch: false };
        }
      }

      const browserInfo = await canLaunchChromium();
      if (browserInfo.canLaunch) {
        utils.printSuccess(
          {
            installed: true,
            executablePath: browserInfo.executablePath,
          },
          'Chromium is ready'
        );
        return;
      }

      const args = ['puppeteer', 'browsers', 'install', 'chrome'];
      if (opts.withDeps) args.push('--with-deps');
      const result = spawnSync('npx', args, { stdio: 'inherit', env: process.env });

      const afterInstallInfo = await canLaunchChromium();
      if (afterInstallInfo.canLaunch) {
        utils.printSuccess(
          {
            installed: true,
            executablePath: afterInstallInfo.executablePath,
            exitCode: result.status ?? null,
          },
          'Chromium installed and ready'
        );
      } else {
        utils.printError(new Error('Failed to install or launch Chromium'));
      }
    });

  // Feeds: discover
  program
    .command('feeds')
    .description('Discover home page feeds')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(async (opts: { browserPath?: string }) => {
      const feedService = new FeedService(config);
      try {
        const result = await feedService.getFeedList(opts.browserPath);
        utils.printSuccess(result);
      } catch (error) {
        utils.printError(error);
      }
    });

  // Feeds: search note
  program
    .command('search')
    .description('Search notes by keyword')
    .requiredOption('-k, --keyword <keyword>', 'Search keyword')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .option('--sort-by <value>', `Sort results (${SEARCH_FILTER_GROUPS.sort_by.values.join('|')})`)
    .option(
      '--note-type <value>',
      `Filter note type (${SEARCH_FILTER_GROUPS.note_type.values.join('|')})`
    )
    .option(
      '--publish-time <value>',
      `Filter publication time (${SEARCH_FILTER_GROUPS.publish_time.values.join('|')})`
    )
    .action(
      async (opts: {
        keyword: string;
        browserPath?: string;
        sortBy?: SearchFilters['sort_by'];
        noteType?: SearchFilters['note_type'];
        publishTime?: SearchFilters['publish_time'];
      }) => {
        const feedService = new FeedService(config);
        try {
          const result = await feedService.searchFeeds(opts.keyword, opts.browserPath, {
            sort_by: opts.sortBy,
            note_type: opts.noteType,
            publish_time: opts.publishTime,
          });
          utils.printSuccess(result);
        } catch (error) {
          utils.printError(error);
        }
      }
    );

  program
    .command('read')
    .description('Read a note by ID or full XiaoHongShu URL')
    .argument('<note>', 'Note ID or URL')
    .option('--xsec-token <token>', 'Explicit token for the note')
    .option('--comment-limit <count>', 'Load up to this many top-level comments')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(
      async (
        note: string,
        opts: { xsecToken?: string; commentLimit?: string; browserPath?: string }
      ) => {
        const input = note.includes('://') ? { noteUrl: note } : { feedId: note };
        try {
          utils.printSuccess(
            await new FeedService(config).readNote(
              { ...input, xsecToken: opts.xsecToken },
              opts.browserPath,
              opts.commentLimit === undefined ? undefined : Number(opts.commentLimit)
            )
          );
        } catch (error) {
          utils.printError(error);
        }
      }
    );

  const profiles = new ProfileService(config);
  type ListOptions = { limit: string; browserPath?: string };
  const showReadResult = async (read: () => Promise<unknown>): Promise<void> => {
    try {
      utils.printSuccess(await read());
    } catch (error) {
      utils.printError(error);
    }
  };

  program
    .command('whoami')
    .description('Read the profile of the current signed-in account')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action((opts: { browserPath?: string }) =>
      showReadResult(() => profiles.getSelfProfile(opts.browserPath))
    );

  program
    .command('user')
    .description('Read a public author profile')
    .argument('<user-id>', 'Internal XiaoHongShu user ID')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action((userId: string, opts: { browserPath?: string }) =>
      showReadResult(() => profiles.getProfile(userId, opts.browserPath))
    );

  program
    .command('user-posts')
    .description('Read the first page of a public author’s notes')
    .argument('<user-id>', 'Internal XiaoHongShu user ID')
    .option('-l, --limit <count>', 'Maximum number of notes (1–50)', '20')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action((userId: string, opts: ListOptions) =>
      showReadResult(() => profiles.getAuthorNotes(userId, Number(opts.limit), opts.browserPath))
    );

  program
    .command('favorites')
    .description('Read collected notes for the current account')
    .option('-l, --limit <count>', 'Maximum number of notes (1–50)', '20')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action((opts: ListOptions) =>
      showReadResult(() => profiles.listFavorites(Number(opts.limit), opts.browserPath))
    );

  program
    .command('topics')
    .description('Search for topic candidates')
    .argument('<keyword>', 'Topic search keyword')
    .option('-l, --limit <count>', 'Maximum number of topics (1–50)', '20')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action((keyword: string, opts: ListOptions) =>
      showReadResult(() =>
        new FeedService(config).searchTopics(keyword, Number(opts.limit), opts.browserPath)
      )
    );

  // User Notes: unified command with subcommands
  const userNoteCommand = program
    .command('usernote')
    .description("Current user's note management operations");

  // User Note list subcommand
  userNoteCommand
    .command('list')
    .description("List current user's published notes")
    .option('-l, --limit <number>', 'Maximum number of notes to retrieve', '20')
    .option('-c, --cursor <cursor>', 'Pagination cursor for next page')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(async (opts: { limit: string; cursor?: string; browserPath?: string }) => {
      const noteService = new NoteService(config);
      try {
        const limit = parseInt(opts.limit) || 20;
        const result = await noteService.getUserNotes(limit, opts.cursor, opts.browserPath);
        utils.printSuccess(result);
      } catch (error) {
        utils.printError(error);
      }
    });

  // User Note delete subcommand
  userNoteCommand
    .command('delete')
    .description('Delete user notes')
    .option('--note-id <id>', 'Specific note ID to delete')
    .option('--last-published', 'Deprecated shortcut. Prefer --note-id to identify the target')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(async (opts: { noteId?: string; lastPublished?: boolean; browserPath?: string }) => {
      const noteService = new NoteService(config);
      try {
        if (opts.lastPublished && opts.noteId) {
          throw new XHSError(
            'Specify exactly one of --note-id or --last-published',
            'InvalidDeleteTarget'
          );
        }
        if (opts.lastPublished) {
          const result = await noteService.deleteLastPublishedNote(opts.browserPath);
          utils.writeJson(result, result.success ? 0 : 1);
        } else if (opts.noteId) {
          const result = await noteService.deleteNote(opts.noteId, opts.browserPath);
          utils.writeJson(result, result.success ? 0 : 1);
        } else {
          userNoteCommand.commands.find((command) => command.name() === 'delete')?.outputHelp();
        }
      } catch (error) {
        utils.printError(error);
      }
    });

  // Feeds: comment on note
  program
    .command('comment')
    .description('Comment on a note')
    .option('--feed-id <id>', 'Feed ID from search or feeds')
    .option('--note-url <url>', 'Full XiaoHongShu note URL')
    .option('--xsec-token <token>', 'Explicit token for the note')
    .requiredOption('-n, --note <text>', 'Comment content')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(
      async (opts: {
        feedId?: string;
        noteUrl?: string;
        xsecToken?: string;
        note: string;
        browserPath?: string;
      }) => {
        const feedService = new FeedService(config);
        try {
          const result = await feedService.commentOnNoteReference(
            { feedId: opts.feedId, noteUrl: opts.noteUrl, xsecToken: opts.xsecToken },
            opts.note,
            opts.browserPath
          );
          utils.printSuccess(result);
        } catch (error) {
          utils.printError(error);
        }
      }
    );

  // Publishing: unified publish command
  program
    .command('publish')
    .description('Publish content to XiaoHongShu (supports both images and videos)')
    .requiredOption('-t, --type <type>', 'Content type: "image" for images, "video" for videos')
    .requiredOption('--title <title>', 'Content title (<= 20 chars)')
    .requiredOption('--content <content>', 'Content description (<= 1000 chars)')
    .requiredOption(
      '-m, --media <paths>',
      'Comma-separated media file paths (1-18 images for image posts, exactly 1 video for videos)'
    )
    .option('--tags <tags>', 'Comma-separated tags')
    .option('--visibility <value>', 'Publish audience (public|private|friends)')
    .option('--original', 'Declare the note as original')
    .option('--ai-generated', 'Declare that the note contains AI-generated content')
    .option('-b, --browser-path <path>', 'Custom browser binary path')
    .action(
      async (opts: {
        type: string;
        title: string;
        content: string;
        media: string;
        tags?: string;
        visibility?: PublishVisibility;
        original?: boolean;
        aiGenerated?: boolean;
        browserPath?: string;
      }) => {
        const publishService = new PublishService(config);
        try {
          if (opts.type !== 'image' && opts.type !== 'video') {
            utils.printError(new Error('Type must be "image" or "video"'));
            return;
          }

          const mediaPaths = opts.media
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const result = await publishService.publishContent(
            opts.type,
            opts.title,
            opts.content,
            mediaPaths,
            opts.tags,
            opts.browserPath,
            opts.visibility,
            { original: opts.original, aiGenerated: opts.aiGenerated }
          );
          utils.printSuccess(result);
        } catch (error) {
          utils.printError(error);
        }
      }
    );

  program
    .command('mcp')
    .description('Start XHS MCP server (stdio or http mode)')
    .addOption(
      new Option('-m, --mode <mode>', 'Server transport')
        .choices(['stdio', 'http'])
        .default('stdio')
    )
    .option('-p, --port <port>', 'HTTP server port (only for http mode)')
    .option('--host <host>', 'HTTP bind address')
    .action(async (opts: { mode?: string; port?: string; host?: string }) => {
      try {
        if (opts.mode === 'http') {
          const port = opts.port === undefined ? config.server.defaultPort : Number(opts.port);
          if (
            (opts.port !== undefined && !/^\d+$/.test(opts.port)) ||
            !Number.isInteger(port) ||
            port < 0 ||
            port > 65535
          ) {
            throw new Error('HTTP port must be an integer between 0 and 65535');
          }
          const host = opts.host ?? config.server.defaultHost;
          const httpServer = new XHSHTTPMCPServer(port, {
            host,
            authToken: process.env.XHS_MCP_AUTH_TOKEN,
            allowedOrigins: process.env.XHS_MCP_ALLOWED_ORIGINS?.split(',')
              .map((origin) => origin.trim())
              .filter(Boolean),
          });
          await httpServer.start();
          const address = httpServer.address;
          console.log(
            `XHS MCP HTTP Server listening on ${host}:${address && typeof address !== 'string' ? address.port : port}`
          );
          const stop = async (): Promise<void> => {
            try {
              await httpServer.stop();
            } finally {
              process.exit();
            }
          };
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
        } else {
          // In stdio mode, we must not output anything to stdout/stderr except MCP protocol messages
          // This prevents interference with MCP communication
          const server = new XHSMCPServer();
          await server.start();
        }
      } catch (error) {
        // Only log to stderr if logging is explicitly enabled
        if (opts.mode === 'http' || process.env.XHS_ENABLE_LOGGING === 'true') {
          process.stderr.write(`Server failed to start: ${error}\n`);
        }
        process.exit(1);
      }
    });

  // List MCP tools
  program
    .command('tools')
    .description('List available MCP tools')
    .option('-j, --json', 'Output in JSON format')
    .option('-d, --detailed', 'Show detailed tool information')
    .action(async (opts: { json?: boolean; detailed?: boolean }) => {
      try {
        const toolSchemas = XHS_TOOL_SCHEMAS;

        if (opts.json) {
          if (opts.detailed) {
            console.log(JSON.stringify(toolSchemas, null, 2));
          } else {
            const toolNames = toolSchemas.map((tool) => ({
              name: tool.name,
              description: tool.description,
            }));
            console.log(JSON.stringify(toolNames, null, 2));
          }
        } else {
          console.log('\n📋 Available MCP Tools:\n');

          toolSchemas.forEach((tool, index) => {
            console.log(`${index + 1}. ${tool.name}`);
            console.log(`   ${tool.description}`);

            if (opts.detailed) {
              const required = tool.inputSchema.required ?? [];
              const properties = tool.inputSchema.properties ?? {};

              if (Object.keys(properties).length > 0) {
                console.log('   Parameters:');
                Object.entries(properties).forEach(([key, prop]: [string, unknown]) => {
                  const requiredMark = required.includes(key) ? ' (required)' : ' (optional)';
                  const propDesc = (prop as { description?: string }).description;
                  console.log(`     - ${key}: ${propDesc ?? 'No description'}${requiredMark}`);
                });
              }
            }
            console.log('');
          });

          console.log(`Total: ${toolSchemas.length} tools available`);
          console.log('\nUse --detailed for parameter information');
          console.log('Use --json for machine-readable output');
        }
      } catch (error) {
        utils.printError(error);
      }
    });

  program.parseAsync(process.argv);
}

// Handle graceful shutdown for MCP server mode
process.on('SIGINT', () => {
  // Don't log to stderr in stdio mode to avoid interfering with MCP protocol
  process.exit(0);
});

process.on('SIGTERM', () => {
  // Don't log to stderr in stdio mode to avoid interfering with MCP protocol
  process.exit(0);
});

// Start the CLI
main().catch((error) => {
  // Only log to stderr if logging is explicitly enabled
  if (process.env.XHS_ENABLE_LOGGING === 'true') {
    process.stderr.write(`Fatal error: ${error}\n`);
  }
  process.exit(1);
});
