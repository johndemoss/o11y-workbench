const { test, expect } = require('@playwright/test');

function isExactListRunsUrl(url) {
  try {
    const u = new URL(url);
    return u.pathname === '/api/runs' || u.pathname.endsWith('/api/runs');
  } catch {
    return false;
  }
}

async function safeEval(page, fn, arg) {
  if (page.isClosed()) return undefined;
  try {
    return arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg);
  } catch (e) {
    if (page.isClosed() || /Target page|closed|destroyed|Execution context/i.test(String(e))) {
      return undefined;
    }
    throw e;
  }
}

test.describe('Run list summary + detail Get-by-id', () => {
  test('inspects and downloads the same retained capture in both themes', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    await page.click('#open-generator-btn');
    await page.locator('#signal-type .pill-all').click();
    await page.locator('#trace-count').fill('2');
    await page.locator('#rate').fill('0');

    const newRun = page.waitForResponse(response =>
      isExactListRunsUrl(response.url()) && response.request().method() === 'POST'
    );
    await page.locator('#run-btn').click();
    const response = await newRun;
    expect(response.ok()).toBeTruthy();
    const { id } = await response.json();
    expect(id).toMatch(/^run-\d+$/);
    const runDetail = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/runs/${id}` && response.request().method() === 'GET'
    );
    await page.locator(`.run-card.completed[data-run-id="${id}"]`).click();
    const { log_data, metric_data } = await (await runDetail).json();
    const [firstLog] = log_data.resourceLogs[0].scopeLogs[0].logRecords;
    const { message } = JSON.parse(firstLog.body.stringValue);
    expect(message).toBeTruthy();
    const metrics = metric_data.resourceMetrics.flatMap(r => r.scopeMetrics.flatMap(s => s.metrics));
    const histogramIndex = metrics.findIndex(m => m.histogram);
    expect(histogramIndex).toBeGreaterThanOrEqual(0);
    const histogramCount = metrics[histogramIndex].histogram.dataPoints.reduce((total, p) => total + BigInt(p.count), 0n);

    const detail = page.locator('#detail-section');
    const desktop = page.viewportSize();
    await expect(detail.locator('#detail-id')).toHaveText(id);
    for (const colorScheme of ['dark', 'light']) {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(colorScheme);
      await detail.locator('.detail-tab[data-tab="traces"]').click();
      const raw = detail.locator('details.trace-raw');
      if (colorScheme === 'dark') await expect(raw).not.toHaveAttribute('open');
      // Raw remembers its open state per run and stays open across re-renders, so after the
      // first theme it may already be open; open it only when it is closed.
      if ((await raw.getAttribute('open')) === null) await raw.locator('summary').click();
      await expect(raw).toHaveAttribute('open');
      await expect(raw.locator('pre')).toContainText('resourceSpans');

      const logs = detail.locator('.detail-tab[data-tab="logs"]');
      await logs.press('Enter');
      await expect(logs).toBeFocused();
      await expect(logs).toHaveAttribute('aria-pressed', 'true');
      const logTable = detail.getByRole('region', { name: 'Log records' });
      const timestampColumn = logTable.getByRole('columnheader', { name: 'Timestamp' });
      const firstRow = logTable.locator('tr[data-log-idx="0"]');
      await expect(timestampColumn).toBeVisible();
      const timestamp = await firstRow.getByRole('cell').nth(1).innerText();
      expect(timestamp).not.toBe('');
      await page.setViewportSize({ width: 390, height: desktop.height });
      await expect(timestampColumn).toBeHidden();
      await expect(firstRow.locator('.severity-tag')).toBeVisible();
      const logRecord = firstRow.getByRole('button', { name: message, exact: true });
      await expect(logRecord).toBeVisible();
      expect(await logTable.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await logRecord.press('Space');
      await expect(logRecord).toBeFocused();
      const expandedLog = detail.locator('#log-detail-0');
      await expect(expandedLog.locator('.log-detail-time')).toHaveText(`Timestamp: ${timestamp}`);
      await expect(expandedLog.locator('.log-detail-time')).toBeVisible();
      const rawLog = expandedLog.locator('pre');
      await expect(rawLog).toBeVisible();
      expect(JSON.parse(await rawLog.textContent())).toEqual(firstLog);
      expect(await logTable.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.setViewportSize(desktop);
      const logDownload = detail.getByRole('link', { name: /download.*json/i });
      await expect(logDownload).toHaveAttribute('href', `/api/runs/${id}/download?signal=logs&format=json`);
      const downloadEvent = page.waitForEvent('download');
      await logDownload.click();
      const download = await downloadEvent;
      expect(await download.failure()).toBeNull();
      expect(download.suggestedFilename()).toMatch(/\.json$/);

      await detail.locator('.detail-tab[data-tab="metrics"]').click();
      const metricTable = detail.getByRole('region', { name: 'Metric series' });
      await expect(metricTable.getByRole('columnheader', { name: 'Value(s)' })).toBeVisible();
      await expect(metricTable.getByRole('columnheader', { name: 'Timestamp' })).toBeVisible();
      await page.setViewportSize({ width: 390, height: desktop.height });
      const histogramRow = metricTable.locator('tbody tr').nth(histogramIndex);
      const count = histogramRow.getByText(new RegExp(`count:\\s+${histogramCount}\\b`, 'i'));
      await expect(count).toBeVisible();
      expect(await metricTable.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(detail.getByRole('link', { name: /download.*json/i })).toHaveAttribute(
        'href', `/api/runs/${id}/download?signal=metrics&format=json`
      );
      await page.setViewportSize(desktop);
    }
    expect(pageErrors).toEqual([]);
  });

  test('list omits payloads; detail Get-by-id works; idle poll stops', async ({ page }) => {
    await page.goto('/');
    await page.click('#open-generator-btn');
    await expect(page.locator('#run-btn')).toBeVisible();

    await page.evaluate(() => {
      const cb = document.querySelector('#signal-checkboxes input[value="traces"]');
      if (cb) cb.checked = true;
      const cnt = document.getElementById('trace-count');
      if (cnt) cnt.value = 1;
    });

    await page.click('#run-btn');

    // Task C: pollTimer non-null while a run is active.
    await expect
      .poll(async () => safeEval(page, () => pollTimer !== null), { timeout: 5000 })
      .toBe(true);

    await expect(page.locator('.run-card.completed').first()).toBeVisible({ timeout: 20000 });

    // After completion, polling should stop.
    await expect
      .poll(async () => safeEval(page, () => pollTimer), { timeout: 5000 })
      .toBeNull();

    // Task C done-when: idle list GETs ≈ 0 over ~3s (beyond initial load / active poll).
    let idleListGets = 0;
    const onIdleReq = (req) => {
      if (req.method() === 'GET' && isExactListRunsUrl(req.url())) idleListGets++;
    };
    page.on('request', onIdleReq);
    await page.waitForTimeout(3000);
    page.off('request', onIdleReq);
    expect(idleListGets).toBe(0);

    const list = await page.evaluate(async () => {
      const res = await fetch('/api/runs');
      return res.json();
    });
    expect(list.runs.length).toBeGreaterThan(0);
    for (const run of list.runs) {
      expect(run.trace_data).toBeUndefined();
      expect(run.log_data).toBeUndefined();
      expect(run.metric_data).toBeUndefined();
      if (run.status === 'completed' && (run.span_count || 0) > 0) {
        expect(run.has_trace_data).toBeTruthy();
      }
    }

    // Task B: Jobs List signal filter uses has_trace_data when list omits trace_data.
    const filterResult = await safeEval(page, () => {
      const candidates = Object.values(runs).filter(
        (r) => r.status === 'completed' && !!r.has_trace_data
      );
      if (!candidates.length) return { ok: false, reason: 'no completed has_trace_data run' };

      // Ensure we exercise the has_* path, not embedded payloads.
      for (const r of candidates) {
        delete r.trace_data;
        delete r.log_data;
        delete r.metric_data;
      }
      const target = candidates[0];

      document.querySelectorAll('#run-filter-signals input[type="checkbox"]').forEach((c) => {
        c.checked = c.value === 'traces';
      });
      renderRunList();
      const htmlTraces = document.getElementById('run-list').innerHTML;
      const visibleTraces = htmlTraces.includes(target.id);

      document.querySelectorAll('#run-filter-signals input[type="checkbox"]').forEach((c) => {
        c.checked = c.value === 'logs';
      });
      renderRunList();
      const htmlLogs = document.getElementById('run-list').innerHTML;
      const visibleLogs = htmlLogs.includes(target.id);
      const expectHiddenOnLogs =
        !target.has_log_data && !target.log_count && !target.log_count_completed;

      document.querySelectorAll('#run-filter-signals input[type="checkbox"]').forEach((c) => {
        c.checked = true;
      });
      renderRunList();

      return {
        ok: visibleTraces && (!expectHiddenOnLogs || !visibleLogs),
        visibleTraces,
        visibleLogs,
        expectHiddenOnLogs,
        id: target.id,
      };
    });
    expect(filterResult).toBeTruthy();
    expect(filterResult.ok).toBe(true);
    expect(filterResult.visibleTraces).toBe(true);

    const completedId = await page.locator('.run-card.completed').first().evaluate((el) => {
      const idEl = el.querySelector('.id');
      return idEl ? idEl.textContent.split('·')[0].trim() : null;
    });
    expect(completedId).toBeTruthy();

    const detailResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/runs/' + completedId) && res.request().method() === 'GET'
    );
    await page.locator('.run-card.completed').first().click();
    const detailRes = await detailResponsePromise;
    expect(detailRes.ok()).toBeTruthy();
    const detailBody = await detailRes.json();
    expect(detailBody.trace_data).toBeTruthy();

    await expect(page.locator('#detail-section')).toBeVisible();
    await expect(page.locator('#detail-content')).not.toContainText('Failed to load');
    await expect(page.locator('#detail-content')).not.toHaveText('');
  });

  test('an opened job can be closed from its heading or with Escape without disturbing the job', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/');
    await page.click('#open-generator-btn');
    await page.locator('#signal-type .pill-all').click();
    await page.locator('#duration').fill('0');
    await page.locator('#rate').fill('2');
    const started = page.waitForResponse(response =>
      isExactListRunsUrl(response.url()) && response.request().method() === 'POST'
    );
    await page.locator('#run-btn').click();
    const { id } = await (await started).json();
    const card = page.locator(`.run-card[data-run-id="${id}"]`);
    const opener = card.locator('.info');
    const detail = page.locator('#detail-section');
    const close = detail.getByRole('button', { name: 'Close run detail' });
    const jobStatus = async () => (await (await page.request.get(`/api/runs/${id}`)).json()).status;
    const listGets = () => {
      let count = 0;
      const onRequest = (req) => { if (req.method() === 'GET' && isExactListRunsUrl(req.url())) count++; };
      page.on('request', onRequest);
      return { count: () => count, stop: () => page.off('request', onRequest) };
    };

    // Escape anywhere in the pane closes it and returns focus to the job's card.
    await expect(card).toBeFocused();
    await card.press('Enter');
    await expect(detail.locator('#detail-id')).toHaveText(id);
    await expect(detail.locator('.status-running')).toBeVisible();
    const polls = listGets();
    await close.focus();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
    // Polling carries on and leaves the closed pane alone; the job is untouched.
    await expect.poll(polls.count, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
    polls.stop();
    await expect(detail).toBeHidden();
    expect(await jobStatus()).toBe('running');

    // Card controls work with the pane closed; pane controls work with it open.
    await card.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    expect(await jobStatus()).toBe('paused');
    await opener.click();
    await expect(detail.locator('.status-paused')).toBeVisible();
    await detail.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(detail.locator('.status-running')).toBeVisible();
    expect(await jobStatus()).toBe('running');
    // The heading control is not part of the re-rendered evidence, so polling keeps its focus.
    const rerenders = listGets();
    await close.focus();
    await expect.poll(rerenders.count, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    rerenders.stop();
    await expect(close).toBeFocused();
    await close.click();
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();

    // A job stopped while closed opens on its evidence; the chosen tab survives a close.
    await card.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(jobStatus, { timeout: 10000 }).toBe('stopped');
    await opener.click();
    await expect(detail.locator('.capture-outcome')).toHaveText('Stopped');
    const logsTab = detail.locator('.detail-tab[data-tab="logs"]');
    await logsTab.click();
    await expect(logsTab).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
    await opener.click();
    await expect(detail.locator('.capture-outcome')).toHaveText('Stopped');
    await expect(logsTab).toHaveAttribute('aria-pressed', 'true');
    await close.click();
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
    expect(pageErrors).toEqual([]);
  });
});
