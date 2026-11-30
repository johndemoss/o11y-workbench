const { test, expect } = require('@playwright/test');

// Remote TAP uses the workbench design system: the drawer's field, buttons and disclosure,
// a status chip, and a hint that names the live capture while it is still being written.

const themes = [
  { label: 'Light', option: 'light' },
  { label: 'Tokyo Night', option: 'dark' },
];

const DIALOG = '#config-section';
const TARGET_MIN = 44;

const FIELDS = [
  '#remotetap-endpoint',
  '#rt-filters-services',
  '#rt-filters-spankinds',
  '#rt-filters-minlogseverity',
  '#rt-filters-samplingtype',
  '#rt-filters-samplingrate',
  '#rt-filters-maxspans',
  '#rt-filters-maxbytes',
];

// A Collector is streaming into run-7: what the status, connect and usage endpoints say.
const LIVE = { connected: true, run_id: 'run-7', span_count: 12, log_count: 3, metric_count: 4 };
const USAGE = { spanCount: 9000, maxSpans: 10000, currentBytes: 1048576, maxBytes: 10485760, evictedCount: 2 };

async function routeRemotetap(page, status) {
  await page.route('**/api/remotetap/status', route => route.fulfill({ json: status }));
  await page.route('**/api/remotetap/connect', route => route.fulfill({ json: { run_id: LIVE.run_id } }));
  await page.route('**/api/remotetap/usage/**', route => route.fulfill({ json: USAGE }));
}

async function computedBox(page, selector) {
  return page.locator(selector).evaluate(el => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { minHeight: cs.minHeight, borderTopColor: cs.borderTopColor, height: r.height };
  });
}

async function openDrawer(page) {
  await page.locator('#open-generator-btn').click();
  await expect(page.locator(DIALOG)).toBeVisible();
  await page.locator(DIALOG).evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.finish()));
  await page.mouse.move(4, 4);
}

