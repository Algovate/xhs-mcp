import type { ElementHandle, Page } from 'puppeteer';
import { PublishError } from '../../shared/errors';
import type { PublishDeclarations } from './publish.types';
import { withPublishOption } from './publish-select';

export function validatePublishDeclarations(declarations?: PublishDeclarations): void {
  if (declarations?.original !== undefined && typeof declarations.original !== 'boolean') {
    throw new PublishError('is_original must be a boolean');
  }
  if (declarations?.aiGenerated !== undefined && typeof declarations.aiGenerated !== 'boolean') {
    throw new PublishError('is_ai_generated must be a boolean');
  }
}

type Verify = () => Promise<void>;
type Continue<T> = (verify: Verify) => Promise<T>;

export async function withPublishDeclarations<T>(
  page: Page,
  { original, aiGenerated }: PublishDeclarations,
  timeout: number,
  run: Continue<T>
): Promise<T> {
  const withAi = (verifyOriginal: Verify) => {
    if (!aiGenerated) return run(verifyOriginal);
    return withAiDeclaration(page, timeout, (verifyAi) =>
      run(async () => {
        await verifyOriginal();
        await verifyAi();
      })
    );
  };
  if (!original) return withAi(async () => {});
  return withOriginalDeclaration(page, timeout, withAi);
}

function declarationError(label: string, error?: unknown): PublishError {
  return new PublishError(
    `Could not confirm ${label} content declaration`,
    {},
    error instanceof Error ? error : undefined
  );
}

function findOriginalSwitch(expected?: HTMLElement): HTMLElement | boolean {
  const switches: HTMLElement[] = [];
  for (const card of Array.from(document.querySelectorAll<HTMLElement>('.custom-switch-card'))) {
    const label = card.querySelector('.has-tips')?.textContent ?? card.innerText;
    const toggle = card.querySelector<HTMLElement>('.d-switch');
    if (
      label.includes('原创声明') &&
      toggle?.getClientRects().length &&
      getComputedStyle(toggle).visibility === 'visible'
    )
      switches.push(toggle);
  }
  if (switches.length !== 1) return false;
  const [toggle] = switches;
  if (!expected) return toggle;
  if (
    toggle !== expected ||
    !toggle.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked
  )
    return false;
  return !Array.from(
    document.querySelectorAll<HTMLButtonElement>('div.footer button.custom-button')
  ).some(
    (button) =>
      button.innerText.trim() === '声明原创' &&
      button.getClientRects().length > 0 &&
      getComputedStyle(button).visibility === 'visible'
  );
}

async function withOriginalDeclaration<T>(
  page: Page,
  timeout: number,
  run: Continue<T>
): Promise<T> {
  const handle = await page.waitForFunction(findOriginalSwitch, { timeout }).catch((error) => {
    throw declarationError('original', error);
  });
  try {
    const toggle = handle.asElement() as ElementHandle<HTMLElement> | null;
    if (!toggle) throw declarationError('original');
    const verify = async () => {
      if (!(await page.evaluate(findOriginalSwitch, toggle))) throw declarationError('original');
    };
    if (!(await page.evaluate(findOriginalSwitch, toggle))) {
      try {
        await enableOriginal(page, toggle, timeout);
        const confirmed = await page.waitForFunction(findOriginalSwitch, { timeout }, toggle);
        await confirmed.dispose();
      } catch (error) {
        throw declarationError('original', error);
      }
    }
    return await run(verify);
  } finally {
    await handle.dispose();
  }
}

async function enableOriginal(
  page: Page,
  toggle: ElementHandle<HTMLElement>,
  timeout: number
): Promise<void> {
  await toggle.click();

  const acknowledgement = await page.waitForFunction(
    () => {
      for (const footer of Array.from(document.querySelectorAll<HTMLElement>('div.footer'))) {
        if (!footer.getClientRects().length || !footer.innerText.includes('原创声明须知')) continue;
        const box = footer.querySelector<HTMLInputElement>('input[type=checkbox]');
        if (box?.checked) return true;
        const wrapper = box?.closest<HTMLElement>('label, .d-checkbox') ?? box;
        if (wrapper?.getClientRects().length) return wrapper;
      }
      return false;
    },
    { timeout }
  );
  try {
    await (acknowledgement.asElement() as ElementHandle<HTMLElement> | null)?.click();
  } finally {
    await acknowledgement.dispose();
  }

  const confirmHandle = await page.waitForFunction(
    () => {
      return (
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('div.footer button.custom-button')
        ).find(
          (button) =>
            button.innerText.trim() === '声明原创' &&
            !button.disabled &&
            button.getAttribute('aria-disabled') !== 'true' &&
            button.getClientRects().length > 0
        ) ?? false
      );
    },
    { timeout }
  );
  try {
    const confirm = confirmHandle.asElement() as ElementHandle<HTMLElement> | null;
    if (!confirm) throw new Error('Original content confirmation is missing');
    await confirm.click();
  } finally {
    await confirmHandle.dispose();
  }
}

async function withAiDeclaration<T>(page: Page, timeout: number, run: Continue<T>): Promise<T> {
  const label = '笔记含AI合成内容';
  let selectionConfirmed = false;
  try {
    return await withPublishOption(
      page,
      {
        label,
        controlSelector: 'div.d-select-wrapper',
        labelSelector: '.d-select-content',
        allowWrapperControl: true,
        markedSelector: '.declaration-wrapper, [lass~="declaration-wrapper"]',
        controlLabels: [
          '添加内容类型声明',
          '虚构演绎，仅供娱乐',
          label,
          '内容包含营销广告',
          '内容来源声明',
        ],
        menuSelector: 'div.declaration-drop-down',
        optionSelector: 'div.declaration-drop-down .d-option-content',
      },
      timeout,
      async (verify) => {
        selectionConfirmed = true;
        return run(async () => {
          try {
            await verify();
          } catch (error) {
            throw declarationError('AI', error);
          }
        });
      }
    );
  } catch (error) {
    if (selectionConfirmed) throw error;
    throw declarationError('AI', error);
  }
}
