/**
 * Browser Manager for XHS Operations
 */

import puppeteer, { Browser, Page } from 'puppeteer';
import { Config, Cookie } from '../../shared/types';
import { BrowserLaunchError, BrowserNavigationError, XHSError } from '../../shared/errors';
import { getConfig } from '../../shared/config';
import {
  getCookieSession,
  loadCookies,
  saveCookies,
  sameCookieScope,
  scopeForCookies,
  type CookieScope,
} from '../../shared/cookies';
import { logger } from '../../shared/logger';
import { sleep } from '../../shared/utils';
import { BrowserPoolService, BrowserPoolOptions } from './browser-pool.service';

export class BrowserManager {
  private config: Config;
  private readonly browsers = new Map<string, Promise<Browser>>();
  private browserPool: BrowserPoolService | null = null;
  private usePool: boolean = false;
  private poolOptions?: BrowserPoolOptions;
  private trackedPages: Set<Page> = new Set();
  private maxTrackedPages: number = 10;
  private readonly pageCookieScopes = new WeakMap<Page, CookieScope>();
  private readonly pageCookieSessions = new WeakMap<Page, string>();

  constructor(config?: Config, usePool: boolean = false, poolOptions?: BrowserPoolOptions) {
    this.config = config || getConfig();
    this.usePool = usePool;
    this.poolOptions = poolOptions;

    if (this.usePool) {
      this.browserPool = new BrowserPoolService(this.config, poolOptions);
    }
  }

  async createPage(
    headless?: boolean,
    executablePath?: string,
    shouldLoadCookies: boolean = true
  ): Promise<Page> {
    try {
      const session = getCookieSession(this.config.paths.cookiesFile);
      const pool = this.usePool ? this.browserPool : null;
      const page = pool
        ? await this.openPooledPage(pool)
        : await this.openIsolatedPage(
            headless ?? this.config.browser.headlessDefault,
            executablePath
          );

      this.pageCookieSessions.set(page, session);
      page.setDefaultTimeout(this.config.browser.defaultTimeout);
      page.setDefaultNavigationTimeout(this.config.browser.navigationTimeout);
      if (shouldLoadCookies) {
        await this.loadCookiesIntoPage(page, session);
      }
      return page;
    } catch (error) {
      logger.error(`Browser page creation error: ${error}`);
      throw this.handlePuppeteerError(error as Error, 'create_page');
    }
  }

  private getOrLaunchBrowser(headless: boolean, executablePath?: string): Promise<Browser> {
    const key = JSON.stringify([headless, executablePath]);
    const existing = this.browsers.get(key);
    if (existing) return existing;

    const opening = this.launchBrowser(headless, executablePath);
    this.browsers.set(key, opening);
    const forget = () => {
      if (this.browsers.get(key) === opening) this.browsers.delete(key);
    };
    void opening.then((browser) => browser.once('disconnected', forget), forget);
    return opening;
  }

  private async openIsolatedPage(headless: boolean, executablePath?: string): Promise<Page> {
    const browser = await this.getOrLaunchBrowser(headless, executablePath);
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      if (this.trackedPages.size >= this.maxTrackedPages) {
        throw new XHSError(
          'Too many browser pages are open. Retry when another operation completes.',
          'BrowserBusy'
        );
      }
      this.trackedPages.add(page);
      page.once('close', () => {
        this.trackedPages.delete(page);
        void context
          .close()
          .catch((error) => logger.warn('Could not close browser context:', error));
      });
      return page;
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  private async openPooledPage(pool: BrowserPoolService): Promise<Page> {
    const lease = await pool.acquireBrowser();
    const release = () =>
      pool.releaseBrowser(lease).catch((error) => {
        logger.warn('Could not release pooled browser:', error);
      });
    try {
      const page = await lease.context.newPage();
      page.once('close', release);
      return page;
    } catch (error) {
      await release();
      throw error;
    }
  }

  private async launchBrowser(headless?: boolean, executablePath?: string): Promise<Browser> {
    const isHeadless = headless ?? this.config.browser.headlessDefault;

    try {
      const launchOptions: any = {
        headless: isHeadless,
        slowMo: this.config.browser.slowmo,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--no-first-run',
          '--no-zygote',
          '--disable-gpu',
        ],
      };

      if (executablePath) {
        launchOptions.executablePath = executablePath;
      }

      const browser = await puppeteer.launch(launchOptions);

      return browser;
    } catch (error) {
      logger.error(`Failed to launch browser: ${error}`);
      throw new BrowserLaunchError(
        `Failed to launch browser: ${error}`,
        { headless: isHeadless, executablePath },
        error as Error
      );
    }
  }

