import type { ElementHandle, Page } from 'puppeteer';

interface PublishMenu {
  label: string;
  optionSelector: string;
  controlSelector: string;
  menuSelector?: string;
  labelSelector?: string;
  allowWrapperControl?: boolean;
  markedSelector?: string;
  controlLabels?: readonly string[];
}

function findMenuControl(menu: PublishMenu, expectedControl?: HTMLElement): HTMLElement | boolean {
  const controls: HTMLElement[] = [];
  for (const wrapper of Array.from(document.querySelectorAll<HTMLElement>(menu.controlSelector))) {
    const labels = menu.labelSelector
      ? Array.from(wrapper.querySelectorAll<HTMLElement>(menu.labelSelector))
      : [];
    if (!labels.length && (!menu.labelSelector || menu.allowWrapperControl)) labels.push(wrapper);
    for (const control of labels) {
      if (!control.getClientRects().length || getComputedStyle(control).visibility !== 'visible')
        continue;
      if (
        menu.controlLabels &&
        !menu.controlLabels.includes(control.innerText.trim()) &&
        !(menu.markedSelector && wrapper.matches(menu.markedSelector))
      )
        continue;
      controls.push(control);
    }
  }
  if (controls.length !== 1) return false;
  const [control] = controls;
  if (!expectedControl) return control;
  if (control !== expectedControl) return false;
  if (control.innerText.trim() !== menu.label) return false;
  if (
    menu.menuSelector &&
    Array.from(document.querySelectorAll(menu.menuSelector)).some(
      (element) =>
        element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
    )
  )
    return false;
  return true;
}

export async function withPublishOption<T>(
  page: Page,
  menu: PublishMenu,
  timeout: number,
  run: (verify: () => Promise<void>) => Promise<T>
): Promise<T> {
  const controlHandle = await page.waitForFunction(findMenuControl, { timeout }, menu);
  try {
    const control = controlHandle.asElement() as ElementHandle<HTMLElement> | null;
    if (!control) throw new Error('Requested control is missing');
    const verify = async () => {
      if (!(await page.evaluate(findMenuControl, menu, control))) {
        throw new Error('Requested option is no longer selected on the original control');
      }
    };
    if (await page.evaluate(findMenuControl, menu, control)) return await run(verify);

    const menuOpen = menu.menuSelector
      ? await page.$$eval(menu.menuSelector, (menus) =>
          menus.some(
            (entry) =>
              entry.getClientRects().length > 0 && getComputedStyle(entry).visibility === 'visible'
          )
        )
      : false;
    if (!menuOpen) await control.click();

    const candidate = await page.waitForFunction(
      (selector, expected) => {
        const options = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
          (option) =>
            option.innerText.trim() === expected &&
            option.getClientRects().length > 0 &&
            getComputedStyle(option).visibility === 'visible'
        );
        return options.length === 1 ? options[0] : false;
      },
      { timeout },
      menu.optionSelector,
      menu.label
    );
    try {
      const option = candidate.asElement() as ElementHandle<HTMLElement> | null;
      if (!option) throw new Error('Requested option is missing');
      await option.click();
    } finally {
      await candidate.dispose();
    }
    const confirmed = await page.waitForFunction(findMenuControl, { timeout }, menu, control);
    await confirmed.dispose();
    return await run(verify);
  } finally {
    await controlHandle.dispose();
  }
}
