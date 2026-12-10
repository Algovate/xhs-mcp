/**
 * Resource request handlers for XHS MCP Server
 */

import { AuthService } from '../../core/auth/auth.service';
import { getConfig, getCookiesInfo } from '../../shared/index';
import { XHS_RESOURCE_SCHEMAS, XHS_TOOL_SCHEMAS } from '../schemas/tool.schemas';

export class ResourceHandlers {
  private authService: AuthService;

  constructor() {
    const config = getConfig();
    this.authService = new AuthService(config);
  }

  async getCookiesResource(): Promise<string> {
    try {
      const cookiesInfo = getCookiesInfo();
      return JSON.stringify(cookiesInfo, null, 2);
    } catch (error) {
      return JSON.stringify({ error: String(error) }, null, 2);
    }
  }

  async getConfigResource(): Promise<string> {
    try {
      const configDict = getConfig();
      const configWithFramework = {
        ...configDict,
        framework: 'MCP TypeScript',
        version: configDict.server.version,
      };
      return JSON.stringify(configWithFramework, null, 2);
    } catch (error) {
      return JSON.stringify({ error: String(error) }, null, 2);
    }
  }

  async getStatusResource(): Promise<string> {
    try {
      const authStatus = this.authService.checkLocalStatus();
      let cookiesInfo: ReturnType<typeof getCookiesInfo> | undefined;
      try {
        cookiesInfo = getCookiesInfo();
      } catch {
        // An invalid session marker must not hide the local authentication status.
      }
      const config = getConfig();

      const statusData = {
        server: {
          status: 'running',
          name: config.server.name,
          version: config.server.version,
          framework: 'MCP TypeScript',
        },
        authentication: authStatus,
        cookies: {
          fileExists: cookiesInfo?.fileExists ?? false,
          cookieCount: cookiesInfo?.cookieCount ?? 0,
        },
        capabilities: {
          toolsAvailable: XHS_TOOL_SCHEMAS.length,
          promptsAvailable: 0,
          resourcesAvailable: XHS_RESOURCE_SCHEMAS.length,
        },
      };

      return JSON.stringify(statusData, null, 2);
    } catch (error) {
      return JSON.stringify(
        {
          server: { status: 'error', error: String(error) },
          framework: 'MCP TypeScript',
        },
        null,
        2
      );
    }
  }

  async handleResourceRequest(uri: string) {
    try {
      let content: string;

      switch (uri) {
        case 'xhs://cookies':
          content = await this.getCookiesResource();
          break;

        case 'xhs://config':
          content = await this.getConfigResource();
          break;

        case 'xhs://status':
          content = await this.getStatusResource();
          break;

        default:
          throw new Error(`Unknown resource: ${uri}`);
      }

      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: content,
          },
        ],
      };
    } catch (error) {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ error: String(error) }, null, 2),
          },
        ],
      };
    }
  }
}
