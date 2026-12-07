import type { ElementHandle, Page } from 'puppeteer';

interface PublishMenu {
  label: string;
  optionSelector: string;
  controlSelector: string;
  menuSelector?: string;
}

export async function selectPublishOption(
  page: Page,
  control: ElementHandle<HTMLElement>,
  { label, optionSelector, controlSelector, menuSelector }: PublishMenu,
  timeout: number
): Promise<void> {
  const alreadySelected = await control.evaluate(
    (element, expected) => element.innerText.trim() === expected,
    label
  );
  const menuOpen = menuSelector
    ? await page.$$eval(menuSelector, (menus) =>
        menus.some(
          (menu) =>
            menu.getClientRects().length > 0 && getComputedStyle(menu).visibility === 'visible'
        )
      )
    : false;
  if (alreadySelected && !menuOpen) return;
  if (!menuOpen) await control.click();

  const candidate = await page.waitForFunction(
    (selector, expected) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
        (option) =>
          option.innerText.trim() === expected &&
          option.getClientRects().length > 0 &&
          getComputedStyle(option).visibility === 'visible'
      ) ?? false,
    { timeout },
    optionSelector,
    label
  );
  try {
    const option = candidate.asElement() as ElementHandle<HTMLElement> | null;
    if (!option) throw new Error('Requested option is missing');
    await option.click();
  } finally {
    await candidate.dispose();
  }

  const confirmed = await page.waitForFunction(
    (controls, expected, menu) => {
      const selected = Array.from(document.querySelectorAll<HTMLElement>(controls)).some(
        (element) => {
          // Some declaration wrappers render a label, others are themselves the control.
          const control = element.querySelector<HTMLElement>('.d-select-content') ?? element;
          return (
            control.getClientRects().length > 0 &&
            getComputedStyle(control).visibility === 'visible' &&
            control.innerText.trim() === expected
          );
        }
      );
      if (!menu) return selected;
      return (
        selected &&
        !Array.from(document.querySelectorAll(menu)).some(
          (element) =>
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility === 'visible'
        )
      );
    },
    { timeout },
    controlSelector,
    label,
    menuSelector
  );
  await confirmed.dispose();
}
