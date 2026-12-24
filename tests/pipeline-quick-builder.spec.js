const { test, expect } = require('@playwright/test');

// The Pipeline Quick Tab and Builder follow the workbench design system in both themes.
// These checks assert invariants (resolved colours, geometry, accessible names), not markup.

// Design-system tokens (docs/design-system/tokens.css): Light, then Tokyo Night.
// Selection (checked chips and pills) is deliberately not the action fill.
const ACTION_FILL = { light: 'rgb(31, 89, 207)', dark: 'rgb(122, 162, 247)' };
const SELECTION_FILL = { light: 'rgb(223, 235, 255)', dark: 'rgb(42, 59, 110)' };
const THEMES = ['light', 'dark'];

const views = (page) => page.getByRole('navigation', { name: 'Pipeline views' });
const theme = (page) => page.getByRole('combobox', { name: 'Theme', exact: true });
const quickChip = (page, name) => page.getByRole('radio', { name, exact: true });
const typeChip = (page) => page.locator('#stage-type-toggle [role="radio"][aria-checked="true"]').first();
const execute = (page) => page.getByRole('button', { name: 'Execute', exact: true });

async function setTheme(page, value) {
  await theme(page).selectOption(value);
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', value);
}

async function openTab(page, name) {
  await page.goto('/pipeline/');
  await views(page).getByRole('button', { name, exact: true }).click();
}

async function addStages(page, count) {
  const add = page.getByRole('button', { name: 'Add stage', exact: true });
  for (let i = 0; i < count; i += 1) await add.click();
  await expect(page.locator('[data-od-id="stage-editor-body"]')).toHaveCount(count);
}

const backgroundColor = (locator) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
// Buttons transition their background (150ms); aria-checked flips before the paint does.
const expectBackground = async (locator, expected, what = '') => {
  await expect.poll(() => backgroundColor(locator), { message: what }).toBe(expected);
};

// Contrast of an element's text against what is visibly painted behind it on screen, so
// content that overflows onto a different canvas is measured against that canvas.
async function textContrast(locator) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((el) => {
    const parse = (c) => c.match(/[\d.]+/g).map(Number);
    const lum = ([r, g, b]) => {
      const f = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const box = el.getBoundingClientRect();
    const stack = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    // Content can overflow its ancestors' boxes (the app body is viewport-sized); whatever is
    // behind it then is the canvas the body paints, so that is the fallback.
    let background = parse(getComputedStyle(document.body).backgroundColor);
    for (const node of stack) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color.length === 3 || color[3] > 0) {
        background = color;
        break;
      }
    }
    return ratio(parse(getComputedStyle(el).color), background);
  });
}

async function expectTarget(locator, name, { width = 0, height = 44 } = {}) {
  const box = await locator.boundingBox();
  expect(box, `${name} is rendered`).not.toBeNull();
  expect(box.height, `${name} height`).toBeGreaterThanOrEqual(height);
  if (width) expect(box.width, `${name} width`).toBeGreaterThanOrEqual(width);
}

test('the open YAML editor follows the theme without discarding undo history', async ({ page }) => {
  await openTab(page, 'Graph');
  await setTheme(page, 'light');
  const show = page.getByRole('button', { name: 'Show YAML', exact: true });
  if (await show.isVisible()) await show.click();

  const editor = page.locator('#yaml-panel .cm-editor');
  const gutter = editor.locator('.cm-gutters');
  const content = editor.locator('.cm-content');
  await expect(editor).toBeVisible();
  await expectBackground(editor, 'rgb(242, 245, 251)', 'Light editor canvas');
  await expectBackground(gutter, 'rgb(242, 245, 251)', 'Light line-number gutter');

  await content.focus();
  await page.keyboard.insertText('# Draft before switching theme\n');
  await expect(content).toContainText('Draft before switching theme');

  await setTheme(page, 'dark');
  await expectBackground(editor, 'rgb(14, 15, 22)', 'Tokyo Night editor canvas');
  await expectBackground(gutter, 'rgb(14, 15, 22)', 'Tokyo Night line-number gutter');
  await expect(content).toContainText('Draft before switching theme');
  await content.press('ControlOrMeta+z');
  await expect(content).not.toContainText('Draft before switching theme');

  await setTheme(page, 'light');
  await expectBackground(editor, 'rgb(242, 245, 251)', 'Switching back updates the open editor');
});

