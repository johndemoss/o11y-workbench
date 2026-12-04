const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Run Detail is a sheet docked on the right: it pushes the page instead of scrolling to it, answers
// to its own width, takes focus on opening, and sits under the Generation drawer. The Dashboard
// also sets text in one UI font and points to the Pipeline Prototyper from the shell alone.

const SHEET = '#detail-section';
const DRAWER = '#config-section';
const BODY_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const RUN = (over) => ({
  seed: 3,
  trace_count: 6,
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

// A root, a child and a grandchild, with room to tell a readable waterfall from a squeezed one.
function nestedTrace() {
  const t = '0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f';
  const span = (spanId, parentSpanId, name, start, end) => ({
    traceId: t, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind: 'SPAN_KIND_INTERNAL',
    startTimeUnixNano: start, endTimeUnixNano: end, status: { code: 'STATUS_CODE_OK' },
  });
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'flyout-svc' } }] },
      scopeSpans: [{ scope: { name: 'flyout' }, spans: [
        span('a000000000000000', '', 'POST /checkout', '1710000000000000000', '1710000000900000000'),
        span('b000000000000000', 'a000000000000000', 'charge.cart', '1710000000100000000', '1710000000800000000'),
        span('c000000000000000', 'b000000000000000', 'db.query', '1710000000200000000', '1710000000300000000'),
      ] }],
    }],
  };
}

// A running job, a finished one with nested traces, and an imported single nested trace, newest first,
// over a handful of finished jobs that make the list longer than a screen.
async function seedJobs(request) {
  const post = async (route, data) => {
    const response = await request.post(route, { data });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).id;
  };
  for (let i = 0; i < 8; i++) await post('/api/runs', RUN({ seed: 20 + i, trace_count: 1, span_count: 3, max_depth: 2 }));
  const nested = await post('/api/runs/import', nestedTrace());
  const tiered = await post('/api/runs', RUN({ seed: 7 }));
  const running = await post('/api/runs', RUN({ seed: 11, trace_count: 0, rate: 1, duration: 3600 }));
  await expect.poll(async () => (await (await request.get(`/api/runs/${tiered}`)).json()).status, { timeout: 20000 }).toBe('completed');
  return { running, tiered, nested };
}

const card = (page, id) => page.locator(`.run-card[data-run-id="${id}"]`);

// Open the sheet from a job's card and wait for its slide-in to finish before measuring anything.
async function openSheet(page, id) {
  await card(page, id).locator('.info').click();
  await expect(page.locator(`${SHEET} #detail-id`)).toHaveText(id);
  await settle(page);
}

async function settle(page) {
  await page.locator(SHEET).evaluate(el => Promise.all(el.getAnimations()
    .filter(a => Number.isFinite(a.effect.getComputedTiming().iterations)).map(a => a.finished)));
}

// Where the sheet sits against the page column and the shell.
function edges(page) {
  return page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const sheet = rect('#detail-section');
    return {
      sheetLeft: sheet.left, sheetRight: sheet.right, sheetWidth: sheet.width,
      appRight: rect('.app').right, shellRight: rect('.wb-shell').right,
      viewport: innerWidth,
      scrollY,
    };
  });
}

// A pushed page: the page column ends at the sheet's left edge and the sheet takes about 60% of the viewport.
async function expectPushed(page) {
  const e = await edges(page);
  expect(e.appRight).toBeLessThanOrEqual(e.sheetLeft + 0.5);
  expect(e.shellRight).toBeLessThanOrEqual(e.sheetLeft + 0.5);
  expect(Math.round(e.sheetRight)).toBe(e.viewport);
  expect(Math.abs(e.sheetWidth - e.viewport * 0.6)).toBeLessThan(1);
  return e;
}

// The shell's Theme select is the topmost element where it is, so it can still be changed.
async function expectThemeReachable(page) {
  expect(await page.evaluate(() => {
    const select = document.querySelector('.wb-shell select');
    const r = select.getBoundingClientRect();
    return select === document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  })).toBe(true);
}