  getPageCookieScope(page: Page): CookieScope | undefined {
    return this.pageCookieScopes.get(page);
  }

  async getActivePageCookieScope(page: Page): Promise<CookieScope | undefined> {
    const loaded = this.getPageCookieScope(page);
    if (!loaded) return;
    try {
      const address = new URL(page.url());
      if (address.origin !== 'https://www.xiaohongshu.com' && address.href !== 'about:blank')
        return;
      const target =
        address.origin === 'https://www.xiaohongshu.com'
          ? address.origin + address.pathname
          : 'https://www.xiaohongshu.com/explore';
      const active = scopeForCookies(loaded.generation, await page.cookies(target));
      if (sameCookieScope(loaded, active)) return loaded;
    } catch {
      logger.debug('Could not verify the active XiaoHongShu browser session');
    }
  }

  private async loadCookiesIntoPage(page: Page, session: string): Promise<boolean> {
    try {
      const cookies = loadCookies(this.config.paths.cookiesFile, session);

      if (!cookies) {
        return false;
      }

      // Convert our cookie format to Puppeteer format
      const puppeteerCookies = cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite as 'Strict' | 'Lax' | 'None' | undefined,
      }));

      await page.setCookie(...puppeteerCookies);
      const scope = scopeForCookies(session, cookies);
      if (scope) this.pageCookieScopes.set(page, scope);
      return true;
    } catch (error) {
      logger.warn(`Failed to load cookies: ${error}`);
      return false;
    }
  }

  async saveCookiesFromPage(page: Page, shouldSave = () => true): Promise<void> {
    try {
      const path = this.config.paths.cookiesFile;
      const cookieSession = this.pageCookieSessions.get(page);
      if (!cookieSession || cookieSession !== getCookieSession(path) || !shouldSave()) return;
      const session = await page.createCDPSession();
      const { cookies } = await session
        .send('Storage.getCookies', {
          browserContextId: page.browserContext().id,
        })
        .finally(() => session.detach().catch(() => {}));

      // Convert Puppeteer cookie format to app format
      const appCookies: Cookie[] = cookies
        .filter(({ domain }) => /(?:^|\.)xiaohongshu\.com$/i.test(domain))
        .map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({
          name,
          value,
          domain,
          path,
          expires,
          httpOnly,
          secure,
          sameSite,
        }));

      if (shouldSave()) saveCookies(appCookies, path, cookieSession);
    } catch (error) {
      logger.error(`Failed to save cookies: ${error}`);
      throw this.handlePuppeteerError(error as Error, 'save_cookies');
    }
  }

  async navigateWithRetry(
    page: Page,
    url: string,
    waitUntil: 'load' | 'domcontentloaded' | 'networkidle0' | 'networkidle2' = 'load',
    maxRetries?: number
  ): Promise<void> {
    const retries = maxRetries || this.config.xhs.maxRetries;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        await page.goto(url, {
          waitUntil,
          timeout: this.config.browser.navigationTimeout,
        });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
          if (attempt === retries) {
            throw new BrowserNavigationError(
              `Failed to navigate to ${url} after ${retries + 1} attempts`,
              { url, attempts: attempt + 1 },
              error
            );
          }

          await sleep(this.config.xhs.retryDelay * 1000);
        } else {
          throw error;
        }
      }
    }
  }

  async tryWaitForSelector(
    page: Page,
    selector: string,
    timeout?: number,
    visible: boolean = true
  ): Promise<boolean> {
    try {
      await page.waitForSelector(selector, {
        timeout: timeout || this.config.browser.defaultTimeout,
        visible,
      });
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return false;
      }
      throw error;
    }
  }

  async waitForSelectorVisible(page: Page, selector: string, timeout?: number): Promise<boolean> {
    return this.tryWaitForSelector(page, selector, timeout, true);
  }

  async waitForSelectorHidden(page: Page, selector: string, timeout?: number): Promise<boolean> {
    return this.tryWaitForSelector(page, selector, timeout, false);
  }

  async cleanup(): Promise<void> {
    // Cleanup browser pool if using it
    if (this.usePool && this.browserPool) {
      try {
        await this.browserPool.cleanup();
      } catch (error) {
        logger.warn(`Error cleaning up browser pool: ${error}`);
      } finally {
        this.browserPool = null;
      }
    }

    // Close all tracked pages before closing browser
    await this.closeAllPages();

    const browsers = Array.from(this.browsers.values());
    this.browsers.clear();
    await Promise.allSettled(
      browsers.map(async (opening) => {
        const browser = await opening;
        await browser.close();
      })
    );
  }

  /**
   * Close all tracked pages that are still open
   */
  async closeAllPages(): Promise<void> {
    const closePromises: Promise<void>[] = [];
    for (const page of this.trackedPages) {
      if (!page.isClosed()) {
        closePromises.push(
          page.close().catch((error) => {
            logger.warn(`Error closing tracked page: ${error}`);
          })
        );
      }
    }
    await Promise.allSettled(closePromises);
    this.trackedPages.clear();
  }

  /**
   * Get browser pool statistics (if using pool)
   */
  getBrowserPoolStats() {
    if (this.usePool && this.browserPool) {
      return this.browserPool.getPoolStats();
    }
    return null;
  }

  /**
   * Get the number of tracked pages (for monitoring leaks)
   */
  getTrackedPageCount(): number {
    return this.trackedPages.size;
  }

  /**
   * Enable browser pooling
   */
  enableBrowserPool(): void {
    if (!this.usePool) {
      this.usePool = true;
      this.browserPool = new BrowserPoolService(this.config, this.poolOptions);
    }
  }

  /**
   * Disable browser pooling
   */
  async disableBrowserPool(): Promise<void> {
    if (this.usePool && this.browserPool) {
      await this.browserPool.cleanup();
      this.browserPool = null;
      this.usePool = false;
    }
  }

  private handlePuppeteerError(error: Error, operationName: string): XHSError {
    const context = { operationName };

    if (error.name === 'TimeoutError') {
      if (operationName.toLowerCase().includes('login')) {
        return new XHSError(
          `Login operation timed out during ${operationName}`,
          'LoginTimeoutError',
          context,
          error
        );
      } else {
        return new XHSError(
          `Browser operation timed out: ${operationName}`,
          'BrowserError',
          context,
          error
        );
      }
    } else {
      if (error.message.toLowerCase().includes('navigation')) {
        return new BrowserNavigationError(
          `Navigation failed during ${operationName}: ${error.message}`,
          context,
          error
        );
      } else {
        return new XHSError(
          `Browser error during ${operationName}: ${error.message}`,
          'BrowserError',
          context,
          error
        );
      }
    }
  }
}

// Global browser manager instance
let globalBrowserManager: BrowserManager | null = null;

export function getBrowserManager(usePool: boolean = false): BrowserManager {
  if (!globalBrowserManager) {
    globalBrowserManager = new BrowserManager(undefined, usePool);
  }
  return globalBrowserManager;
}

export function getPooledBrowserManager(): BrowserManager {
  return getBrowserManager(true);
}

export async function cleanupGlobalBrowserManager(): Promise<void> {
  if (globalBrowserManager) {
    await globalBrowserManager.cleanup();
    globalBrowserManager = null;
  }
}
