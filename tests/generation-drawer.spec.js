const { test, expect } = require('@playwright/test');

const DIALOG = '#config-section';

async function openDrawer(page) {
  await page.locator('#open-generator-btn').click();
  await expect(page.locator(DIALOG)).toBeVisible();
}

async function expectDrawerClosed(page) {
  await expect(page.locator(DIALOG)).not.toBeVisible();
  await expect(page.locator('#open-generator-btn')).toBeFocused();
}

async function selectAllSignals(page) {
  await page.locator('#signal-type .pill-all').click();
  await expect(page.locator(DIALOG)).toHaveClass(/has-traces/);
  await expect(page.locator(DIALOG)).toHaveClass(/has-logs/);
  await expect(page.locator(DIALOG)).toHaveClass(/has-metrics/);
}

async function expandAdvanced(page) {
  const details = page.locator('#advanced-settings');
  if (!(await details.evaluate(el => el.open))) await page.locator('.gen-advanced-summary').click();
  await expect(details).toHaveAttribute('open', '');
}

// Fill a representative draft; every value must survive closing and reopening.
async function fillDraft(page) {
  await page.locator('#scenario').selectOption('microservice');
  await page.locator('#seed').fill('7');
  await page.locator('#trace-count').fill('5');
  await page.locator('#rate').fill('2');
  await page.locator('#endpoints').fill('a:4317, b:4317');
  await selectAllSignals(page);
  await expandAdvanced(page);
  await page.locator('#add-log-attr-btn').click();
  await page.locator('#attr-body tr').last().locator('.attr-key').fill('env');
  await page.locator('#attr-body tr').last().locator('.attr-val').fill('staging');
}

async function expectDraftIntact(page) {
  await expect(page.locator('#seed')).toHaveValue('7');
  await expect(page.locator('#trace-count')).toHaveValue('5');
  await expect(page.locator('#rate')).toHaveValue('2');
  await expect(page.locator('#endpoints')).toHaveValue('a:4317, b:4317');
  await expect(page.locator('#attr-body .attr-key').last()).toHaveValue('env');
  await expect(page.locator('#attr-body .attr-val').last()).toHaveValue('staging');
}

async function activeInsideDialog(page) {
  return page.evaluate(() => document.getElementById('config-section').contains(document.activeElement));
}

// The drawer slides in; measure it only once the open animation has finished.
async function waitForDrawerSettled(page) {
  await page.locator(DIALOG).evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
}

