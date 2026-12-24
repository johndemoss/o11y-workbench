const { test, expect } = require('@playwright/test');

test.use({ locale: 'en-US' });

// The Prototyper's run selector lists runs on load but must not download a run's retained
// payload (GET /api/runs/{id}, potentially megabytes) until Execute needs it. A run's detail
// request is only acceptable as part of an Execute.

async function generateRun(request) {
  const response = await request.post('/api/runs', {
    data: {
      seed: 42, output: 'file', format: 'json', signals: { traces: true }, scenario: 'monolith',
      trace_count: 2, span_count: 6, rate: 0, duration: 10, max_depth: 3, topology: 'flat',
    },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${id}`)).json()).status).toBe('completed');
  return id;
}

function detailRequests(page) {
  const paths = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    const isDetail = request.method() === 'GET' && /^\/api\/runs\/[^/]+$/.test(pathname);
    if (isDetail) paths.push(pathname);
  });
  return paths;
}

test('the run selector downloads a run payload only when Execute needs it', async ({ page, request }) => {
  const runId = await generateRun(request);
  const details = detailRequests(page);
  const views = page.getByRole('navigation', { name: 'Pipeline views' });
  const tab = (name) => views.getByRole('button', { name, exact: true });
  const runOption = (combobox) => combobox.locator(`option[value="${runId}"]`);
  const run = page.getByRole('combobox', { name: 'Run', exact: true });

  await page.goto('/pipeline/');
  await tab('Quick').click();
  await expect(runOption(run)).toHaveCount(1);
  await page.getByRole('radio', { name: 'logs', exact: true }).click();
  await run.selectOption(runId);
  expect(details, 'load, tab and selection changes fetch no payload').toEqual([]);

  await tab('Graph').click();
  // The Graph lanes start empty and an empty lane has nothing to execute, so give the Traces
  // lane a transform; the Execute on the second Graph visit then reports this run.
  await page.getByRole('button', { name: /Favorites/ }).click();
  await page.getByRole('group', { name: 'Set environment attribute library entry' }).getByRole('button', { name: 'Add' }).click();
  await page.getByRole('button', { name: 'Expand', exact: true }).click();
  // The inline Execute & Results bar mounts the Graph's run selector (the only one on this tab).
  await expect(runOption(run)).toHaveCount(1);
  await run.selectOption(runId);
  await tab('Pipeline').click();
  await expect(runOption(run)).toHaveCount(1);
  await run.selectOption(runId);
  expect(details, 'Graph and Pipeline tabs fetch no payload either').toEqual([]);

  await tab('Quick').click();
  await page.getByRole('radio', { name: 'traces', exact: true }).click();
  await run.selectOption(runId);
  await page.locator('#statements').fill('set(attributes["lazy"], "yes")');
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  await expect(page.locator('.results-view')).toContainText(runId);
  await expect(page.locator('.results-view')).toContainText(/evidence current/i);
  await expect.poll(() => details.length, 'Execute on Quick fetches the payload once').toBe(1);
  expect(details).toEqual([`/api/runs/${runId}`]);

  await tab('Graph').click();
  const expand = page.getByRole('button', { name: 'Expand', exact: true });
  if (await expand.count()) await expand.click();
  await run.selectOption(runId);
  const graphExecuted = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/ottl/pipeline/execute' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  await graphExecuted;
  await expect(page.locator('.results-view')).toContainText(runId);
  await expect.poll(() => details.length, 'Execute on Graph fetches the payload once more').toBe(2);
  expect(details).toEqual([`/api/runs/${runId}`, `/api/runs/${runId}`]);
});

test('changing runs shows the dropped total and the right retention budget', async ({ page }) => {
  await page.route('**/api/runs', (route) => route.fulfill({ json: [
    { id: 'run-generated', status: 'completed', span_count: 12, capture_truncated: true, capture_dropped: 1234, capture_limit_bytes: 12582912 },
    { id: 'run-tap', status: 'completed', span_count: 6, source: 'remotetap', capture_truncated: true, capture_dropped: 1, capture_limit_bytes: 8388608 },
    { id: 'run-complete', status: 'completed', span_count: 2, capture_truncated: false, capture_dropped: 0, capture_limit_bytes: 12582912 },
  ] }));
  await page.goto('/pipeline/');
  await page.getByRole('navigation', { name: 'Pipeline views' }).getByRole('button', { name: 'Quick', exact: true }).click();
  const run = page.getByRole('combobox', { name: 'Run', exact: true });
  const warning = page.getByRole('status').filter({ hasText: 'Capture truncated' });

  await expect(run).toHaveValue('run-generated');
  await expect(warning).toContainText('1,234 items not retained');
  await expect(warning).toContainText('12,582,912 bytes total across separate signal limits');

  await run.selectOption('run-tap');
  await expect(warning).toContainText('1 item not retained');
  await expect(warning).toContainText('8,388,608 bytes shared across signals');
  await expect(warning).toContainText('retained capture only');

  await run.selectOption('run-complete');
  await expect(warning).toHaveCount(0);
});
