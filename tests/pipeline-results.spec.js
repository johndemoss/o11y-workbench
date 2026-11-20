const { test, expect } = require('@playwright/test');

const checkoutPipeline = `receivers:
  otlp:
    protocols:
      grpc: {}
processors:
  transform/rename_checkout:
    error_mode: propagate
    trace_statements:
      - context: span
        statements:
          - set(name, "checkout.verified") where name == "POST /checkout"
  filter/drop_cart_load:
    error_mode: propagate
    traces:
      span:
        - name == "cart.load"
exporters:
  debug: {}
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [transform/rename_checkout, filter/drop_cart_load]
      exporters: [debug]
`;

async function generateTraceRun(request) {
  const response = await request.post('/api/runs', {
    data: {
      seed: 42, output: 'file', format: 'json', signals: { traces: true }, scenario: 'monolith',
      trace_count: 1, span_count: 5, rate: 0, duration: 10, max_depth: 5, topology: 'flat',
    },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await expect.poll(async () => {
    const run = await request.get(`/api/runs/${id}`);
    return (await run.json()).status;
  }).toBe('completed');
  return id;
}

test('Pipeline evidence stays tied to the executed capture when input selection changes', async ({ page, request }) => {
  const runId = await generateTraceRun(request);
  const otherRunId = await generateTraceRun(request);
  await page.goto('/pipeline/');
  await page.getByRole('button', { name: 'Import YAML', exact: true }).click();
  const importConfig = page.locator('.config-import');
  await importConfig.locator('textarea').fill(checkoutPipeline);
  await importConfig.locator('.import-btn').click();
  await expect(importConfig).toBeHidden();
  const fillViewport = page.getByRole('button', { name: 'Fill viewport' });
  await fillViewport.click();

  const workspace = page.getByRole('dialog', { name: 'Execute and results workspace' });
  const run = workspace.getByRole('combobox', { name: 'Run', exact: true });
  await run.selectOption(runId);
  await workspace.getByRole('button', { name: 'Execute', exact: true }).click();

  const results = workspace.locator('.results-view');
  await expect(results).toContainText(runId);
  await expect(results.locator('#freshness')).toContainText(/current/i);
  const bottomGap = await results.evaluate((el) => el.closest('.results').getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
  expect(bottomGap).toBeCloseTo(24, 0);
  const stage1 = results.locator('#records-panel');
  const disclosure = stage1.locator('.diff-toggle');
  await disclosure.press('Enter');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(stage1.locator('.diff-changes').filter({ hasText: 'checkout.verified' })).toContainText('POST /checkout');

  await results.getByRole('button', { name: /filter\/drop_cart_load/ }).click();
  await disclosure.press('Enter');
  await expect(stage1.locator('.diff-item').filter({ hasText: 'cart.load' })).toContainText(/removed/i);

  await results.getByRole('tab', { name: 'Per-record changes' }).press('ArrowRight');
  const payloadTab = results.getByRole('tab', { name: 'Full-payload diff' });
  await expect(payloadTab).toBeFocused();
  await results.locator('#diff-scope').selectOption('pipeline');
  const diff = results.locator('#payload-panel pre');
  await expect(diff.locator('.diff-removed').filter({ hasText: 'POST /checkout' })).toBeVisible();
  await expect(diff.locator('.diff-added').filter({ hasText: 'checkout.verified' })).toBeVisible();

  await results.getByRole('tab', { name: 'Final result' }).click();
  const output = results.locator('#final-panel pre');
  await expect(output).toContainText('checkout.verified');
  await expect(output).not.toContainText('cart.load');

  await run.selectOption(otherRunId);
  await expect(results.locator('#freshness')).toContainText(/out of date/i);
  await expect(results).toContainText(runId);
  await expect(results).not.toContainText(otherRunId);
  await expect(output).toContainText('checkout.verified');

  await page.keyboard.press('Escape');
  await expect(workspace).toBeHidden();
  await expect(fillViewport).toBeFocused();
});
