import { expect, type Locator, type Page } from "@playwright/test";

// Total scroll offset of the page and every scrollable ancestor of `input`,
// so the check holds whether the window or an app shell region scrolls.
async function scrollOffset(input: Locator) {
  return input.evaluate((element) => {
    let total = document.scrollingElement?.scrollTop ?? 0;
    for (let node = element.parentElement; node; node = node.parentElement) {
      total += node.scrollTop;
    }
    return total;
  });
}

// Focuses and hovers a score input, then scrolls the mouse wheel over it in
// both directions. A browser number input would step its value (and swallow
// the scroll); a wheel-safe score input must keep its value, keep focus, and
// let the page scroll.
export async function expectWheelLeavesScoreUnchanged(page: Page, input: Locator) {
  const value = await input.inputValue();
  await input.scrollIntoViewIfNeeded();
  await input.focus();
  await input.hover();
  const before = await scrollOffset(input);
  await page.mouse.wheel(0, 240);
  await expect.poll(() => scrollOffset(input)).toBeGreaterThan(before);
  await expect(input).toHaveValue(value);
  await expect(input).toBeFocused();

  await input.hover();
  await page.mouse.wheel(0, -120);
  await input.hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(150);
  await expect(input).toHaveValue(value);
  await expect(input).toBeFocused();
}
