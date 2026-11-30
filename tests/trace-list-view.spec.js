const { test, expect } = require('@playwright/test');

// Two traces, the healthy one first in the payload so the list order proves
// failed-first rather than payload or start-time order: 0b… spans two services and
// has two roots (orphan.worker's parent is not in the capture), a negative duration,
// zero durations, events and every attribute type, and two error spans; 0c… is a
// single zero-duration span that starts later.
const TRACE_A = '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b';
const TRACE_B = '0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c';
const ODD_OTLP = {
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'payments' } }] },
      scopeSpans: [{
        scope: { name: 'odd-shapes' },
        spans: [
          {
            traceId: TRACE_B, spanId: 'bb00000000000001', name: 'GET /health', kind: 'SPAN_KIND_SERVER',
            startTimeUnixNano: '1710000000200000000', endTimeUnixNano: '1710000000200000000'
          },
          {
            traceId: TRACE_A, spanId: 'aa00000000000006', parentSpanId: 'aa00000000000003', name: 'db.query', kind: 'SPAN_KIND_CLIENT',
            startTimeUnixNano: '1710000000025000000', endTimeUnixNano: '1710000000080000000', status: { code: 'STATUS_CODE_OK' },
            attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }]
          }
        ]
      }]
    },
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'checkout' } }] },
      scopeSpans: [{
        scope: { name: 'odd-shapes' },
        spans: [
          {
            traceId: TRACE_A, spanId: 'aa00000000000001', name: 'POST /checkout', kind: 'SPAN_KIND_SERVER',
            startTimeUnixNano: '1710000000000000000', endTimeUnixNano: '1710000000100000000', status: { code: 'STATUS_CODE_OK' },
            attributes: [
              { key: 'http.method', value: { stringValue: 'POST' } },
              { key: 'http.status_code', value: { intValue: '201' } },
              { key: 'retry.count', value: { intValue: 0 } },
              { key: 'flag', value: { boolValue: false } },
              { key: 'tags', value: { arrayValue: { values: [{ stringValue: 'beta' }, { stringValue: 'web' }] } } }
            ],
            events: [
              { name: 'exception', timeUnixNano: '1710000000040000000', attributes: [{ key: 'exception.type', value: { stringValue: 'TimeoutError' } }] },
              { name: 'retry', timeUnixNano: '1710000000050000000' }
            ]
          },
          {
            traceId: TRACE_A, spanId: 'aa00000000000002', parentSpanId: 'aa00000000000001', name: 'auth.verify', kind: 'SPAN_KIND_INTERNAL',
            startTimeUnixNano: '1710000000010000000', endTimeUnixNano: '1710000000010000000', status: { code: 'STATUS_CODE_UNSET' }
          },
          {
            traceId: TRACE_A, spanId: 'aa00000000000003', parentSpanId: 'aa00000000000001', name: 'charge', kind: 'SPAN_KIND_CLIENT',
            startTimeUnixNano: '1710000000020000000', endTimeUnixNano: '1710000000015000000', status: { code: 'STATUS_CODE_ERROR', message: 'card declined' }
          },
          {
            traceId: TRACE_A, spanId: 'aa00000000000004', parentSpanId: 'aa00000000000003', name: 'stripe.charge', kind: 'SPAN_KIND_CLIENT',
            startTimeUnixNano: '1710000000020000000', endTimeUnixNano: '1710000000060000000', status: { code: 'STATUS_CODE_ERROR', message: 'simulated error' }
          },
          {
            traceId: TRACE_A, spanId: 'aa00000000000005', parentSpanId: 'ffffffffffffffff', name: 'orphan.worker', kind: 'SPAN_KIND_CONSUMER',
            startTimeUnixNano: '1710000000030000000', endTimeUnixNano: '1710000000090000000', status: { code: 'STATUS_CODE_OK' }
          }
        ]
      }]
    }
  ]
};

async function importOtlp(page, payload) {
  const response = await page.request.post('/api/runs/import', { data: payload });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await page.reload();
  await expect(page.locator(`.run-card.completed[data-run-id="${id}"]`)).toBeVisible();
  return id;
}