// The card is whole inside the viewport and still the topmost element where it is clicked.
async function expectCardOnPage(page, id) {
  expect(await page.evaluate(id => {
    const el = document.querySelector(`.run-card[data-run-id="${id}"]`);
    const r = el.getBoundingClientRect();
    return { inView: r.top >= 0 && r.bottom <= innerHeight, hit: el.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)) };
  }, id)).toEqual({ inView: true, hit: true });
}

// The waterfall fits its sheet: the bars keep room, and no name is cut off or scrolled sideways.
// Measured in one page call: a resize re-renders the evidence, and a handle taken before that would
// read a detached table.
async function expectWaterfallReadable(page, minTimeline) {
  await expect(page.locator(`${SHEET} .trace-waterfall`)).toBeVisible();
  const widths = await page.evaluate(minTimeline => {
    const waterfall = document.querySelector('#detail-section .trace-waterfall');
    const sheet = document.getElementById('detail-section');
    const timeline = waterfall.querySelector('th:last-child').getBoundingClientRect().width;
    const cutNames = Array.from(waterfall.querySelectorAll('.span-open')).filter(name => name.scrollWidth > name.clientWidth).length;
    const sideways = sheet.scrollWidth > sheet.clientWidth;
    return { ok: timeline >= minTimeline && cutNames === 0 && !sideways, timeline, cutNames, sideways };
  }, minTimeline);
  expect(widths, 'waterfall in the sheet').toMatchObject({ ok: true });
}

// Scroll so the Jobs list starts 100px below the top of the viewport.
async function scrollToList(page) {
  await page.evaluate(() => scrollTo(0, document.getElementById('run-list').getBoundingClientRect().top + scrollY - 100));
  return page.evaluate(() => scrollY);
}