for (const value of THEMES) {
  test(`${value}: the checked Quick chip is a selection and Execute is the only action fill`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: value });
    await openTab(page, 'Quick');
    await setTheme(page, value);

    await expect(quickChip(page, 'Transform')).toBeChecked();
    await expectBackground(quickChip(page, 'Transform'), SELECTION_FILL[value], 'checked Transform chip');
    await quickChip(page, 'Filter').click();
    await expect(quickChip(page, 'Filter')).toBeChecked();
    await expectBackground(quickChip(page, 'Filter'), SELECTION_FILL[value], 'checked Filter chip');
    await expectBackground(execute(page), ACTION_FILL[value], 'Execute');
  });

  test(`${value}: the Pipeline tab has one identity, no badge, and Execute is the only filled action`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: value });
    await openTab(page, 'Pipeline');
    await setTheme(page, value);

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveText('Pipeline Prototyper');
    await expect(page.getByText(/experimental/i)).toHaveCount(0);

    await expectBackground(execute(page), ACTION_FILL[value], 'Execute');
    for (const name of ['Validate', 'Import Config']) {
      expect(await backgroundColor(page.getByRole('button', { name, exact: true })), `${name} is secondary`).not.toBe(ACTION_FILL[value]);
    }
    await addStages(page, 1);
    await expectBackground(typeChip(page), SELECTION_FILL[value], 'checked type chip is a selection');
  });

  test(`${value}: stage cards give the code the space and the page stays on one canvas`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: value });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTab(page, 'Pipeline');
    await setTheme(page, value);
    await addStages(page, 3);

    const statement = page.locator('#statement').first();
    const share = await statement.evaluate((el) => {
      const card = el.closest('[draggable="true"]');
      return el.getBoundingClientRect().width / card.getBoundingClientRect().width;
    });
    expect(share, 'statement width / card width').toBeGreaterThanOrEqual(0.6);

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const name of ['Execute', 'Results']) {
        const heading = page.getByRole('heading', { name, exact: true, level: 2 });
        const contrast = await textContrast(heading);
        expect(contrast, `${name} heading contrast at ${viewport.width}px`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

test('primary controls meet the 44px target on both tabs', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTab(page, 'Quick');
  await expectTarget(quickChip(page, 'Transform'), 'Quick Transform chip');
  await expectTarget(quickChip(page, 'Filter'), 'Quick Filter chip');
  await expectTarget(page.getByRole('combobox', { name: 'Run', exact: true }), 'run select');
  await expectTarget(execute(page), 'Execute');

  await openTab(page, 'Pipeline');
  await addStages(page, 2);
  for (const name of ['Validate', 'Import Config', 'Add stage']) {
    await expectTarget(page.getByRole('button', { name, exact: true }), name, { width: 44 });
  }
  await expectTarget(page.getByRole('button', { name: 'Move stage down' }).first(), 'move arrow', { width: 44 });
  await expectTarget(page.getByRole('button', { name: 'Delete stage' }).first(), 'delete', { width: 44 });
  await expectTarget(page.getByRole('button', { name: 'Check with Collector' }).first(), 'Check with Collector');
  await expectTarget(page.locator('#stage-type-toggle').first(), 'stage type chips');
  await expectTarget(page.getByRole('combobox', { name: 'Run', exact: true }), 'run select');
  await expectTarget(execute(page), 'Execute');
});

test('labels are sentence case', async ({ page }) => {
  await openTab(page, 'Quick');
  await expect(page.locator('label[for="statements"]')).toHaveText('OTTL statements');

  await openTab(page, 'Pipeline');
  await expect(page.getByRole('button', { name: /add stage/i })).toHaveText('Add stage');
});

test('the Quick Transform/Filter toggle is operable from the keyboard', async ({ page }) => {
  await openTab(page, 'Quick');
  await expect(page.getByRole('combobox', { name: 'Collector', exact: true })).toBeAttached();

  await views(page).getByRole('button', { name: 'Quick', exact: true }).focus();
  // Quick → Graph → Pipeline → Collector → the toggle group's checked chip.
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
  await expect(quickChip(page, 'Transform')).toBeFocused();
  await expect(quickChip(page, 'Transform')).toBeChecked();

  await page.keyboard.press('ArrowRight');
  await expect(quickChip(page, 'Filter')).toBeChecked();
  await expect(quickChip(page, 'Transform')).not.toBeChecked();

  await page.keyboard.press('ArrowLeft');
  await expect(quickChip(page, 'Transform')).toBeChecked();
  await expect(quickChip(page, 'Filter')).not.toBeChecked();
});
