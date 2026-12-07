/**
 * HTTP Server with SSE and Streamable HTTP Transport Support
 */

import express from 'express';
import cors from 'cors';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Server as HTTPServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { getConfig } from '../shared/config';
import { logger } from '../shared/logger';
import { ToolHandlers } from './handlers/tool.handlers';
import { ResourceHandlers } from './handlers/resource.handlers';
import { XHS_TOOL_SCHEMAS, XHS_RESOURCE_SCHEMAS } from './schemas/tool.schemas';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

interface HTTPServerOptions {
  readonly host?: string;
  readonly authToken?: string;
  readonly allowedOrigins?: readonly string[];
}

const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export class XHSHTTPMCPServer {
  private app: express.Application;
  private config: ReturnType<typeof getConfig>;
  private toolHandlers: ToolHandlers;
  private resourceHandlers: ResourceHandlers;
  private transports: Map<string, SSEServerTransport | StreamableHTTPServerTransport> = new Map();
  private httpServer?: HTTPServer;
  private readonly host: string;
  private readonly localOnly: boolean;
  private readonly authDigest?: Buffer;
  private readonly allowedOrigins: Set<string>;

  constructor(
    private readonly port = 3000,
    options: HTTPServerOptions = {}
  ) {
    this.host = options.host ?? '127.0.0.1';
    this.localOnly = loopbackHost.test(this.host) || this.host === '::1';
    this.allowedOrigins = new Set(options.allowedOrigins);
    const token = options.authToken?.trim();
    if (!this.localOnly && !token) {
      throw new Error('Set XHS_MCP_AUTH_TOKEN to enable a non-loopback HTTP listener.');
    }
    this.authDigest = token ? tokenDigest(token) : undefined;
    this.config = getConfig();
    this.toolHandlers = new ToolHandlers();
    this.resourceHandlers = new ResourceHandlers();
    this.app = express();

    this.setupMiddleware();
    this.setupRoutes();
  }

  private setupMiddleware(): void {
    const protectedRoutes = ['/mcp', '/sse', '/messages'];
    this.app.use(protectedRoutes, (req, res, next) => {
      const host = req.get('host') ?? '';
      const origin = req.get('origin');

      if (this.localOnly && !loopbackHost.test(host)) {
        res.status(403).json({ error: 'Host is not allowed' });
        return;
      }

      const sameLocalOrigin = this.localOnly && origin === `http://${host}`;
      if (origin && !sameLocalOrigin && !this.allowedOrigins.has(origin)) {
        res.status(403).json({ error: 'Origin is not allowed' });
        return;
      }

      next();
    });

    this.app.use(
      protectedRoutes,
      cors({
        origin: true,
        exposedHeaders: ['Mcp-Session-Id'],
      })
    );

    this.app.use(protectedRoutes, (req, res, next) => {
      if (this.authDigest) {
        const token = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
        if (!token || !timingSafeEqual(tokenDigest(token), this.authDigest)) {
          res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'Unauthorized' });
          return;
        }
      }
      next();
    });
    this.app.use(express.json());
  }

  private setupRoutes(): void {
    // Streamable HTTP Transport (Protocol version 2025-03-26)
    this.app.all('/mcp', this.handleStreamableHTTP.bind(this));

    // Deprecated HTTP+SSE Transport (Protocol version 2024-11-05)
    this.app.get('/sse', this.handleSSEConnection.bind(this));
    this.app.post('/messages', this.handleSSEMessage.bind(this));

    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'healthy',
        server: this.config.server.name,
        version: this.config.server.version,
        transports: ['streamable-http', 'sse'],
      });
    });
  }

  private async handleStreamableHTTP(req: express.Request, res: express.Response): Promise<void> {
    logger.info(`Received ${req.method} request to /mcp`);

    try {
      // Check for existing session ID
      const sessionId = req.headers['mcp-session-id'] as string;
      let transport: StreamableHTTPServerTransport | undefined;

      if (sessionId && this.transports.has(sessionId)) {
        const existingTransport = this.transports.get(sessionId);
        if (existingTransport instanceof StreamableHTTPServerTransport) {
          transport = existingTransport;
        } else {
          res.status(400).json({
            jsonrpc: '2.0',
            error: {
              code: -32000,
              message: 'Bad Request: Session exists but uses a different transport protocol',
            },
            id: null,
          });
          return;
        }
      } else if (!sessionId && req.method === 'POST' && isInitializeRequest(req.body)) {
        // Create new Streamable HTTP transport
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: (): string => randomUUID(),
          onsessioninitialized: (sessionId: string): void => {
            logger.info(`StreamableHTTP session initialized with ID: ${sessionId}`);
            this.transports.set(sessionId, transport!);
          },
          onsessionclosed: (sessionId: string): void => {
            logger.info(`StreamableHTTP session closed: ${sessionId}`);
            this.transports.delete(sessionId);
          },
        });

        // Set up onclose handler to clean up transport when closed
        transport.onclose = (): void => {
          const sid = transport!.sessionId;
          if (sid && this.transports.has(sid)) {
            logger.info(`Transport closed for session ${sid}, removing from transports map`);
            this.transports.delete(sid);
          }
        };

        // Connect the transport to the MCP server
        const server = this.createMCPServer();
        await server.connect(transport);
      } else {
        // Invalid request - no session ID or not initialization request
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: No valid session ID provided',
          },
          id: null,
        });
        return;
      }

      // Handle the request with the transport
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger.error('Error handling Streamable HTTP request:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal server error',
          },
          id: null,
        });
      }
    }
  }

  private async handleSSEConnection(req: express.Request, res: express.Response): Promise<void> {
    logger.info('Received GET request to /sse (deprecated SSE transport)');

    try {
      const transport = new SSEServerTransport('/messages', res);
      this.transports.set(transport.sessionId, transport);

      res.on('close', () => {
        this.transports.delete(transport.sessionId);
      });

      const server = this.createMCPServer();
      await server.connect(transport);
    } catch (error) {
      logger.error('Error handling SSE connection:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal server error',
          },
          id: null,
        });
      }
    }
  }

  private async handleSSEMessage(req: express.Request, res: express.Response): Promise<void> {
    const sessionId = req.query.sessionId as string;

    try {
      const transport = this.transports.get(sessionId);

      if (!transport || !(transport instanceof SSEServerTransport)) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: Session exists but uses a different transport protocol',
          },
          id: null,
        });
        return;
      }

      await transport.handlePostMessage(req, res, req.body);
    } catch (error) {
      logger.error('Error handling SSE message:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal server error',
          },
          id: null,
        });
      }
    }
  }

  private createMCPServer(): Server {
    const server = new Server(
      {
        name: this.config.server.name,
        version: this.config.server.version,
      },
      {
        capabilities: {
          tools: {},
          resources: {},
        },
      }
    );

    // Setup tool handlers
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      return await this.toolHandlers.handleToolRequest(name, args);
    });

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: XHS_TOOL_SCHEMAS,
      };
    });

    // Setup resource handlers
    server.setRequestHandler(ListResourcesRequestSchema, async () => {
      return {
        resources: XHS_RESOURCE_SCHEMAS,
      };
    });

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      return await this.resourceHandlers.handleResourceRequest(uri);
    });

    return server;
  }

  get address(): AddressInfo | string | null {
    return this.httpServer?.address() ?? null;
  }

  async start(): Promise<void> {
    if (this.httpServer) return;

    await new Promise<void>((resolve, reject) => {
      this.httpServer = this.app.listen(this.port, this.host, (error?: Error) => {
        if (error) {
          this.httpServer = undefined;
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    // Close all active transports
    for (const [sessionId, transport] of this.transports) {
      try {
        await transport.close();
      } catch (error) {
        logger.error(`Error closing transport for session ${sessionId}:`, error);
      }
    }
    this.transports.clear();

    const server = this.httpServer;
    if (server) {
      this.httpServer = undefined;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections?.();
      });
    }
  }
}