test.describe('Run Detail flyout', () => {
  test('the Dashboard points to the Pipeline Prototyper from its shell, and an empty Jobs list shows Olly', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.pipeline-promo')).toHaveCount(0);
    const link = page.locator('.wb-shell nav[aria-label="Workbench"] a[href="/pipeline/"]');
    await expect(link).toHaveText('Pipeline Prototyper');
    // Jobs now follows the page heading directly, ahead of Live Collector Data.
    const gaps = await page.evaluate(() => {
      const heading = document.querySelector('.captures-heading').getBoundingClientRect();
      const jobs = document.getElementById('runs-section').getBoundingClientRect();
      const tap = document.getElementById('remotetap-section').getBoundingClientRect();
      return { headingToJobs: jobs.top - heading.bottom, jobsToTap: tap.top - jobs.bottom };
    });
    expect(gaps.headingToJobs).toBeGreaterThanOrEqual(16);
    expect(gaps.headingToJobs).toBeLessThanOrEqual(32);
    expect(gaps.jobsToTap).toBeGreaterThan(0);

    // Stop polling and empty the list in the page: the server may hold other tests' jobs.
    await page.evaluate(() => { clearInterval(pollTimer); pollTimer = null; runs = {}; renderRunList(); });
    const empty = page.locator('#run-list .otter-empty');
    await expect(empty).toBeVisible();
    await expect(empty).toHaveText("Olly's bench is empty — craft your first run above!");
    await expect(empty.locator('img')).toHaveAttribute('src', '/assets/favicon.svg');
    await expect.poll(() => empty.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  });

  test('the Generation drawer and the page set text in one font, in both themes', async ({ page }) => {
    await page.goto('/');
    for (const option of ['light', 'dark']) {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await page.locator('#open-generator-btn').click();
      await expect(page.locator(DRAWER)).toBeVisible();
      const fonts = await page.evaluate(() => [getComputedStyle(document.getElementById('config-section')).fontFamily, getComputedStyle(document.body).fontFamily]);
      expect(fonts).toEqual([BODY_FONT, BODY_FONT]);
      await page.keyboard.press('Escape');
      await expect(page.locator(DRAWER)).not.toBeVisible();
    }
    // The reference carries the same stack as the app.
    const token = `--wb-font-ui: ${BODY_FONT};`;
    expect(readFileSync(join(__dirname, '..', 'docs', 'design-system', 'tokens.css'), 'utf8')).toContain(token);
    expect(readFileSync(join(__dirname, '..', 'internal', 'server', 'web', 'styles.css'), 'utf8')).toContain(token);
  });

  test('selecting a job docks a sheet that pushes the page without scrolling, and another job updates it in place', async ({ page, request }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    const jobs = await seedJobs(request);
    try {
      await page.goto('/');
      await expect(card(page, jobs.tiered)).toBeVisible();
      const sheet = page.locator(SHEET);
      await expect(sheet).toBeHidden();
      expect((await edges(page)).appRight).toBe(1440);

      // At the top of the page: nothing scrolls, the column narrows beside the sheet, and the
      // Theme select and the next actions stay reachable.
      await openSheet(page, jobs.running);
      const top = await expectPushed(page);
      expect(top.scrollY).toBe(0);
      await expectThemeReachable(page);
      await expectCardOnPage(page, jobs.running);
      // The open job is marked on its card, apart from hover and status; the others are not.
      await expect(card(page, jobs.running)).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.run-card[aria-expanded]')).toHaveCount(1);
      await expect(card(page, jobs.tiered)).toHaveAttribute('aria-controls', 'detail-section');
      await expect(sheet.locator('.status-running')).toBeVisible();
      await expect(sheet.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      await expect(page.locator('#runs-section .filter-search')).toBeVisible();
      await expect(page.locator('#remotetap-connect-btn')).toBeVisible();

      // Scrolled down the list: another job updates the sheet in place, and the page and the list stay put.
      const scrolled = await scrollToList(page);
      expect(scrolled).toBeGreaterThan(0);
      await card(page, jobs.tiered).locator('.info').click();
      await expect(sheet.locator('#detail-id')).toHaveText(jobs.tiered);
      await expect(sheet.locator('tr.trace-row')).toHaveCount(6);
      await settle(page);
      expect((await expectPushed(page)).scrollY).toBe(scrolled);
      await expectCardOnPage(page, jobs.tiered);
      await expect(page.locator('.run-card[aria-expanded]')).toHaveCount(1);
      await expect(card(page, jobs.tiered)).toHaveAttribute('aria-expanded', 'true');

      // The waterfall fits the sheet at 1440.
      await sheet.locator('tr.trace-row .trace-open').first().click();
      await expect(sheet.locator('.trace-waterfall th:nth-child(2)')).toHaveText('Duration');
      await expectWaterfallReadable(page, 200);

      // And at 1024, where the page column is the width of a phone list.
      await page.setViewportSize({ width: 1024, height: 900 });
      await expectPushed(page);
      await expectWaterfallReadable(page, 150);
      await expect(page.locator('#remotetap-connect-btn')).toBeVisible();

      // Closing gives the page its width back and clears the mark.
      await sheet.getByRole('button', { name: 'Close run detail' }).click();
      await expect(sheet).toBeHidden();
      expect((await edges(page)).appRight).toBe(1024);
      await expect(page.locator('.run-card[aria-expanded]')).toHaveCount(0);

      // The first push from a scrolled list keeps the page and the chosen card in place.
      await page.setViewportSize({ width: 1440, height: 900 });
      const scrolledAgain = await scrollToList(page);
      await openSheet(page, jobs.nested);
      await expect(sheet.locator('tr.trace-row')).toHaveCount(1);
      expect((await expectPushed(page)).scrollY).toBe(scrolledAgain);
      await expectCardOnPage(page, jobs.nested);
      await sheet.getByRole('button', { name: 'Close run detail' }).click();
      await expect(sheet).toBeHidden();

      // A card sitting at the bottom edge would be pushed out of view by that reflow; the page follows
      // just far enough to keep it, instead of leaving the chosen job off-screen. The list's last card
      // is far enough down the page to sit on that edge.
      const lastCard = page.locator('.run-card').last();
      const lastId = await lastCard.getAttribute('data-run-id');
      await page.evaluate(() => {
        const r = document.querySelector('.run-card:last-child').getBoundingClientRect();
        scrollTo(0, r.bottom + scrollY - innerHeight + 4);
      });
      const edge = await page.evaluate(() => scrollY);
      expect(edge).toBeGreaterThan(0);
      await openSheet(page, lastId);
      expect((await edges(page)).scrollY).toBeGreaterThan(edge);
      // Live counts on the cards above can still move it by a line, so the card needs only stay on screen.
      const followed = await page.evaluate(id => document.querySelector(`.run-card[data-run-id="${id}"]`).getBoundingClientRect().top, lastId);
      expect(followed).toBeGreaterThanOrEqual(0);
      expect(followed).toBeLessThan(page.viewportSize().height);
      expect(pageErrors).toEqual([]);
    } finally {
      await request.post(`/api/runs/${jobs.running}/stop`);
    }
  });

  test('on a phone the sheet is the full screen and reads in both themes', async ({ page, request }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    const jobs = await seedJobs(request);
    try {
      await page.goto('/');
      await openSheet(page, jobs.nested);
      await page.locator(`${SHEET} tr.trace-row .trace-open`).click();
      await page.locator(`${SHEET} tr.span-row`).nth(1).locator('.span-open').click();
      await expect(page.locator(`${SHEET} #span-detail`)).toBeVisible();

      for (const [option, surface, text] of [['light', 'rgb(255, 255, 255)', 'rgb(24, 35, 56)'], ['dark', 'rgb(32, 35, 50)', 'rgb(225, 231, 252)']]) {
        // The sheet covers the Theme select, so drive it the way the shell does.
        await page.evaluate(option => { const s = document.querySelector('.wb-shell select'); s.value = option; s.dispatchEvent(new Event('change')); }, option);
        await expect(page.locator('html')).toHaveAttribute('data-wb-theme', option);
        expect(await page.locator('.wb-shell select').inputValue()).toBe(option);
        const phone = await page.evaluate(() => {
          const sheet = document.getElementById('detail-section');
          const r = sheet.getBoundingClientRect();
          const style = getComputedStyle(sheet);
          return {
            rect: [r.left, r.top, r.right, r.bottom],
            viewport: [innerWidth, innerHeight],
            shellCovered: sheet.contains(document.elementFromPoint(innerWidth / 2, 25)),
            background: style.backgroundColor,
            foreground: style.color,
            pageOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          };
        });
        expect(phone.rect).toEqual([0, 0, ...phone.viewport]);
        expect(phone.shellCovered).toBe(true);
        expect(phone.background).toBe(surface);
        expect(phone.foreground).toBe(text);
        expect(phone.pageOverflowX).toBe(false);
        // The sheet's layout answers to its own width: a selected span's detail spans the two visible columns.
        await expect(page.locator(`${SHEET} #span-detail > td`)).toHaveAttribute('colspan', '2');
        await expectWaterfallReadable(page, 100);
        await expect(page.locator(`${SHEET} .capture-outcome`)).toHaveText('Completed');
      }

      // With focus in the sheet, Escape steps back to the list and then closes it onto the card.
      await page.keyboard.press('Escape');
      await expect(page.locator(`${SHEET} .trace-list`)).toBeVisible();
      await expect(page.locator(`${SHEET} tr.trace-row .trace-open`)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator(SHEET)).toBeHidden();
      await expect(card(page, jobs.nested)).toBeFocused();
      expect(pageErrors).toEqual([]);
    } finally {
      await request.post(`/api/runs/${jobs.running}/stop`);
    }
  });

  test('the keyboard reaches the sheet from a card, moves inside it, and Escape steps back and out', async ({ page, request }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const jobs = await seedJobs(request);
    try {
      await page.goto('/');
      const sheet = page.locator(SHEET);
      const title = sheet.locator('.detail-head h2');
      await card(page, jobs.nested).focus();
      await page.keyboard.press('Enter');
      await expect(sheet.locator('#detail-id')).toHaveText(jobs.nested);
      // Focus lands on the title, which names the job before the controls.
      await expect(title).toBeFocused();
      expect(await title.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
      await page.keyboard.press('Tab');
      await expect(sheet.getByRole('button', { name: 'Close run detail' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(sheet.locator('.detail-tab[data-tab="traces"]')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(card(page, jobs.nested)).toBeFocused();

      // With a trace open, Escape steps back to the list first; the next one closes the sheet.
      await page.keyboard.press('Enter');
      await expect(title).toBeFocused();
      await sheet.locator('tr.trace-row .trace-open').focus();
      await page.keyboard.press('Enter');
      await expect(sheet.locator('.trace-waterfall')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(sheet.locator('.trace-list')).toBeVisible();
      await expect(sheet.locator('tr.trace-row .trace-open')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(card(page, jobs.nested)).toBeFocused();

      // Another job while the sheet is open updates it in place and leaves focus on that card:
      // reopen it from the list's last card, Tab back from the title into the list, and press Enter
      // on the card before it.
      const active = () => page.evaluate(() => ({ card: document.activeElement.classList.contains('run-card'), id: document.activeElement.dataset.runId }));
      const last = page.locator('.run-card').last();
      const lastId = await last.getAttribute('data-run-id');
      // The oldest job has finished, so its card has no controls to catch Shift+Tab first.
      await expect(last.locator('button'), 'the last card is a finished job').toHaveCount(0);
      await last.focus();
      await page.keyboard.press('Enter');
      await expect(title).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(last).toBeFocused();
      let target;
      for (let i = 0; i < 6 && !target; i++) {
        await page.keyboard.press('Shift+Tab');
        const state = await active();
        if (state.card && state.id !== lastId) target = state;
      }
      expect(target, 'a card before the last one').toBeTruthy();
      await page.keyboard.press('Enter');
      await expect(sheet.locator('#detail-id')).toHaveText(target.id);
      expect(await active()).toEqual(target);
      await expect(sheet).toBeVisible();
      expect(pageErrors).toEqual([]);
    } finally {
      await request.post(`/api/runs/${jobs.running}/stop`);
    }
  });

  test('the Generation drawer opens over the sheet, keeps its own focus, and closes back onto the page', async ({ page, request }) => {
    const jobs = await seedJobs(request);
    try {
      await page.goto('/');
      await openSheet(page, jobs.nested);
      await page.locator('#open-generator-btn').click();
      await expect(page.locator(DRAWER)).toBeVisible();
      await page.locator(DRAWER).evaluate(el => Promise.all(el.getAnimations({ subtree: true })
        .filter(a => Number.isFinite(a.effect.getComputedTiming().iterations)).map(a => a.finished)));
      // The drawer is on top: its controls, the sheet under it and the page all hit-test to it.
      const above = await page.evaluate(() => {
        const dialog = document.getElementById('config-section');
        const at = (x, y) => dialog.contains(document.elementFromPoint(x, y));
        const sheet = document.getElementById('detail-section').getBoundingClientRect();
        const scenario = document.getElementById('scenario').getBoundingClientRect();
        return { control: at(scenario.left + 20, scenario.top + 10), sheet: at(sheet.left + 40, 450), page: at(200, 600) };
      });
      expect(above).toEqual({ control: true, sheet: true, page: true });
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.getElementById('config-section').contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator(DRAWER)).not.toBeVisible();
      await expect(page.locator('#open-generator-btn')).toBeFocused();
      await expect(page.locator(SHEET)).toBeVisible();
      await expect(page.locator('body')).toHaveClass(/detail-open/);

      // A job started from the drawer takes focus when it closes; the sheet stays open beside it.
      await page.locator('#open-generator-btn').click();
      await page.locator('#trace-count').fill('1');
      await page.locator('#rate').fill('0');
      const created = page.waitForResponse(res => res.url().endsWith('/api/runs') && res.request().method() === 'POST');
      await page.locator('#run-btn').click();
      const { id } = await (await created).json();
      await expect(page.locator(DRAWER)).not.toBeVisible();
      await expect(card(page, id)).toBeFocused();
      await expect(page.locator(SHEET)).toBeVisible();
      await expect(page.locator(`${SHEET} #detail-id`)).toHaveText(jobs.nested);
    } finally {
      await request.post(`/api/runs/${jobs.running}/stop`);
    }
  });
});
