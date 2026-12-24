const { test, expect } = require('@playwright/test');

test.use({ locale: 'en-US' });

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

async function importOtlp(page, payload, beforeReload) {
  const response = await page.request.post('/api/runs/import', { data: payload });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await beforeReload?.(id);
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
    // Errors are marked by text and a solid red bar, not color alone; services show on each span.
    const errorRows = detail.locator('tr.span-row:has(.severity-tag.error)');
    await expect(errorRows).toHaveCount(2);
    await expect(errorRows.locator('.severity-tag.error')).toHaveText(['Error', 'Error']);
    expect(await errorRows.first().locator('.span-bar').evaluate(el => getComputedStyle(el).backgroundImage)).toBe('none');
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
    // The indicator is a minus when open and a plus when closed, never an arrow.
    await expect(toggle).toHaveText('\u2212');
    await toggle.click();
    await expect(spanRows).toHaveCount(2);
    await expect(spanRow(detail, 'orphan.worker')).toBeVisible();
    await expect(spanRow(detail, 'auth.verify')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('+');
    await expect(toggle).toHaveAttribute('aria-label', 'Expand 2 children of POST /checkout');
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    await expect(spanRows).toHaveCount(6);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toHaveText('\u2212');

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

  test('colors bars by nesting depth with a legend, and error bars red with their tag', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const id = await importOtlp(page, ODD_OTLP);
    const { detail } = await openTracesTab(page, id);
    await detail.locator('tr.trace-row').first().locator('.trace-open').click();
    const waterfall = detail.getByRole('region', { name: 'Spans in trace' });
    await expect(waterfall).toBeVisible();
    const barColor = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });

    for (const colorScheme of ['light', 'dark']) {
      await theme.selectOption(colorScheme);
      await expect(page.locator('html')).toHaveAttribute('data-wb-theme', colorScheme);
      // One palette entry per depth: the classes cycle by depth and the colors differ.
      const bars = waterfall.locator('tr.span-row:not(:has(.severity-tag.error)) .span-bar');
      expect(await bars.evaluateAll(els => els.map(el => el.className))).toEqual(['span-bar depth-0', 'span-bar depth-1', 'span-bar depth-2', 'span-bar depth-0']);
      const depthColors = [await barColor(spanRow(detail, 'orphan.worker').locator('.span-bar')), await barColor(spanRow(detail, 'auth.verify').locator('.span-bar')), await barColor(spanRow(detail, 'db.query').locator('.span-bar'))];
      expect(new Set(depthColors).size).toBe(3);
      // Error bars are solid red, all the same, and unlike every depth color; the tag stays.
      const errorBars = waterfall.locator('tr.span-row:has(.severity-tag.error) .span-bar');
      expect(await errorBars.evaluateAll(els => els.every(el => el.classList.contains('error')))).toBe(true);
      const errorColors = await errorBars.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
      expect(new Set(errorColors).size).toBe(1);
      expect(depthColors).not.toContain(errorColors[0]);
      expect(await errorBars.first().evaluate(el => getComputedStyle(el).backgroundImage)).toBe('none');
      // An error bar is no taller than the others and sits at the same place in its track: the
      // error-message box rule (padding, margin) must not reach the spans that reuse the name.
      const boxes = await waterfall.locator('tr.span-row .span-bar').evaluateAll(els => els.map(el => {
        const bar = el.getBoundingClientRect();
        const track = el.closest('.span-track').getBoundingClientRect();
        const style = getComputedStyle(el);
        return [bar.height, bar.top - track.top, style.padding, style.marginTop].join('/');
      }));
      expect(new Set(boxes).size).toBe(1);
      await expect(waterfall.locator('tr.span-row:has(.severity-tag.error) .severity-tag.error')).toHaveText(['Error', 'Error']);
      // The legend names each depth with its swatch and the error color with its word.
      const legend = detail.locator('.trace-legend');
      await expect(legend).toHaveAttribute('aria-label', 'Bar colors');
      await expect(legend.locator('.trace-legend-item')).toHaveText(['0', '1', '2', 'Error']);
      const swatches = legend.locator('.span-swatch');
      expect(await swatches.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor))).toEqual([...depthColors, errorColors[0]]);
      // The legend's swatches share one box, the error swatch included.
      expect(new Set(await swatches.evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); }))).size).toBe(1);
      // Service stays text beside the name.
      await expect(spanRow(detail, 'db.query').locator('.span-service')).toHaveText('payments');
    }
    // A trace with one level and no errors has nothing to tell apart, so no legend; its controls remain.
    await detail.getByRole('button', { name: /All traces/ }).click();
    await detail.locator('tr.trace-row').nth(1).locator('.trace-open').click();
    await expect(detail.locator('.trace-legend')).toHaveCount(0);
    await expect(detail.getByRole('button', { name: 'Expand all' })).toBeVisible();
    await expect(detail.locator('.span-subtree')).toHaveCount(0);
    await expect(detail.locator('button.span-toggle')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('keeps the whole-tree actions safe on a trace with a parent loop', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    // Imported OTLP can name a parent loop: loop.a and loop.b parent each other, so both
    // show as roots that still list each other as children. top has a grandchild.
    const id = await importOtlp(page, {
      resourceSpans: [{
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'loop' } }] },
        scopeSpans: [{ scope: { name: 'loop' }, spans: [
          { traceId: TRACE_A, spanId: 'cc00000000000001', parentSpanId: 'cc00000000000002', name: 'loop.a', startTimeUnixNano: '1710000000000000000', endTimeUnixNano: '1710000000100000000' },
          { traceId: TRACE_A, spanId: 'cc00000000000002', parentSpanId: 'cc00000000000001', name: 'loop.b', startTimeUnixNano: '1710000000010000000', endTimeUnixNano: '1710000000090000000' },
          { traceId: TRACE_A, spanId: 'cc00000000000003', name: 'top', startTimeUnixNano: '1710000000000000000', endTimeUnixNano: '1710000000200000000' },
          { traceId: TRACE_A, spanId: 'cc00000000000004', parentSpanId: 'cc00000000000003', name: 'top.child', startTimeUnixNano: '1710000000010000000', endTimeUnixNano: '1710000000020000000' },
          { traceId: TRACE_A, spanId: 'cc00000000000005', parentSpanId: 'cc00000000000004', name: 'top.grandchild', startTimeUnixNano: '1710000000015000000', endTimeUnixNano: '1710000000020000000' }
        ] }]
      }]
    });
    const { detail } = await openTracesTab(page, id);
    await detail.locator('tr.trace-row').first().locator('.trace-open').click();
    const spanRows = detail.locator('tr.span-row');
    await expect(spanRows).toHaveCount(5);
    expect(await spanRows.evaluateAll(els => els.map(el => el.querySelector('.span-open').textContent)))
      .toEqual(['top', 'top.child', 'top.grandchild', 'loop.a', 'loop.b']);
    // Only top has a branch deeper than one level: the loop's back edge counts for nothing, and never as NaN.
    await expect(detail.locator('.span-subtree')).toHaveCount(1);
    await expect(detail.locator('.span-subtree')).toHaveAttribute('aria-label', 'Collapse subtree of top (2 spans)');
    expect(await detail.locator('[aria-label]').evaluateAll(els => els.some(el => /NaN/.test(el.getAttribute('aria-label'))))).toBe(false);
    // Both whole-trace actions finish; loop.b hangs under loop.a once loop.a is closed, as before.
    await detail.getByRole('button', { name: 'Collapse all' }).click();
    await expect(spanRows).toHaveCount(2);
    await expect(spanRow(detail, 'loop.a').locator('.span-toggle')).toHaveText('+');
    await detail.getByRole('button', { name: 'Expand all' }).click();
    await expect(spanRows).toHaveCount(5);
    await spanRow(detail, 'loop.a').locator('.span-toggle').click();
    await expect(spanRows).toHaveCount(4);
    await expect(spanRow(detail, 'loop.b')).toHaveCount(0);
    await spanRow(detail, 'loop.a').locator('.span-toggle').click();
    await expect(spanRows).toHaveCount(5);
    await detail.getByRole('button', { name: /All traces/ }).click();
    await detail.locator('tr.trace-row').first().locator('.trace-open').click();
    await spanRow(detail, 'top').locator('.span-subtree').press('Enter');
    await expect(spanRows).toHaveCount(3);
    expect(pageErrors).toEqual([]);
  });

  test('gives every parent a plus or minus, and a branch deeper than one level a whole-subtree control', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    const id = await importOtlp(page, ODD_OTLP);
    const { detail } = await openTracesTab(page, id);
    await detail.locator('tr.trace-row').first().locator('.trace-open').click();
    const spanRows = detail.locator('tr.span-row');
    await expect(spanRows).toHaveCount(6);
    // Only the root has grandchildren; charge's children are leaves, so it has the toggle alone.
    const subtree = detail.locator('.span-subtree');
    await expect(subtree).toHaveCount(1);
    await expect(spanRow(detail, 'POST /checkout').locator('.span-subtree')).toHaveCount(1);
    await expect(spanRow(detail, 'charge').locator('.span-toggle')).toHaveText('\u2212');
    await expect(spanRow(detail, 'charge').locator('.span-subtree')).toHaveCount(0);
    await expect(spanRow(detail, 'auth.verify').locator('button.span-toggle')).toHaveCount(0);
    const root = spanRow(detail, 'POST /checkout').locator('.span-subtree');
    await expect(root).toHaveText('\u2212 subtree');
    await expect(root).toHaveAttribute('aria-expanded', 'true');
    await expect(root).toHaveAttribute('aria-label', 'Collapse subtree of POST /checkout (4 spans)');

    // Keyboard only: Enter on the control closes the whole branch, keeps focus and shows it.
    await root.focus();
    await page.keyboard.press('Enter');
    await expect(spanRows).toHaveCount(2);
    await expect(spanRow(detail, 'charge')).toHaveCount(0);
    await expect(root).toBeFocused();
    await expect(root).toHaveText('+ subtree');
    await expect(root).toHaveAttribute('aria-expanded', 'false');
    await expect(root).toHaveAttribute('aria-label', 'Expand subtree of POST /checkout (4 spans)');
    expect(await root.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
    // Selecting a span by clicking its row does not fire the controls beside the name.
    await expect(spanRow(detail, 'POST /checkout')).not.toHaveClass(/selected/);
    await page.keyboard.press('Space');
    await expect(spanRows).toHaveCount(6);
    await expect(root).toHaveText('\u2212 subtree');
    await expect(root).toBeFocused();
    // After the root's own toggle closes it, both controls read as expandable and the subtree control opens all.
    const toggle = spanRow(detail, 'POST /checkout').locator('.span-toggle');
    await toggle.click();
    await expect(spanRows).toHaveCount(2);
    await expect(root).toHaveText('+ subtree');
    await root.click();
    await expect(spanRows).toHaveCount(6);
    await expect(root).toBeFocused();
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
      // The legend and the whole-trace controls wrap above the bars without widening them.
      await expect(detail.locator('.trace-legend')).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Expand all' })).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Collapse all' })).toBeVisible();
      await expect(spanRow(detail, 'POST /checkout').locator('.span-subtree')).toBeVisible();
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

  test('opens a large trace with deeper levels collapsed and expands it all quickly', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    // One trace of about 2800 spans, nine levels deep, like the retained large fixture.
    const started = await page.request.post('/api/runs', {
      data: {
        seed: 5, trace_count: 1, rate: 0, duration: 0, topology: 'branching', scenario: '',
        scenario_span_count: 0, span_count: 2800, max_depth: 12, service_name: 'mock-service',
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
    await expect(detail.locator('.trace-note')).toHaveText(`${total - await spanRows.count()} of ${total} spans are collapsed. Expand a span to see its children, or use Expand all.`);
    await expect(detail.locator('.span-toggle[aria-expanded="false"]').first()).toBeVisible();
    // Deeper levels stay collapsed until asked for; the legend covers the whole palette and says it cycles.
    expect(await spanRows.evaluateAll(els => els.every(el => Number(el.dataset.depth) <= 2))).toBe(true);
    await expect(detail.locator('.trace-legend-item')).toHaveText(['0', '1', '2', '3', '4', '5']);
    await expect(detail.locator('.trace-legend-note')).toHaveText('colors repeat for deeper levels');
    const before = await spanRows.count();
    await detail.locator('.span-toggle[aria-expanded="false"]').first().click();
    expect(await spanRows.count()).toBeGreaterThan(before);

    // Collapse all leaves the root alone; Expand all shows every span, with no hidden limit, in well under a second.
    const expandAll = detail.getByRole('button', { name: 'Expand all' });
    const collapseAll = detail.getByRole('button', { name: 'Collapse all' });
    await collapseAll.focus();
    await page.keyboard.press('Enter');
    await expect(spanRows).toHaveCount(1);
    await expect(collapseAll).toBeFocused();
    await expect(spanRows.first().locator('.span-toggle')).toHaveText('+');
    await expect(spanRows.first().locator('.span-toggle')).toHaveAttribute('aria-label', /^Expand \d+ children of /);
    await expect(spanRows.first().locator('.span-subtree')).toHaveText('+ subtree');
    await expect(spanRows.first().locator('.span-subtree')).toHaveAttribute('aria-label', `Expand subtree of ${await spanRows.first().locator('.span-open').textContent()} (${total - 1} spans)`);
    await expect(detail.locator('.trace-note')).toHaveText(`${total - 1} of ${total} spans are collapsed. Expand a span to see its children, or use Expand all.`);
    // Expand all is fired in the page so the time covers its own handler and the re-render's layout.
    await expandAll.focus();
    const expandMs = await page.evaluate(() => {
      const content = document.getElementById('detail-content');
      const button = document.activeElement;
      const started = performance.now();
      button.click();
      void content.offsetHeight;
      return performance.now() - started;
    });
    expect(expandMs).toBeLessThan(1000);
    await expect(spanRows).toHaveCount(total);
    await expect(expandAll).toBeFocused();
    await expect(detail.locator('.trace-note')).toHaveCount(0);
    // Past the palette the colors cycle: depth 6 shares depth 0's class.
    await expect(detail.locator('tr.span-row[data-depth="6"] .span-bar').first()).toHaveClass(/depth-0/);
    await expect(detail.locator('tr.span-row[data-depth="7"] .span-bar').first()).toHaveClass(/depth-1/);
    // A whole branch closes from its own control and reopens.
    const branch = detail.locator('tr.span-row[data-depth="3"] .span-subtree').first();
    const branchLabel = await branch.getAttribute('aria-label');
    const hidden = Number(branchLabel.match(/\((\d+) spans?\)/)[1]);
    await branch.press('Enter');
    await expect(spanRows).toHaveCount(total - hidden);
    await expect(branch).toBeFocused();
    await expect(branch).toHaveText('+ subtree');
    await page.keyboard.press('Enter');
    await expect(spanRows).toHaveCount(total);
    await collapseAll.click();
    await expect(spanRows).toHaveCount(1);
    // The root's own toggle opens one level; its subtree control then opens the rest.
    await spanRows.first().locator('.span-toggle').press('Enter');
    expect(await spanRows.count()).toBeGreaterThan(1);
    expect(await spanRows.count()).toBeLessThan(total);
    await spanRows.first().locator('.span-subtree').press('Enter');
    await expect(spanRows).toHaveCount(total);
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

  for (const capture of [
    { name: 'generated', source: '', dropped: 1234, items: '1,234 items', bytes: 12582912, budget: '12,582,912 bytes total across separate signal limits' },
    { name: 'Remote TAP', source: 'remotetap', dropped: 1, items: '1 item', bytes: 8388608, budget: '8,388,608 bytes shared across signals' },
  ]) {
    test(`shows the dropped count and retention budget for a truncated ${capture.name} capture`, async ({ page }) => {
      await page.goto('/');
      const id = await importOtlp(page, ODD_OTLP, (runId) => page.route(
        (url) => url.pathname === '/api/runs' || url.pathname === `/api/runs/${runId}`,
        async (route) => {
          const response = await route.fetch();
          const payload = await response.json();
          const withRetention = (run) => run.id !== runId ? run : {
            ...run,
            source: capture.source,
            output: capture.source === 'remotetap' ? '' : 'file',
            capture_truncated: true,
            capture_dropped: capture.dropped,
            capture_limit_bytes: capture.bytes,
          };
          const json = payload.runs
            ? { ...payload, runs: payload.runs.map(withRetention) }
            : withRetention(payload);
          await route.fulfill({ response, json });
        },
      ));
      const { detail } = await openTracesTab(page, id);
      const summary = detail.locator('#detail-content > .error');
      await expect(summary).toContainText(`${capture.items} not retained`);
      await expect(summary).toContainText(capture.budget);
      await expect(summary).toContainText('retained capture only');
      await expect(detail.locator('.trace-note')).toContainText(`${capture.items} not retained`);
      await expect(detail.locator('tr.trace-row')).toHaveCount(2);
    });
  }
});
