const { test, expect } = require('@playwright/test');

test('keyboard navigation keeps the selected theme across workspaces and reload', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = page.getByRole('navigation', { name: 'Workbench' });
  const dashboard = nav.getByRole('link', { name: 'Dashboard' });
  const pipeline = nav.getByRole('link', { name: 'Pipeline Prototyper' });
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await expect(dashboard).toHaveAttribute('aria-current', 'page');
  await expect(theme).toHaveValue('light');
  await page.keyboard.press('Tab');
  await expect(dashboard).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(theme).toBeFocused();
  expect((await theme.boundingBox()).y).toBeGreaterThanOrEqual((await pipeline.boundingBox()).y);
  await theme.press('End');
  await expect(theme).toHaveValue('dark');
  await page.keyboard.press('Shift+Tab');
  await expect(pipeline).toBeFocused();
  await pipeline.press('Enter');
  await expect(page).toHaveURL(/\/pipeline\/$/);
  await expect(pipeline).toHaveAttribute('aria-current', 'page');
  await expect(theme).toHaveValue('dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', 'dark');
  await dashboard.focus();
  await dashboard.press('Enter');
  await expect(dashboard).toHaveAttribute('aria-current', 'page');
  await expect(theme).toHaveValue('dark');
  expect(errors).toEqual([]);
});

test('uses system theme until selection and keeps picker and palette in sync through history', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const nav = page.getByRole('navigation', { name: 'Workbench' });
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  async function expectTheme(value) {
    await expect(theme).toHaveValue(value);
    await expect(page.locator('html')).toHaveAttribute('data-wb-theme', value);
  }

  await page.goto('/');
  await expectTheme('dark');
  await nav.getByRole('link', { name: 'Pipeline Prototyper' }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline Prototyper', level: 1 })).toBeAttached();
  await expectTheme('dark');
  await theme.selectOption('light');
  await page.goBack();
  await expectTheme('light');
  await theme.selectOption('dark');
  await page.goForward();
  await expectTheme('dark');
});