async function openTracesTab(page, id) {
  const card = page.locator(`.run-card[data-run-id="${id}"]`);
  await card.locator('.info').click();
  const detail = page.locator('#detail-section');
  await expect(detail.locator('.detail-tab[data-tab="traces"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(detail.locator('.trace-list')).toBeVisible();
  return { card, detail };
}

const spanRow = (detail, name) => detail.locator(`tr.span-row:has(.span-open:text-is("${name}"))`);

test.describe('Traces tab: trace list and trace waterfall', () => {
  test('lists traces with errors first, filters to errors, and opens a nested waterfall by keyboard', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const id = await importOtlp(page, ODD_OTLP);
    const { card, detail } = await openTracesTab(page, id);

    // List: one row per trace, failed first. 0b… fails but is older and comes
    // second in the payload, so only failed-first puts it above 0c….
    const table = detail.getByRole('region', { name: 'Traces' });
    for (const name of ['Trace', 'Service', 'Spans', 'Errors', 'Duration', 'Started']) {
      await expect(table.getByRole('columnheader', { name })).toBeVisible();
    }
    const rows = table.locator('tr.trace-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-trace-id', TRACE_A);
    await expect(rows.nth(0).locator('.trace-name')).toHaveText('POST /checkout');
    await expect(rows.nth(0).locator('.trace-service')).toHaveText('checkout + 1 more');
    await expect(rows.nth(0).locator('.severity-tag.error')).toHaveText('2');
    await expect(rows.nth(0).locator('td').nth(2)).toHaveText('6');
    await expect(rows.nth(0).locator('td').nth(4)).toHaveText('100.0ms');
    await expect(rows.nth(1)).toHaveAttribute('data-trace-id', TRACE_B);
    await expect(rows.nth(1).locator('.trace-name')).toHaveText('GET /health');
    await expect(rows.nth(1).locator('.severity-tag')).toHaveCount(0);
    await expect(rows.nth(1).locator('td').nth(3)).toHaveText('0');
    await expect(rows.nth(1).locator('td').nth(4)).toHaveText('0');
    await expect(detail.locator('.trace-toolbar p')).toHaveText('1 of 2 traces with errors · 7 spans');
    await expect(detail.locator('.trace-toolbar .severity-tag.error')).toHaveText('1 of 2');
    await expect(detail.locator('.trace-note')).toHaveCount(0);

    // Errors only: by pointer, then by keyboard with focus kept on the checkbox.
    const filter = detail.getByRole('checkbox', { name: 'Errors only' });
    await filter.check();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute('data-trace-id', TRACE_A);
    await expect(detail.locator('.trace-toolbar p')).toHaveText('Showing 1 of 2 traces with errors · 6 spans');
    await filter.focus();
    await page.keyboard.press('Space');
    await expect(filter).toBeFocused();
    await expect(filter).not.toBeChecked();
    await expect(rows).toHaveCount(2);

    // Raw OTLP JSON stays available under a disclosure that survives re-renders.
    const raw = detail.locator('details.trace-raw');
    await expect(raw).not.toHaveAttribute('open');
    await raw.locator('summary').click();
    await expect(raw.locator('pre')).toContainText('"resourceSpans"');
    expect(JSON.parse(await raw.locator('pre').textContent()).resourceSpans).toHaveLength(2);
    await filter.check();
    await expect(raw).toHaveAttribute('open');
    await filter.uncheck();

    // Keyboard: Enter on the row opens the trace; focus lands on the way back.
    await rows.nth(0).locator('.trace-open').focus();
    await page.keyboard.press('Enter');
    await expect(detail.locator('.trace-waterfall')).toBeVisible();
    const back = detail.getByRole('button', { name: /All traces/ });
    await expect(back).toBeFocused();
    await expect(detail.locator('.trace-title')).toHaveText('POST /checkout');
    const summary = detail.locator('.trace-view-head .capture-context');
    await expect(summary).toContainText(TRACE_A);
    await expect(summary).toContainText('checkout, payments (2 services)');
    await expect(summary).toContainText('6 spans · 2 root spans');
    await expect(summary.locator('.severity-tag.error')).toHaveText('2 errors');
    await expect(detail.locator('.trace-note')).toHaveCount(0);

    // Waterfall: spans under their parents in time order, an orphan as a second root.
    const spanRows = detail.locator('tr.span-row');
    await expect(spanRows).toHaveCount(6);
    expect(await spanRows.evaluateAll(els => els.map(el => el.dataset.depth))).toEqual(['0', '1', '1', '2', '2', '0']);
    expect(await spanRows.evaluateAll(els => els.map(el => el.querySelector('.span-open').textContent)))
      .toEqual(['POST /checkout', 'auth.verify', 'charge', 'stripe.charge', 'db.query', 'orphan.worker']);
    // Bars scaled from the trace start (100 ms); a negative duration keeps a visible bar.
    await expect(spanRow(detail, 'POST /checkout').locator('.span-bar')).toHaveAttribute('style', /left:0\.00%;width:100\.00%/);
    await expect(spanRow(detail, 'db.query').locator('.span-bar')).toHaveAttribute('style', /left:25\.00%;width:55\.00%/);
    await expect(spanRow(detail, 'charge').locator('.span-bar')).toHaveAttribute('style', /left:20\.00%;width:0\.00%/);
    expect(await spanRow(detail, 'charge').locator('.span-bar').evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(2);
    await expect(detail.locator('.span-tick').last()).toHaveText('100.0ms');
    // Errors are marked by text and pattern, not color alone; services show on each span.
    const errorRows = detail.locator('tr.span-row:has(.severity-tag.error)');
    await expect(errorRows).toHaveCount(2);
    await expect(errorRows.locator('.severity-tag.error')).toHaveText(['Error', 'Error']);
    expect(await errorRows.first().locator('.span-bar').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('repeating-linear-gradient');
    await expect(spanRow(detail, 'db.query').locator('.span-service')).toHaveText('payments');
    await expect(spanRow(detail, 'POST /checkout').locator('.span-service')).toHaveText('checkout');
    await expect(spanRow(detail, 'auth.verify').locator('td').nth(1)).toHaveText('0');
    await expect(spanRow(detail, 'charge').locator('td').nth(1)).toHaveText('\u22125.0ms');

    // Selecting a bar shows kind, status, attributes, events and the span JSON.
    await spanRow(detail, 'POST /checkout').locator('.span-open').focus();
    await page.keyboard.press('Space');
    const spanDetail = detail.locator('#span-detail');
    const spanAttributes = spanDetail.locator('td > .attr-list');
    await expect(spanDetail).toBeVisible();
    await expect(spanRow(detail, 'POST /checkout')).toHaveClass(/selected/);
    await expect(spanRow(detail, 'POST /checkout').locator('.span-open')).toBeFocused();
    await expect(spanRow(detail, 'POST /checkout').locator('.span-open')).toHaveAttribute('aria-expanded', 'true');
    await expect(spanDetail.locator('.span-facts')).toContainText('Kind SERVER');
    await expect(spanDetail.locator('.span-facts')).toContainText('Status OK');
    await expect(spanDetail.locator('.span-facts')).toContainText('Started +0');
    await expect(spanDetail.locator('.span-fact').first()).toHaveText('Kind SERVER');
    await expect(spanDetail.locator('.span-fact').last()).toHaveText('Service checkout');
    await expect(spanDetail.locator('.span-facts')).toContainText('Duration 100.0ms');
    await expect(spanDetail.locator('.span-facts')).toContainText('Service checkout');
    await expect(spanAttributes).toContainText('retry.count: 0');
    await expect(spanAttributes).toContainText('flag: false');
    await expect(spanAttributes).toContainText('tags: [beta, web]');
    await expect(spanDetail.locator('.span-events li')).toHaveCount(2);
    await expect(spanDetail.locator('.span-events')).toContainText('+40.0ms exception');
    await expect(spanDetail.locator('.span-events')).toContainText('exception.type: TimeoutError');
    expect(JSON.parse(await spanDetail.locator('pre').textContent())).toMatchObject({ name: 'POST /checkout', spanId: 'aa00000000000001', traceId: TRACE_A });

    // The orphan says its parent is not in the capture; an error span says why.
    await spanRow(detail, 'orphan.worker').locator('.span-open').click();
    await expect(spanDetail).toContainText('parent ffffffffffffffff');
    await expect(spanDetail).toContainText('(not in this capture)');
    await expect(spanDetail.locator('.span-facts')).toContainText('Kind CONSUMER');
    await spanRow(detail, 'stripe.charge').locator('.span-open').click();
    await expect(spanDetail.locator('.span-facts .severity-tag.error')).toHaveText('Error');
    await expect(spanDetail.locator('.span-facts')).toContainText('simulated error');
    await expect(spanRow(detail, 'POST /checkout')).not.toHaveClass(/selected/);
    // Clicking anywhere on a bar row selects it; the same row again closes the detail.
    await spanRow(detail, 'auth.verify').locator('.span-track').click();
    await expect(spanDetail.locator('.span-facts')).toContainText('Status Unset');
    await spanRow(detail, 'auth.verify').locator('.span-track').click();
    await expect(spanDetail).toHaveCount(0);

    // Collapse: the root's two children disappear behind its toggle, then return.
    const toggle = spanRow(detail, 'POST /checkout').locator('.span-toggle');
    await expect(toggle).toHaveAttribute('aria-label', 'Collapse 2 children of POST /checkout');
    await toggle.click();
    await expect(spanRows).toHaveCount(2);
    await expect(spanRow(detail, 'orphan.worker')).toBeVisible();
    await expect(spanRow(detail, 'auth.verify')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    await expect(spanRows).toHaveCount(6);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // Escape steps back to the list and focuses the row; the next Escape closes the pane.
    await page.keyboard.press('Escape');
    await expect(detail.locator('.trace-list')).toBeVisible();
    await expect(rows.nth(0).locator('.trace-open')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();

    // The pane's close control works from the trace view; an open trace is kept per job.
    await card.locator('.info').click();
    await expect(detail.locator('.trace-list')).toBeVisible();
    await rows.nth(0).locator('.trace-open').click();
    await expect(detail.locator('.trace-waterfall')).toBeVisible();
    await expect(back).toBeFocused();
    await detail.getByRole('button', { name: 'Close run detail' }).click();
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
    await card.locator('.info').click();
    await expect(detail.locator('.trace-waterfall')).toBeVisible();
    await expect(spanRows).toHaveCount(6);
    await back.click();
    await expect(detail.locator('.trace-list')).toBeVisible();
    await expect(rows.nth(0).locator('.trace-open')).toBeFocused();
    await rows.nth(1).locator('.trace-open').click();
    await expect(detail.locator('.trace-title')).toHaveText('GET /health');
    await expect(detail.locator('.span-service')).toHaveCount(0);
    await detail.getByRole('button', { name: 'Close run detail' }).click();
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
    expect(pageErrors).toEqual([]);
  });

  test('keeps the list and the waterfall readable in both themes on a phone', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const id = await importOtlp(page, ODD_OTLP);
    const { detail } = await openTracesTab(page, id);
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
    const list = detail.getByRole('region', { name: 'Traces' });
    const waterfall = detail.getByRole('region', { name: 'Spans in trace' });
    const desktop = page.viewportSize();

    for (const colorScheme of ['light', 'dark']) {
      await theme.selectOption(colorScheme);
      await expect(page.locator('html')).toHaveAttribute('data-wb-theme', colorScheme);
      await expect(detail.locator('tr.trace-row').first()).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(list.getByRole('columnheader', { name: 'Service' })).toBeHidden();
      await expect(list.getByRole('columnheader', { name: 'Started' })).toBeHidden();
      await expect(list.getByRole('columnheader', { name: 'Errors' })).toBeVisible();
      await expect(detail.locator('tr.trace-row').first().locator('.trace-name')).toBeVisible();
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

      await detail.locator('tr.trace-row').first().locator('.trace-open').click();
      await expect(waterfall).toBeVisible();
      await expect(waterfall.getByRole('columnheader', { name: 'Duration' })).toBeHidden();
      await expect(waterfall.locator('.span-service').first()).toBeHidden();
      await expect(spanRow(detail, 'POST /checkout').locator('.span-open')).toBeVisible();
      await expect(spanRow(detail, 'stripe.charge').locator('.severity-tag.error')).toBeVisible();
      expect(await waterfall.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await spanRow(detail, 'stripe.charge').locator('.span-open').click();
      await expect(detail.locator('#span-detail .span-facts')).toContainText('Status Error');
      expect(await waterfall.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      // The detail spans the two visible columns, so the timeline keeps its width.
      await expect(detail.locator('#span-detail > td')).toHaveAttribute('colspan', '2');
      const timelineWidth = await waterfall.getByRole('columnheader', { name: 'Timeline' }).evaluate(el => Math.round(el.getBoundingClientRect().width));
      expect(timelineWidth).toBeGreaterThan(100);
      await page.setViewportSize(desktop);
      await expect(detail.locator('#span-detail > td')).toHaveAttribute('colspan', '3');
      await expect(spanRow(detail, 'stripe.charge').locator('.span-open')).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(detail.locator('#span-detail > td')).toHaveAttribute('colspan', '2');
      await detail.getByRole('button', { name: /All traces/ }).click();
      await expect(detail.locator('tr.trace-row').first().locator('.trace-open')).toBeFocused();
      await page.setViewportSize(desktop);
      await expect(list.getByRole('columnheader', { name: 'Service' })).toBeVisible();
    }
    expect(pageErrors).toEqual([]);
  });

  test('opens a large trace with deeper levels collapsed and renders it quickly', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const started = await page.request.post('/api/runs', {
      data: {
        seed: 5, trace_count: 1, rate: 0, duration: 0, topology: 'branching', scenario: '',
        scenario_span_count: 0, span_count: 600, max_depth: 12, service_name: 'mock-service',
        output: 'file', format: 'json', insecure: true, endpoints: [], signals: { traces: true, logs: false, metrics: false }
      }
    });
    expect(started.ok()).toBeTruthy();
    const { id, span_count: spans } = await started.json();
    await expect.poll(async () => (await (await page.request.get(`/api/runs/${id}`)).json()).status, { timeout: 20000 }).toBe('completed');
    const total = (await (await page.request.get(`/api/runs/${id}`)).json()).span_count;
    expect(total).toBeGreaterThan(200);
    await page.reload();
    const { detail } = await openTracesTab(page, id);
    await expect(detail.locator('tr.trace-row')).toHaveCount(1);
    await expect(detail.locator('tr.trace-row td').nth(2)).toHaveText(String(total));
    expect(spans).toBe(0);

    // Opening the trace groups and lays out thousands of spans in well under a second.
    const traceId = await detail.locator('tr.trace-row').getAttribute('data-trace-id');
    const openMs = await page.evaluate((traceId) => {
      const content = document.getElementById('detail-content');
      lastDetailKey = '';
      const started = performance.now();
      openTrace(traceId);
      void content.offsetHeight;
      return performance.now() - started;
    }, traceId);
    expect(openMs).toBeLessThan(500);
    const spanRows = detail.locator('tr.span-row');
    expect(await spanRows.count()).toBeLessThan(total);
    await expect(spanRows.first()).toHaveAttribute('data-depth', '0');
    await expect(detail.locator('.trace-note')).toHaveText(`${total - await spanRows.count()} spans are collapsed under deeper levels; expand a span to see its children.`);
    await expect(detail.locator('.span-toggle[aria-expanded="false"]').first()).toBeVisible();
    // Deeper levels stay collapsed until asked for.
    expect(await spanRows.evaluateAll(els => els.every(el => Number(el.dataset.depth) <= 2))).toBe(true);
    const before = await spanRows.count();
    await detail.locator('.span-toggle[aria-expanded="false"]').first().click();
    expect(await spanRows.count()).toBeGreaterThan(before);
    // A small trace is fully expanded by default.
    const smallId = await importOtlp(page, ODD_OTLP);
    const { detail: smallDetail } = await openTracesTab(page, smallId);
    await smallDetail.locator('tr.trace-row').first().locator('.trace-open').click();
    await expect(smallDetail.locator('tr.span-row')).toHaveCount(6);
    await expect(smallDetail.locator('.trace-note')).toHaveCount(0);
    // Numeric columns size to their content; the Trace column gets the room.
    const widths = await smallDetail.locator('.trace-list th').evaluateAll(els => els.slice(2).map(el => Math.round(el.getBoundingClientRect().width)));
    for (const width of widths) expect(width).toBeLessThan(100);
    expect(pageErrors).toEqual([]);
  });

  test('keeps the person\u2019s place across view changes, resizes and a job leaving the list', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const desktop = page.viewportSize();
    // Status codes arrive as enum names; other encoders' numbers are understood too.
    expect(await page.evaluate(() => [spanStatusName({ code: 2 }), spanStatusName({ code: 'STATUS_CODE_OK' }), spanStatusName({ code: 0 }), spanStatusName(undefined), isSpanError({ status: { code: '2' } })]))
      .toEqual(['Error', 'OK', 'Unset', 'Unset', false]);
    const started = await page.request.post('/api/runs', {
      data: {
        seed: 11, trace_count: 40, rate: 0, duration: 0, topology: 'flat', scenario: 'microservice',
        scenario_span_count: 0, span_count: 12, max_depth: 5, service_name: 'mock-service',
        output: 'file', format: 'json', insecure: true, endpoints: [], signals: { traces: true, logs: true, metrics: false },
        log_config: { enabled: true, logs_per_span: 2, log_count: 5, severity_dist: { info: 60, warn: 25, error: 12, fatal: 3 }, body_template: '', attributes: [] }
      }
    });
    expect(started.ok()).toBeTruthy();
    const { id } = await started.json();
    await expect.poll(async () => (await (await page.request.get(`/api/runs/${id}`)).json()).status, { timeout: 20000 }).toBe('completed');
    await page.reload();
    const { card, detail } = await openTracesTab(page, id);
    const rows = detail.locator('tr.trace-row');
    await expect(rows).toHaveCount(40);

    // Opening from a scrolled list brings the way back into view; returning brings the row back.
    const row = rows.nth(30);
    await row.locator('.trace-open').focus();
    await page.keyboard.press('Enter');
    const back = detail.getByRole('button', { name: /All traces/ });
    await expect(back).toBeFocused();
    const inView = async (locator) => {
      const box = await locator.boundingBox();
      const viewport = page.viewportSize();
      return box.y >= 0 && box.y + box.height <= viewport.height;
    };
    expect(await inView(back)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(row.locator('.trace-open')).toBeFocused();
    expect(await inView(row)).toBe(true);

    // In-place re-renders keep focus on the control that caused them.
    await row.locator('.trace-open').click();
    const before = await detail.locator('tr.span-row').count();
    const toggle = detail.locator('tr.span-row[data-depth="0"] .span-toggle').first();
    await toggle.click();
    expect(await detail.locator('tr.span-row').count()).toBeLessThan(before);
    await expect(toggle).toBeFocused();

    // Crossing the phone breakpoint on the Logs tab keeps its expanded record and focus.
    await back.click();
    const logsTab = detail.locator('.detail-tab[data-tab="logs"]');
    await logsTab.click();
    const firstLog = detail.locator('tr.log-row[data-log-idx="0"] .log-body');
    await firstLog.click();
    await expect(detail.locator('#log-detail-0')).toHaveClass(/open/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => matchMedia('(max-width: 42rem)').matches)).toBe(true);
    await page.setViewportSize(desktop);
    await expect.poll(() => page.evaluate(() => matchMedia('(max-width: 42rem)').matches)).toBe(false);
    await expect(detail.locator('#log-detail-0')).toHaveClass(/open/);
    await expect(firstLog).toBeFocused();

    // A job that left the list with a trace open: Escape closes the pane instead of stalling.
    await logsTab.click();
    await detail.locator('.detail-tab[data-tab="traces"]').click();
    await rows.nth(1).locator('.trace-open').click();
    await expect(detail.locator('.trace-waterfall')).toBeVisible();
    await page.evaluate((id) => { delete runs[id]; lastDetailKey = ''; }, id);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test('notes when retention truncated the run, in the summary and beside the list', async ({ page }) => {
    await page.goto('/');
    const id = await importOtlp(page, ODD_OTLP);
    const { detail } = await openTracesTab(page, id);
    const summaryError = detail.locator('#detail-content > .error');
    await expect(summaryError).toHaveCount(0);
    // The API reports one dropped total across signals; render the detail with one.
    await page.evaluate((id) => {
      const r = runs[id];
      r.capture_truncated = true;
      r.capture_dropped = 1234;
      lastDetailKey = '';
      renderDetail(r);
    }, id);
    await expect(detail.locator('.trace-note')).toHaveText('Capture truncated: 1234 items were not retained, so these counts cover the retained spans only.');
    await expect(summaryError).toContainText('Capture truncated: 1234 items not retained');
    await expect(detail.locator('tr.trace-row')).toHaveCount(2);
  });
});
