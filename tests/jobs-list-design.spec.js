const { test, expect } = require('@playwright/test');

// The Jobs list uses the workbench design system: the drawer's chip, field and button, the
// specimen's capture-context row for each job, and a layout that holds up on a phone.

const themes = [
  { label: 'Light', option: 'light' },
  { label: 'Tokyo Night', option: 'dark' },
];

const DIALOG = '#config-section';
const TARGET_MIN = 44;
// A word that wraps in the middle spans two lines; a whole word spans about one line of text.
const ONE_LINE = 1.5;

const RUN = (over) => ({
  seed: 11,
  trace_count: 5,
  rate: 0,
  duration: 0,
  topology: 'branching',
  scenario: '3-tier-web-app',
  scenario_span_count: 0,
  span_count: 24,
  max_depth: 6,
  service_name: 'mock-service',
  output: 'file',
  format: 'json',
  insecure: true,
  endpoints: [],
  signals: { traces: true, logs: false, metrics: false },
  ...over,
});

// Resolve a custom property to the colour the browser actually paints with it.
function token(page, name) {
  return page.evaluate(name => {
    const probe = document.createElement('i');
    probe.style.cssText = `background: var(${name}); outline: 1px solid var(${name})`;
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  }, name);
}

async function startJob(request, over) {
  const response = await request.post('/api/runs', { data: RUN(over) });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).id;
}

// A running, a paused and a completed job, so every Jobs control is on the page.
async function seedJobs(request) {
  const running = await startJob(request, { trace_count: 0, rate: 1, signals: { traces: true, logs: true, metrics: true } });
  const paused = await startJob(request, { trace_count: 0, rate: 1, seed: 12 });
  const completed = await startJob(request, { seed: 13 });
  expect((await request.post(`/api/runs/${paused}/pause`)).ok()).toBeTruthy();
  await expect.poll(async () => (await (await request.get(`/api/runs/${completed}`)).json()).status).toBe('completed');
  return { running, paused, completed };
}

async function stopJobs(request, ids) {
  await Promise.all(ids.map(id => request.post(`/api/runs/${id}/stop`)));
}

async function box(page, selector) {
  return page.locator(selector).evaluate(el => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
}

async function openDrawer(page) {
  await page.locator('#open-generator-btn').click();
  await expect(page.locator(DIALOG)).toBeVisible();
  await page.locator(DIALOG).evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.finish()));
  await page.mouse.move(4, 4);
}

// Per card: words of the id and hint lines that wrap in the middle, whether the id is one
// line, and whether the card's content overflows it.
async function inspectCards(page) {
  return page.locator('.run-card').evaluateAll((cards, ONE_LINE) => cards.map(card => {
    const lineHeight = el => parseFloat(getComputedStyle(el).lineHeight);
    const problems = [];
    for (const selector of ['.id', '.meta']) {
      const el = card.querySelector(selector);
      if (!el) continue;
      const limit = lineHeight(el) * ONE_LINE;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          if (range.getBoundingClientRect().height > limit) problems.push(match[0]);
        }
      }
    }
    const id = card.querySelector('.id');
    return {
      id: card.dataset.runId,
      problems,
      idIsOneLine: !!id && id.getBoundingClientRect().height <= lineHeight(id) * ONE_LINE,
      overflows: card.scrollWidth > card.clientWidth,
    };
  }), ONE_LINE);
}

