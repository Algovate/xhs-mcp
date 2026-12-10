/**
 * Authentication service for XHS MCP Server
 */

import { Config, LoginResult, StatusResult } from '../../shared/types';
import { LoginTimeoutError, LoginFailedError, XHSError } from '../../shared/errors';
import { BaseService } from '../../shared/base.service';
import { BrowserManager } from '../browser/browser.manager';
import { deleteCookiesFile, getCookieSession, inspectSavedSession } from '../../shared/cookies';
import { isLoggedIn, getLoginStatusWithProfile } from '../../shared/xhs.utils';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';
import { Page } from 'puppeteer';

type LoginQrcode = { status: 'logged_in' } | { status: 'pending'; png: string; expiresAt: string };

export class AuthService extends BaseService {
  private qrcodeSession?: {
    controller: AbortController;
    ready: Promise<LoginQrcode>;
    cookieSession: string;
  };
  constructor(config: Config, browserManager?: BrowserManager) {
    super(config, browserManager);
  }

  /**
   * Extract profile URL and user ID from the current page
   */
  private async extractProfileFromPage(page: Page): Promise<Record<string, string> | undefined> {
    try {
      const profileUrl = await page.evaluate(() => {
        const userLinks = Array.from(document.querySelectorAll('a[href*="/user/profile/"]'));
        const currentUserLink = userLinks.find((link) => {
          const text = link.textContent?.trim();
          return (
            text === '我' || (text && text.includes('profile')) || (text && text.includes('用户'))
          );
        });
        return currentUserLink ? (currentUserLink as HTMLAnchorElement).href : null;
      });

      if (profileUrl) {
        const userIdMatch = profileUrl.match(/\/user\/profile\/([a-f0-9]+)/);
        if (userIdMatch) {
          return { userId: userIdMatch[1], profileUrl };
        }
      }
    } catch (profileError) {
      logger.warn('Failed to get profile information:', profileError);
    }
    return undefined;
  }

  async login(browserPath?: string, timeout: number = 300): Promise<LoginResult> {
    this.cancelQrcodeSession();
    try {
      const page = await this.getBrowserManager().createPage(false, browserPath, true);

      try {
        // Navigate to explore page
        await this.getBrowserManager().navigateWithRetry(page, this.getConfig().xhs.exploreUrl);

        // Check if already logged in
        if (await isLoggedIn(page)) {
          let profile: any = undefined;
          try {
            const extracted = await this.extractProfileFromPage(page);
            const loginStatus = await getLoginStatusWithProfile(page);
            profile = { ...extracted, ...loginStatus.profile };
          } catch (profileError) {
            logger.warn('Failed to get profile information:', profileError);
          }

          return {
            success: true,
            message: 'Already logged in',
            status: 'logged_in',
            action: 'none',
            profile,
          };
        }

        // Wait for login completion
        const checkInterval = 5;
        const maxChecks = timeout / checkInterval;

        for (let checkCount = 0; checkCount < maxChecks; checkCount++) {
          try {
            await page.waitForSelector(this.getConfig().xhs.loginOkSelector, {
              timeout: checkInterval * 1000,
            });
            break;
          } catch (error) {
            const elapsed = (checkCount + 1) * checkInterval;

            if (checkCount === maxChecks - 1) {
              throw new LoginTimeoutError(
                `Login timed out after ${timeout} seconds. Please complete QR code scanning or manual login in the browser window.`,
                {
                  timeout,
                  url: this.getConfig().xhs.exploreUrl,
                  elapsedTime: elapsed,
                  suggestion: 'Increase timeout parameter or complete login faster',
                }
              );
            }
          }
        }

        // Save cookies after successful login
        await this.getBrowserManager().saveCookiesFromPage(page);

        // Verify login success and get profile information
        await sleep(1000);
        const loginStatus = await getLoginStatusWithProfile(page);
        if (loginStatus.isLoggedIn) {
          let profile = loginStatus.profile;
          try {
            const extracted = await this.extractProfileFromPage(page);
            if (extracted) {
              profile = { ...profile, ...extracted };
            }
          } catch (profileError) {
            logger.warn('Failed to get additional profile information:', profileError);
          }

          return {
            success: true,
            message: 'Login successful',
            status: 'logged_in',
            action: 'logged_in',
            profile,
          };
        } else {
          throw new LoginFailedError(
            'Login process completed but authentication verification failed'
          );
        }
      } finally {
        await page.close();
      }
    } catch (error) {
      if (error instanceof LoginTimeoutError || error instanceof LoginFailedError) {
        throw error;
      }
      logger.error(`Login failed with unexpected error: ${error}`);
      throw new XHSError(`Login failed: ${error}`, 'LoginError', { timeout }, error as Error);
    }
  }

  getLoginQrcode(browserPath?: string, lifetime = 240_000): Promise<LoginQrcode> {
    const cookieSession = getCookieSession(this.config.paths.cookiesFile);
    if (this.qrcodeSession?.cookieSession === cookieSession) return this.qrcodeSession.ready;
    this.cancelQrcodeSession();

    const controller = new AbortController();
    const ready = this.prepareLoginQrcode(browserPath, lifetime, controller, cookieSession);
    this.qrcodeSession = { controller, ready, cookieSession };
    return ready;
  }