test.describe('Remote TAP on the design system', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  });

  for (const { label, option } of themes) {
    test(`fields, buttons and the Filters disclosure match the drawer in ${label}`, async ({ page }) => {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await openDrawer(page);
      const drawerInput = await page.locator('#endpoints').evaluate(el => getComputedStyle(el).borderTopColor);
      const drawerSecondary = await page.locator('#cancel-generator-btn').evaluate(el => {
        const cs = getComputedStyle(el);
        return { backgroundColor: cs.backgroundColor, color: cs.color, borderTopColor: cs.borderTopColor, minHeight: cs.minHeight };
      });
      const drawerPrimary = await page.locator('#run-btn').evaluate(el => {
        const cs = getComputedStyle(el);
        return { backgroundColor: cs.backgroundColor, color: cs.color };
      });
      await page.keyboard.press('Escape');
      await expect(page.locator(DIALOG)).not.toBeVisible();

      for (const selector of FIELDS) {
        const field = await computedBox(page, selector);
        expect(parseFloat(field.minHeight), `${selector} min-height`).toBeGreaterThanOrEqual(TARGET_MIN);
        expect(field.borderTopColor, `${selector} border`).toBe(drawerInput);
        expect(field.height, `${selector} height`).toBeGreaterThanOrEqual(TARGET_MIN);
      }
      await expect(page.locator('label[for="remotetap-endpoint"]')).toHaveText('Collector endpoint');
      await expect(page.locator('#remotetap-endpoint')).toHaveAttribute('placeholder', 'localhost:12001');

      for (const selector of ['#remotetap-connect-btn', '#remotetap-disconnect-btn']) {
        const button = await computedBox(page, selector);
        expect(parseFloat(button.minHeight), `${selector} min-height`).toBeGreaterThanOrEqual(TARGET_MIN);
      }
      const connect = await computedBox(page, '#remotetap-connect-btn');
      expect(connect.height).toBeGreaterThanOrEqual(TARGET_MIN);
      const connectColors = await page.locator('#remotetap-connect-btn').evaluate(el => {
        const cs = getComputedStyle(el);
        return { backgroundColor: cs.backgroundColor, color: cs.color };
      });
      expect(connectColors).toEqual(drawerPrimary);
      // The hidden Disconnect has the secondary's real border; the drawer's Cancel is the reference.
      const disconnect = await page.locator('#remotetap-disconnect-btn').evaluate(el => {
        const cs = getComputedStyle(el);
        return { backgroundColor: cs.backgroundColor, color: cs.color, borderTopColor: cs.borderTopColor, boxShadow: cs.boxShadow };
      });
      expect(disconnect).toEqual({ backgroundColor: drawerSecondary.backgroundColor, color: drawerSecondary.color, borderTopColor: drawerSecondary.borderTopColor, boxShadow: 'none' });

      // Filters is a native disclosure with a 44px summary that toggles from the keyboard.
      const details = page.locator('#remotetap-filters');
      await expect(details).toHaveAttribute('open', '');
      const summary = details.locator(':scope > summary');
      await expect(summary).toHaveText(/Filters/);
      const summaryBox = await summary.evaluate(el => ({ height: el.getBoundingClientRect().height, tag: el.tagName }));
      expect(summaryBox.tag).toBe('SUMMARY');
      expect(summaryBox.height).toBeGreaterThanOrEqual(TARGET_MIN);
      await summary.focus();
      await expect(summary).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(details).not.toHaveAttribute('open');
      await page.keyboard.press('Space');
      await expect(details).toHaveAttribute('open', '');
      await expect(details.locator('.gen-advanced-hint')).toBeHidden();
      await page.keyboard.press('Enter');
      await expect(details.locator('.gen-advanced-hint')).toBeVisible();
      await expect(details.locator('.gen-advanced-hint')).toHaveText('Services, span kinds, severity, sampling, limits');
    });
  }

  test('a restored live capture names its run and says it is not final', async ({ page }) => {
    await routeRemotetap(page, LIVE);
    await page.goto('/');
    const status = page.locator('#remotetap-status');
    await expect(status).toHaveClass('status-connected');
    await expect(status).toHaveText('Connected · Streaming');
    const hint = page.locator('#remotetap-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('run-7');
    await expect(hint).toHaveText('Streaming into run-7. Disconnect to finalize the capture.');
    await expect(page.locator('#remotetap-disconnect-btn')).toBeVisible();
    await expect(page.locator('#remotetap-connect-btn')).toBeHidden();
    await expect(page.locator('#rt-span-count')).toHaveText('12');
    await expect(page.locator('#rt-usage-spans')).toHaveText('9,000 / 10,000', { timeout: 6000 });
    await expect(page.locator('#remotetap-usage')).toBeVisible();

    // The Collector goes away: the next status poll clears the hint with the connection.
    await page.unroute('**/api/remotetap/status');
    await page.route('**/api/remotetap/status', route => route.fulfill({ json: { connected: false, run_id: '', span_count: 0, log_count: 0, metric_count: 0 } }));
    await expect(hint).toBeHidden({ timeout: 6000 });
    await expect(status).toHaveClass('status-disconnected');
    await expect(status).toHaveText('Disconnected');
    await expect(page.locator('#remotetap-connect-btn')).toBeVisible();
  });

  test('connecting names the run the capture streams into', async ({ page }) => {
    // The Collector is down until Connect; from then on the status poll agrees with it.
    let live = false;
    await page.route('**/api/remotetap/status', route => route.fulfill({ json: live ? LIVE : { ...LIVE, connected: false, run_id: '' } }));
    await page.route('**/api/remotetap/connect', route => {
      live = true;
      route.fulfill({ json: { run_id: LIVE.run_id } });
    });
    await page.route('**/api/remotetap/usage/**', route => route.fulfill({ json: USAGE }));
    await page.goto('/');
    const hint = page.locator('#remotetap-hint');
    await expect(page.locator('#remotetap-status')).toHaveClass('status-disconnected');
    await expect(hint).toBeHidden();
    await page.locator('#remotetap-endpoint').fill('collector:12001');
    await page.locator('#remotetap-connect-btn').click();
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('run-7');
    await expect(page.locator('#remotetap-status')).toHaveClass('status-connected');
    await expect(page.locator('#remotetap-disconnect-btn')).toBeVisible();
    // Two status polls after Connect: a poll that disagreed would have cleared the hint by the second.
    await page.waitForResponse('**/api/remotetap/status', { timeout: 6000 });
    await page.waitForResponse('**/api/remotetap/status', { timeout: 6000 });
    await expect(page.locator('#remotetap-status')).toHaveClass('status-connected');
    await expect(hint).toBeVisible();
  });
});