test.describe('Jobs list on the design system', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  });

  for (const { label, option } of themes) {
    test(`the signal filter is the drawer's chip control in ${label}`, async ({ page }) => {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await openDrawer(page);
      for (const signal of ['traces', 'logs', 'metrics']) {
        const drawerChip = await page.locator(`#signal-type input[value="${signal}"]`).evaluate(input => {
          input.checked = true;
          const cs = getComputedStyle(input.closest('label'));
          return { minHeight: cs.minHeight, borderRadius: cs.borderRadius };
        });
        const filterChip = await page.locator(`#run-filter-signals label:has(input[value="${signal}"]:checked)`).evaluate(el => {
          const cs = getComputedStyle(el);
          return { minHeight: cs.minHeight, borderRadius: cs.borderRadius };
        });
        expect(parseFloat(drawerChip.minHeight), `drawer ${signal} chip`).toBeGreaterThanOrEqual(TARGET_MIN);
        expect(filterChip, `filter ${signal} chip`).toEqual(drawerChip);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator(DIALOG)).not.toBeVisible();
    });
  }

  test('a running, a paused and a completed job stay readable on a phone', async ({ page, request }) => {
    const jobs = await seedJobs(request);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/');
      const running = page.locator(`.run-card[data-run-id="${jobs.running}"]`);
      await expect(running).toBeVisible();
      await expect(page.locator(`.run-card[data-run-id="${jobs.paused}"]`)).toBeVisible();
      await expect(page.locator(`.run-card.completed[data-run-id="${jobs.completed}"]`)).toBeVisible();
      const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(width.scroll).toBeLessThanOrEqual(width.client);
      const cards = await inspectCards(page);
      expect(cards.length).toBeGreaterThanOrEqual(3);
      for (const card of cards) {
        expect(card.overflows, `${card.id} overflows`).toBe(false);
      }
      // The fixture jobs' names and hints are short enough to stay whole; a longer token may
      // still break at a hyphen or, as a last resort, anywhere rather than overflow.
      for (const id of Object.values(jobs)) {
        const card = cards.find(card => card.id === id);
        expect(card, `${id} in the list`).toBeTruthy();
        expect(card.problems, `${id} wraps a word`).toEqual([]);
        expect(card.idIsOneLine, `${id} id on one line`).toBe(true);
      }
      // The job's name leads the card, with one chip per selected signal after it.
      await expect(running.locator('.id .run-id')).toHaveText(jobs.running);
      await expect(running.locator('.id')).toContainText('3-tier-web-app');
      await expect(running.locator('.signal-badge')).toHaveText(['Traces', 'Logs', 'Metrics']);
      await expect(running.locator('.meta')).toContainText('running');
    } finally {
      await stopJobs(request, [jobs.running, jobs.paused]);
    }
  });

  test('every Jobs control is a 44px target', async ({ page, request }) => {
    const jobs = await seedJobs(request);
    try {
      await page.goto('/');
      const running = page.locator(`.run-card[data-run-id="${jobs.running}"]`);
      await expect(running).toBeVisible();
      const controls = [
        '#run-filter-signals .pill-all',
        '#run-filter-signals label:has(input[value="traces"])',
        '#run-filter-signals label:has(input[value="logs"])',
        '#run-filter-signals label:has(input[value="metrics"])',
        '#filter-search',
        '#pause-all-btn',
        '#resume-all-btn',
        '#stop-all-btn',
        `.run-card[data-run-id="${jobs.running}"] [data-run-action="pause"]`,
        `.run-card[data-run-id="${jobs.paused}"] [data-run-action="resume"]`,
        `.run-card[data-run-id="${jobs.running}"] [data-run-action="stop"]`,
        `.run-card[data-run-id="${jobs.paused}"] [data-run-action="stop"]`,
      ];
      for (const selector of controls) {
        const { width, height } = await box(page, selector);
        expect(width, `${selector} width`).toBeGreaterThanOrEqual(TARGET_MIN);
        expect(height, `${selector} height`).toBeGreaterThanOrEqual(TARGET_MIN);
      }
      // Per-job actions keep their names; a finished job offers none.
      await expect(running.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      await expect(running.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
      await expect(page.locator(`.run-card.completed[data-run-id="${jobs.completed}"]`).getByRole('button')).toHaveCount(0);
    } finally {
      await stopJobs(request, [jobs.running, jobs.paused]);
    }
  });

  test('the filter chips, search, job controls and bulk buttons work from the keyboard', async ({ page, request }) => {
    const jobs = await seedJobs(request);
    const status = async id => (await (await request.get(`/api/runs/${id}`)).json()).status;
    try {
      await page.goto('/');
      const running = page.locator(`.run-card[data-run-id="${jobs.running}"]`);
      await expect(running).toBeVisible();

      // A chip is a label around a hidden checkbox: Tab reaches it with a ring, and Space keeps
      // only that signal, so the traces-only jobs leave the list.
      const logs = page.locator('#run-filter-signals input[value="logs"]');
      await page.locator('#run-filter-signals .pill-all').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(logs).toBeFocused();
      expect(await page.locator('#run-filter-signals label:has(input[value="logs"])').evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
      await page.keyboard.press('Space');
      await expect(logs).toBeChecked();
      await expect(page.locator('#run-filter-signals input[value="traces"]')).not.toBeChecked();
      await expect(page.locator(`.run-card[data-run-id="${jobs.paused}"]`)).toHaveCount(0);
      await expect(running).toBeVisible();

      // All brings every signal back; from there Tab reaches the search, which narrows by typed text.
      const all = page.locator('#run-filter-signals .pill-all');
      await all.focus();
      await page.keyboard.press('Space');
      await expect(page.locator(`.run-card[data-run-id="${jobs.paused}"]`)).toBeVisible();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      const search = page.locator('#filter-search');
      await expect(search).toBeFocused();
      await page.keyboard.type(jobs.running);
      await expect(page.locator('.run-card')).toHaveCount(1);

      // Tab reaches the job's card, then its Pause; Enter pauses it and focus stays on its card.
      // The list learns a status on its next poll, so wait for the card to show it.
      const pause = running.getByRole('button', { name: 'Pause', exact: true });
      await expect(pause).toBeVisible({ timeout: 10000 });
      await page.keyboard.press('Tab');
      await expect(running).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(pause).toBeFocused();
      expect(await pause.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
      await page.keyboard.press('Enter');
      await expect.poll(() => status(jobs.running), { timeout: 10000 }).toBe('paused');
      await expect(running).toBeFocused();
      await page.keyboard.press('Tab');
      const resume = running.getByRole('button', { name: 'Resume', exact: true });
      await expect(resume).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(() => status(jobs.running), { timeout: 10000 }).toBe('running');

      // Pause all sits two Tabs after Generate telemetry and pauses every job the list shows as
      // running; wait for this job's card to show Pause again after its resume.
      const pauseAll = page.locator('#pause-all-btn');
      await expect(running.getByRole('button', { name: 'Pause', exact: true })).toBeVisible({ timeout: 10000 });
      await expect(pauseAll).toBeVisible();
      await page.locator('#open-generator-btn').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(pauseAll).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(() => status(jobs.running), { timeout: 10000 }).toBe('paused');
    } finally {
      await stopJobs(request, [jobs.running, jobs.paused]);
    }
  });

  test('signal chips are named labels and a streaming job has a state dot', async ({ page }) => {
    expect(await page.evaluate(() => getSignalBadge({ traces: true, metrics: true })))
      .toBe('<span class="signal-badge traces">Traces</span><span class="signal-badge metrics">Metrics</span>');
    for (const signals of [{}, { logs: true }, { traces: true, logs: true, metrics: true }]) {
      const html = await page.evaluate(signals => getSignalBadge(signals), signals);
      expect(html).not.toMatch(/style=/i);
      expect(html).not.toMatch(/>(T|L|M|TL|TM|LM|A)</);
      expect(html).toMatch(/^(<span class="signal-badge (traces|logs|metrics)">(Traces|Logs|Metrics)<\/span>)+$/);
    }
    for (const { label, option } of themes) {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      const signalText = await Promise.all(['--wb-traces-text', '--wb-logs-text', '--wb-metrics-text'].map(name => token(page, name)));
      const probe = await page.evaluate(() => {
        const el = document.createElement('i');
        el.className = 'status-streaming';
        document.body.appendChild(el);
        const value = getComputedStyle(el).backgroundColor;
        el.remove();
        return value;
      });
      expect(probe, `streaming dot in ${label}`).not.toBe('rgba(0, 0, 0, 0)');
      expect(signalText, `streaming dot is not a signal colour in ${label}`).not.toContain(probe);
    }
  });
});
