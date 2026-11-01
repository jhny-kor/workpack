import { test, expect } from '@playwright/test';

const primaryIcons = ['home', 'folder', 'doc', 'calendar', 'flag', 'handoff', 'settings'];

test('v4 SVG 메뉴는 독립적인 그라데이션과 읽을 수 있는 선택·키보드 상태를 유지한다', async ({ page }) => {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: '주 메뉴' });
  await expect(nav.getByRole('button', { name: '업무 홈', exact: true })).toBeVisible();
  for (const name of primaryIcons) {
    const icon = nav.locator(`.nav-icon[data-icon="${name}"]`);
    await expect(icon).toHaveAttribute('aria-hidden', 'true');
    await expect(icon.locator('svg')).toHaveAttribute('viewBox', '0 0 32 32');
    await expect(icon.locator('linearGradient')).toHaveCount(8);
    await expect(icon.locator('filter feDropShadow')).toHaveCount(1);
  }
  const art = await nav.evaluate(element => {
    const ids = [...element.querySelectorAll('svg [id]')].map(item => item.id);
    const references = [...element.querySelectorAll('svg [fill], svg [stroke], svg [filter]')].flatMap(item => ['fill', 'stroke', 'filter'].map(key => item.getAttribute(key) ?? '')).filter(value => value.startsWith('url(#'));
    return { ids, references: references.map(value => value.slice(5, -1)), externalImages: element.querySelectorAll('.nav-icon img, .nav-icon image').length };
  });
  expect(new Set(art.ids).size).toBe(art.ids.length);
  expect(art.references.every(id => art.ids.includes(id))).toBe(true);
  expect(art.externalImages).toBe(0);
  const home = nav.getByRole('button', { name: '업무 홈', exact: true });
  const selected = await home.evaluate(element => {
    const style = getComputedStyle(element), dot = getComputedStyle(element, '::after');
    const luminance = (value: string) => {
      const channels = (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number).map(channel => { const value = channel / 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; });
      return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
    };
    return { contrast: (luminance(style.backgroundColor) + .05) / (luminance(style.color) + .05), shadow: style.boxShadow, dot: dot.width, minimumHeight: element.getBoundingClientRect().height };
  });
  expect(selected.contrast).toBeGreaterThanOrEqual(4.5);
  expect(selected.shadow).toBe('none');
  expect(selected.dot).toBe('5px');
  expect(selected.minimumHeight).toBeGreaterThanOrEqual(44);
  await home.focus();
  await page.keyboard.press('Tab');
  const docs = nav.getByRole('button', { name: '업무 자료', exact: true });
  await expect(docs).toBeFocused();
  expect(await docs.evaluate(element => parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThanOrEqual(2);
  await docs.click();
  await expect(docs).toHaveAttribute('aria-current', 'page');
  await expect(home).not.toHaveAttribute('aria-current', 'page');
  expect(failures).toEqual([]);
});

test('좁은 창에서도 v4 메뉴의 터치 영역과 글자는 유지되고 내용은 넘치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: '메뉴 열기', exact: true }).click();
  const home = page.getByRole('navigation', { name: '주 메뉴' }).getByRole('button', { name: '업무 홈', exact: true });
  await expect(home).toBeVisible();
  const dimensions = await home.evaluate(element => ({ height: element.getBoundingClientRect().height, font: parseFloat(getComputedStyle(element).fontSize), icon: element.querySelector('svg')!.getBoundingClientRect().width }));
  expect(dimensions.height).toBeGreaterThanOrEqual(44);
  expect(dimensions.font).toBeGreaterThanOrEqual(15);
  expect(dimensions.icon).toBe(26);
  await home.click();
  await expect(page.getByRole('button', { name: '메뉴 열기', exact: true })).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
