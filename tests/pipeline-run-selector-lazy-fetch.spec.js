const { test, expect } = require('@playwright/test');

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