  private async prepareLoginQrcode(
    browserPath: string | undefined,
    lifetime: number,
    controller: AbortController,
    cookieSession: string
  ): Promise<LoginQrcode> {
    let page: Page | undefined;
    let waitingForScan = false;
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= this.closeQrcodeSession(controller, page));
    const assertCurrent = () => {
      controller.signal.throwIfAborted();
      if (cookieSession !== getCookieSession(this.config.paths.cookiesFile)) {
        throw new LoginFailedError('The login session ended. Request a new QR code.');
      }
    };
    try {
      page = await this.getBrowserManager().createPage(true, browserPath, true);
      assertCurrent();
      controller.signal.addEventListener('abort', close, { once: true });
      await this.getBrowserManager().navigateWithRetry(
        page,
        this.config.xhs.exploreUrl,
        'domcontentloaded'
      );
      assertCurrent();

      const loginSelector = this.config.xhs.loginOkSelector;
      const qrSelector = '.login-container img.qrcode-img, .login-container .qrcode-img img';
      const ready = await page.waitForFunction(
        (login, qr) => {
          if (document.querySelector(login)) return true;
          const image = document.querySelector<HTMLImageElement>(qr);
          return !!image && image.complete && image.naturalWidth > 0;
        },
        { timeout: this.config.browser.defaultTimeout, signal: controller.signal },
        loginSelector,
        qrSelector
      );
      await ready.dispose();
      const loggedIn = await isLoggedIn(page);
      assertCurrent();
      if (loggedIn) return { status: 'logged_in' };

      const image = await page.$(qrSelector);
      if (!image) throw new LoginFailedError('The login QR code is unavailable');
      const png = await image.screenshot({ type: 'png', encoding: 'base64' });
      assertCurrent();
      const expiresAt = new Date(Date.now() + lifetime).toISOString();
      waitingForScan = true;
      void this.waitForQrcodeScan(page, loginSelector, lifetime, controller, close);
      return { status: 'pending', expiresAt, png };
    } finally {
      if (!waitingForScan) {
        controller.signal.removeEventListener('abort', close);
        await close();
      }
    }
  }

  private async waitForQrcodeScan(
    page: Page,
    loginSelector: string,
    lifetime: number,
    controller: AbortController,
    close: () => Promise<void>
  ): Promise<void> {
    try {
      await page.waitForSelector(loginSelector, { timeout: lifetime, signal: controller.signal });
      await this.getBrowserManager().saveCookiesFromPage(
        page,
        () => this.qrcodeSession?.controller === controller && !controller.signal.aborted
      );
    } catch (error) {
      if (
        !controller.signal.aborted &&
        !(error instanceof Error && error.name === 'TimeoutError')
      ) {
        logger.warn('QR login session failed:', error);
      }
    } finally {
      controller.signal.removeEventListener('abort', close);
      await close();
    }
  }

  private async closeQrcodeSession(controller: AbortController, page?: Page): Promise<void> {
    if (this.qrcodeSession?.controller === controller) this.qrcodeSession = undefined;
    if (page && !page.isClosed()) {
      await page.close().catch((error) => logger.warn('Could not close QR login page:', error));
    }
  }

  private cancelQrcodeSession(): void {
    const session = this.qrcodeSession;
    this.qrcodeSession = undefined;
    session?.controller.abort();
  }

  async logout(): Promise<LoginResult> {
    this.cancelQrcodeSession();
    try {
      const success = deleteCookiesFile(this.config.paths.cookiesFile);

      if (success) {
        return {
          success: true,
          message: 'Logged out successfully (cookies deleted)',
          status: 'logged_out',
          action: 'logged_out',
        };
      } else {
        return {
          success: false,
          message: 'Failed to delete cookies file',
          status: 'logged_out',
          action: 'none',
        };
      }
    } catch (error) {
      logger.error(`Logout failed: ${error}`);
      return {
        success: false,
        message: `Logout failed: ${error}`,
        status: 'logged_out',
        action: 'none',
      };
    }
  }

  checkLocalStatus() {
    const savedSession = inspectSavedSession(this.config.paths.cookiesFile);
    return { success: savedSession !== 'unreadable', savedSession };
  }

  async checkStatus(browserPath?: string): Promise<StatusResult> {
    try {
      const page = await this.getBrowserManager().createPage(true, browserPath, true);

      try {
        await this.getBrowserManager().navigateWithRetry(page, this.getConfig().xhs.exploreUrl);
        await sleep(1000);

        const loggedIn = await isLoggedIn(page);

        if (!loggedIn) {
          return {
            success: true,
            loggedIn: false,
            status: 'logged_out',
            urlChecked: this.getConfig().xhs.exploreUrl,
          };
        }

        const profile = await this.extractProfileFromPage(page);

        return {
          success: true,
          loggedIn: true,
          status: 'logged_in',
          urlChecked: this.getConfig().xhs.exploreUrl,
          profile,
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      logger.error(`Status check failed: ${error}`);
      throw new XHSError(`Status check failed: ${error}`, 'StatusCheckError', {}, error as Error);
    }
  }
}