test.describe('Generation drawer', () => {
  test('the Dashboard offers Generate telemetry and keeps the form closed until asked', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#open-generator-btn')).toBeVisible();
    await expect(page.locator('.captures-heading h1')).toHaveText('Telemetry captures');
    await expect(page.locator('#open-import-modal-btn')).toBeVisible();
    expect(await page.locator(DIALOG).evaluate(el => el.open)).toBe(false);
    await expect(page.locator('#run-btn')).not.toBeVisible();
    await expect(page.locator('#scenario')).not.toBeVisible();
  });

  test('the drawer leads with Signals, Scenario & size and Output, tucks the rest under Advanced, and ends with Start', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await waitForDrawerSettled(page);
    const dialog = page.locator(DIALOG);
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    expect(box.width).toBeGreaterThan(600);
    expect(box.x).toBeGreaterThan(viewport.width * 0.4);
    expect(Math.round(box.x + box.width)).toBe(viewport.width);
    expect(box.y).toBe(0);
    expect(Math.round(box.height)).toBe(viewport.height);

    // Visual order, measured in the scroll content of the body; the footer sits below it, pinned.
    const contentTop = (locator) => locator.evaluate(el => {
      const body = el.closest('.gen-body') || el;
      return Math.round(el.getBoundingClientRect().top + body.scrollTop);
    });
    const tops = [];
    for (const locator of [page.locator('#gen-signals-title'), page.locator('#gen-size-title'), page.locator('#gen-output-title'), page.locator('.gen-advanced-summary')]) {
      await expect(locator).toBeVisible();
      tops.push(await contentTop(locator));
    }
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    await expect(page.locator('#run-btn')).toBeVisible();
    await expect(page.locator('#run-btn')).toHaveText('Start generation');
    const runBtnTop = (await page.locator('#run-btn').boundingBox()).y;
    expect(runBtnTop).toBeGreaterThanOrEqual((await page.locator('.gen-foot').boundingBox()).y);
    expect(await page.locator('.gen-foot').evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(page.viewportSize().height);
    await expect(page.locator('#advanced-settings')).not.toHaveAttribute('open', '');
    await expect(page.locator('#topology')).not.toBeVisible();

    await page.locator('.gen-advanced-summary').click();
    await expect(page.locator('#advanced-settings')).toHaveAttribute('open', '');
    await expect(page.locator('#topology')).toBeVisible();
    await expect(page.locator('#span-count')).toBeVisible();
    await expect(page.locator('#scenario-span-count')).toBeVisible();
    await expect(page.locator('#max-depth')).toBeVisible();
    await expect(page.locator('#service-name')).toBeVisible();
    // Log and metric controls follow the selected signals.
    await expect(page.locator('#severity-grid')).not.toBeVisible();
    await selectAllSignals(page);
    await expect(page.locator('#severity-grid')).toBeVisible();
    await expect(page.locator('#body-template')).toBeVisible();
    await expect(page.locator('#add-log-attr-btn')).toBeVisible();
    await expect(page.locator('#metric-type-grid')).toBeVisible();
    await expect(page.locator('#metric-value-min')).toBeVisible();
    await expect(page.locator('#metric-value-max')).toBeVisible();
    await expect(page.locator('#add-metric-attr-btn')).toBeVisible();
    await expect(page.locator('#advanced-summary')).toHaveText(
      'Span budget, topology, service name · Log severity, body, attributes · Metric types, range, attributes'
    );
  });

  test('the draft persists through ×, Cancel, Escape and a backdrop click, and focus returns to the opener', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await fillDraft(page);

    for (const dismiss of [
      { name: 'close button', run: p => p.locator('#close-generator-btn').click() },
      { name: 'Cancel', run: p => p.locator('#cancel-generator-btn').click() },
      { name: 'Escape', run: p => p.keyboard.press('Escape') },
      { name: 'backdrop', run: p => p.mouse.click(10, 300) },
    ]) {
      await dismiss.run(page);
      await expectDrawerClosed(page);
      await openDrawer(page);
      await expectDraftIntact(page);
      await expect(page.locator('#advanced-settings')).toHaveAttribute('open', '');
      await expect(page.locator('#run-status')).toHaveText('');
    }

    // A press that begins inside the drawer and releases over the backdrop is a drag, not a dismissal.
    const seed = await page.locator('#seed').boundingBox();
    await page.mouse.move(seed.x + seed.width - 8, seed.y + seed.height / 2);
    await page.mouse.down();
    await page.mouse.move(10, 300, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator(DIALOG)).toBeVisible();
    await expectDraftIntact(page);
  });

  test('Tab wraps inside the dialog in both directions, including inside the Scenario Upload overlay', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await expandAdvanced(page);
    await selectAllSignals(page);

    await page.locator('#run-btn').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#close-generator-btn')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#run-btn')).toBeFocused();
    expect(await activeInsideDialog(page)).toBe(true);

    // Shift+Tab from the first control lands on the last; Tab from there returns to the first.
    await page.locator('#close-generator-btn').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#run-btn')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#close-generator-btn')).toBeFocused();

    // The whole ring stays inside the dialog.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      expect(await activeInsideDialog(page), `focus left the dialog at Tab #${i + 1}`).toBe(true);
    }

    // While the Scenario Upload overlay is up, focus moves into it and stays there.
    await page.locator('#open-scenario-modal-btn').click();
    await expect(page.locator('#scenario-modal-overlay')).toHaveClass(/open/);
    await expect(page.locator('#scenario-file-input')).toBeFocused();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.getElementById('scenario-modal-overlay').contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('#scenario-modal-overlay')).not.toHaveClass(/open/);
    await expect(page.locator('#open-scenario-modal-btn')).toBeFocused();
    await expect(page.locator(DIALOG)).toBeVisible();
  });

  test('Escape closes the Scenario Upload overlay first and the drawer second', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await page.locator('#open-scenario-modal-btn').click();
    await expect(page.locator('#scenario-modal-overlay')).toHaveClass(/open/);

    await page.keyboard.press('Escape');
    await expect(page.locator('#scenario-modal-overlay')).not.toHaveClass(/open/);
    await expect(page.locator(DIALOG)).toBeVisible();

    await page.keyboard.press('Escape');
    await expectDrawerClosed(page);
  });

  test('a rejected submission keeps the drawer and the draft; Start then creates a visible job with the configured values', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await fillDraft(page);
    await page.locator('.gen-chips label', { hasText: 'Send to Collector' }).click();
    await page.locator('#insecure').uncheck();
    await expect(page.locator('#output-explain')).toContainText('Collector endpoints');
    await expect(page.locator('#run-summary')).toHaveText('5 traces at 2/sec · 3 logs per span · 20 metrics');
    await expect(page.locator('#run-summary-detail')).toHaveText('Send to Collector · a:4317, b:4317 · TLS');

    let captured;
    await page.route('**/api/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      captured = JSON.parse(route.request().postData());
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'workload profiles support traces only' }),
      });
    });
    await page.locator('#run-btn').click();
    await expect(page.locator('#run-status')).toHaveText('Error: workload profiles support traces only');
    await expect(page.locator('#run-status')).toHaveClass(/error/);
    await expect(page.locator('#run-btn')).toBeEnabled();
    await expect(page.locator(DIALOG)).toBeVisible();
    await expectDraftIntact(page);
    expect(captured).toEqual({
      seed: 7,
      output: 'otlp',
      format: 'json',
      insecure: false,
      endpoints: ['a:4317', 'b:4317'],
      signals: { traces: true, logs: true, metrics: true },
      trace_count: 5,
      rate: 2,
      duration: 0, // stop-after wins the soft mutual exclusion
      topology: 'flat',
      scenario: 'microservice',
      span_count: 10,
      scenario_span_count: 0,
      max_depth: 5,
      service_name: 'mock-service',
      log_config: {
        enabled: true,
        logs_per_span: 3,
        log_count: 10,
        severity_dist: { info: 60, warn: 25, error: 12, fatal: 3 },
        body_template: '{"message":"{{.Message}}","service":"{{.ServiceName}}","severity":"{{.Severity}}","component":"{{.Component}}"}',
        attributes: [{ key: 'env', value: 'staging' }],
      },
      metric_config: {
        enabled: true,
        metric_count: 20,
        gauge_ratio: 0.4,
        sum_ratio: 0.4,
        value_min: 0,
        value_max: 100,
        attributes: [],
      },
    });
    await page.unroute('**/api/runs');

    await page.locator('.gen-chips label', { hasText: 'Local capture' }).click();
    await expect(page.locator('#run-summary-detail')).toHaveText('Local capture · no network destination');
    const created = page.waitForResponse(res => res.url().endsWith('/api/runs') && res.request().method() === 'POST');
    await page.locator('#run-btn').click();
    const response = await created;
    expect(response.ok()).toBeTruthy();
    const { id } = await response.json();
    await expect(page.locator(DIALOG)).not.toBeVisible();
    // The new job takes focus so keyboard and screen-reader users land on it.
    await expect(page.locator(`.run-card[data-run-id="${id}"]`)).toBeFocused();
    await expect(page.locator(`.run-card[data-run-id="${id}"]`)).toBeVisible();
    const run = await (await page.request.get(`/api/runs/${id}`)).json();
    expect(run.output).toBe('file');
    expect(run.endpoints).toEqual(['a:4317', 'b:4317']);
    expect(run.insecure).toBe(false);
    expect(run.config).toMatchObject({ seed: 7, trace_count: 5, rate: 2, signals: { traces: true, logs: true, metrics: true } });
  });

  test('the footer summarises the run and warns when a workload profile is selected with logs or metrics', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    await expect(page.locator('#run-summary')).toHaveText('10s of traces at 1/sec');
    await page.locator('#duration').fill('0');
    await expect(page.locator('#run-summary')).toHaveText('Unlimited traces at 1/sec');
    await page.locator('#rate').fill('0');
    await expect(page.locator('#run-summary')).toHaveText('Unlimited traces, no rate limit');

    await page.locator('#scenario').selectOption('workload');
    await expect(page.locator('#workload-note')).toBeHidden();
    await page.locator('#signal-type .pill-all').click();
    await expect(page.locator('#workload-note')).toBeVisible();
    await expect(page.locator('#workload-note')).toContainText('Workload profiles support traces only');
    await expect(page.locator('#run-btn')).toBeEnabled();
    await page.locator('#signal-type label', { hasText: 'Traces' }).click();
    await expect(page.locator('#workload-note')).toBeHidden();

    // Trace-only cells leave with traces; the metric count stays.
    await page.locator('#signal-type label', { hasText: 'Metrics' }).click();
    await expect(page.locator('#scenario')).toBeHidden();
    await expect(page.locator('#trace-count')).toBeHidden();
    await expect(page.locator('#open-scenario-modal-btn')).toBeHidden();
    await expect(page.locator('#metric-count')).toBeVisible();
    await expect(page.locator('#seed')).toBeVisible();
    await expect(page.locator('#endpoints')).toBeVisible();
    await expect(page.locator('#format')).toBeVisible();
    await expect(page.locator('#run-summary')).toHaveText('20 metrics');
    await expect(page.locator('#advanced-summary')).toHaveText('Metric types, range, attributes');
    await expandAdvanced(page);
    await expect(page.locator('#metric-type-grid')).toBeVisible();
    await expect(page.locator('#topology')).toBeHidden();
    await expect(page.locator('#severity-grid')).toBeHidden();

    // Logs per span needs both traces and logs; the record count needs logs alone.
    await page.locator('#signal-type label', { hasText: 'Logs' }).click();
    await expect(page.locator('#logs-per-span')).toBeHidden();
    await expect(page.locator('#log-count')).toBeVisible();
    await expect(page.locator('#run-summary')).toHaveText('10 logs');
    await page.locator('#signal-type label', { hasText: 'Traces' }).click({ modifiers: ['Control'] });
    await expect(page.locator('#logs-per-span')).toBeVisible();
    await expect(page.locator('#run-summary')).toHaveText('Unlimited traces, no rate limit · 3 logs per span');
  });

  test('reopening while a start is in flight keeps reporting that request and starts no second job', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let posts = 0;
    await page.route('**/api/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts++;
      await gate;
      await route.continue();
    });
    const created = page.waitForResponse(res => res.url().endsWith('/api/runs') && res.request().method() === 'POST');
    await page.locator('#run-btn').click();
    await expect(page.locator('#run-status')).toHaveText('Starting...');
    await expect(page.locator('#run-btn')).toBeDisabled();

    await page.keyboard.press('Escape');
    await expectDrawerClosed(page);
    await openDrawer(page);
    await expect(page.locator('#run-status')).toHaveText('Starting...');
    await expect(page.locator('#run-btn')).toBeDisabled();

    release();
    const { id } = await (await created).json();
    // The reopened drawer is a new session: it stays open, now reporting the started job.
    await expect(page.locator('#run-status')).toHaveText(`Starting... (ID: ${id})`);
    await expect(page.locator('#run-btn')).toBeEnabled();
    await expect(page.locator(DIALOG)).toBeVisible();
    await expect(page.locator(`.run-card[data-run-id="${id}"]`)).toHaveCount(1);
    expect(posts).toBe(1);
    await page.unroute('**/api/runs');
  });

  test('a start that completes after the drawer was dismissed does not steer a later dismiss', async ({ page }) => {
    await page.goto('/');
    await openDrawer(page);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await gate;
      await route.continue();
    });
    const created = page.waitForResponse(res => res.url().endsWith('/api/runs') && res.request().method() === 'POST');
    await page.locator('#run-btn').click();
    await expect(page.locator('#run-status')).toHaveText('Starting...');

    await page.keyboard.press('Escape');
    await expectDrawerClosed(page);
    release();
    const { id } = await (await created).json();
    await expect(page.locator(`.run-card[data-run-id="${id}"]`)).toBeVisible();

    // The next dismiss is an ordinary one: focus returns to the opener, not to that job.
    await openDrawer(page);
    await expect(page.locator('#run-status')).toHaveText('');
    await page.locator('#cancel-generator-btn').click();
    await expectDrawerClosed(page);
    await page.unroute('**/api/runs');
  });

  for (const { label, option, surface, border, text } of [
    { label: 'Light', option: 'light', surface: 'rgb(255, 255, 255)', border: 'rgb(118, 136, 166)', text: 'rgb(24, 35, 56)' },
    { label: 'Tokyo Night', option: 'dark', surface: 'rgb(27, 29, 42)', border: 'rgb(106, 119, 162)', text: 'rgb(238, 241, 255)' },
  ]) {
    test(`the drawer adopts the design-system tokens in ${label}`, async ({ page }) => {
      await page.goto('/');
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await openDrawer(page);
      const dialogStyle = await page.locator(DIALOG).evaluate(el => {
        const cs = getComputedStyle(el);
        return { background: cs.backgroundColor, color: cs.color };
      });
      const inputStyle = await page.locator('#endpoints').evaluate(el => {
        const cs = getComputedStyle(el);
        return { background: cs.backgroundColor, border: cs.borderTopColor, color: cs.color };
      });
      expect(dialogStyle.background).toBe(surface);
      expect(dialogStyle.color).toBe(text);
      expect(inputStyle.background).toBe(surface);
      expect(inputStyle.border).toBe(border);
      expect(inputStyle.color).toBe(text);
      const chips = await page.locator('#signal-type label', { hasText: 'Traces' }).evaluate(el => getComputedStyle(el).backgroundColor);
      expect(chips).not.toBe(surface);
    });
  }

  test('at phone width the body scrolls while the footer stays put and nothing overflows sideways', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await openDrawer(page);
    await selectAllSignals(page);
    await expandAdvanced(page);
    const geometry = await page.locator(DIALOG).evaluate(el => {
      const body = el.querySelector('.gen-body');
      const footer = el.querySelector('.gen-foot');
      const runBtn = document.getElementById('run-btn');
      const r = runBtn.getBoundingClientRect();
      return {
        dialogOverflowX: el.scrollWidth > el.clientWidth,
        bodyOverflowX: body.scrollWidth > body.clientWidth,
        bodyScrolls: body.scrollHeight > body.clientHeight,
        runBtn: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
        footerBottom: footer.getBoundingClientRect().bottom,
        viewport: { width: innerWidth, height: innerHeight },
      };
    });
    expect(geometry.dialogOverflowX).toBe(false);
    expect(geometry.bodyOverflowX).toBe(false);
    expect(geometry.bodyScrolls).toBe(true);
    expect(geometry.runBtn.top).toBeGreaterThanOrEqual(0);
    expect(geometry.runBtn.bottom).toBeLessThanOrEqual(geometry.viewport.height);
    expect(geometry.runBtn.left).toBeGreaterThanOrEqual(0);
    expect(geometry.runBtn.right).toBeLessThanOrEqual(geometry.viewport.width);
    expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.viewport.height);

    await page.locator(DIALOG).evaluate(el => { el.querySelector('.gen-body').scrollTop = 1e6; });
    const after = await page.locator('#run-btn').boundingBox();
    expect(after.y).toBe(geometry.runBtn.top);
  });
});
