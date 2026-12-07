import type { ElementHandle, Page } from 'puppeteer';
import { PublishError } from '../../shared/errors';
import type { PublishDeclarations } from './publish.types';
import { selectPublishOption } from './publish-select';

export function validatePublishDeclarations(declarations?: PublishDeclarations): void {
  if (declarations?.original !== undefined && typeof declarations.original !== 'boolean') {
    throw new PublishError('is_original must be a boolean');
  }
  if (declarations?.aiGenerated !== undefined && typeof declarations.aiGenerated !== 'boolean') {
    throw new PublishError('is_ai_generated must be a boolean');
  }
}

export async function applyPublishDeclarations(
  page: Page,
  { original, aiGenerated }: PublishDeclarations,
  timeout: number
): Promise<void> {
  if (original) await checkDeclaration('original', () => declareOriginal(page, timeout));
  if (aiGenerated) await checkDeclaration('AI', () => declareAiGenerated(page, timeout));
  if (original) {
    // Selecting a content type can clear the original switch.
    await checkDeclaration('original', async () => {
      const verified = await page.waitForFunction(findOriginalSwitch, { timeout }, true);
      await verified.dispose();
    });
  }
}

async function checkDeclaration(label: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    throw new PublishError(
      `Could not confirm ${label} content declaration`,
      {},
      error instanceof Error ? error : undefined
    );
  }
}

function findOriginalSwitch(requireConfirmed: boolean): HTMLElement | false {
  for (const card of Array.from(document.querySelectorAll<HTMLElement>('.custom-switch-card'))) {
    const label = card.querySelector('.has-tips')?.textContent ?? card.innerText;
    const toggle = card.querySelector<HTMLElement>('.d-switch');
    if (!label.includes('原创声明') || !toggle?.getClientRects().length) continue;
    if (!requireConfirmed) return toggle;

    const checked = toggle.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked;
    const dialogOpen = Array.from(
      document.querySelectorAll<HTMLButtonElement>('div.footer button.custom-button')
    ).some(
      (button) => button.innerText.trim() === '声明原创' && button.getClientRects().length > 0
    );
    if (checked && !dialogOpen) return toggle;
  }
  return false;
}

async function declareOriginal(page: Page, timeout: number): Promise<void> {
  const toggleHandle = await page.waitForFunction(findOriginalSwitch, { timeout }, false);
  const toggle = toggleHandle.asElement() as ElementHandle<HTMLElement> | null;
  try {
    if (!toggle) throw new Error('Original content switch is missing');
    if (
      await toggle.evaluate(
        (element) => element.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked
      )
    )
      return;
    await toggle.click();

    const acknowledgement = await page.waitForFunction(
      () => {
        for (const footer of Array.from(document.querySelectorAll<HTMLElement>('div.footer'))) {
          if (!footer.getClientRects().length || !footer.innerText.includes('原创声明须知'))
            continue;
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
  } finally {
    await toggleHandle.dispose();
  }
}

async function declareAiGenerated(page: Page, timeout: number): Promise<void> {
  const optionLabel = '笔记含AI合成内容';
  const wrapperSelector = 'div.d-select-wrapper';
  const menuSelector = 'div.declaration-drop-down';
  const triggerHandle = await page.waitForFunction(
    (selector, label) => {
      const matches = Array.from(document.querySelectorAll<HTMLElement>(selector)).flatMap(
        (wrapper) => {
          const control = wrapper.querySelector<HTMLElement>('.d-select-content') ?? wrapper;
          if (
            !control.getClientRects().length ||
            getComputedStyle(control).visibility !== 'visible'
          )
            return [];
          return wrapper.matches('.declaration-wrapper, [lass~="declaration-wrapper"]') ||
            [
              '添加内容类型声明',
              '虚构演绎，仅供娱乐',
              label,
              '内容包含营销广告',
              '内容来源声明',
            ].includes(control.innerText.trim())
            ? [control]
            : [];
        }
      );
      return matches.length === 1 ? matches[0] : false;
    },
    { timeout },
    wrapperSelector,
    optionLabel
  );
  const trigger = triggerHandle.asElement() as ElementHandle<HTMLElement> | null;
  try {
    if (!trigger) throw new Error('Content declaration control is missing');
    await selectPublishOption(
      page,
      trigger,
      {
        label: optionLabel,
        optionSelector: `${menuSelector} .d-option-content`,
        controlSelector: wrapperSelector,
        menuSelector,
      },
      timeout
    );
  } finally {
    await triggerHandle.dispose();
  }
}
