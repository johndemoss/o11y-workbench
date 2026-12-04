import { test, expect } from '@playwright/experimental-ct-svelte'
import type { ComponentFixtures } from '@playwright/experimental-ct-svelte'
import type { Page, Route } from '@playwright/test'
import ResultsView from '../ResultsView.svelte'
import App from '../../App.svelte'
import type { StageDiff, WeaverCheckResult } from '../types'
import error from './fixtures/weaver/error.json' with { type: 'json' }
import findings from './fixtures/weaver/findings.json' with { type: 'json' }
import noFindings from './fixtures/weaver/no_findings.json' with { type: 'json' }
import noOutput from './fixtures/weaver/no_output.json' with { type: 'json' }
import partial from './fixtures/weaver/partial.json' with { type: 'json' }
import resolved from './fixtures/weaver/resolved.json' with { type: 'json' }
import timeout from './fixtures/weaver/timeout.json' with { type: 'json' }
import unavailable from './fixtures/weaver/unavailable.json' with { type: 'json' }

const runs = [
  { id: 'A', status: 'completed', span_count: 1 },
  { id: 'B', status: 'completed', span_count: 1 },
]
const execution = {
  stages: [{
    stage_index: 0, stage_id: 'test-stage', input_span_count: 1,
    output_span_count: 1, statements_parsed: 1, duration_ns: 1000,
    intermediate_data: { marker: 'after' },
  }],
  final_span_count: 1,
  final_data: { marker: 'after' },
}

const unchangedDiff: StageDiff = {
  stage_index: 0, signal: 'traces', input_count: 1, output_count: 1,
  added: [], removed: [], modified: [],
}

async function mockAppApi(page: Page, execute: (route: Route) => Promise<void>, baselines: unknown[]) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/runs') return route.fulfill({ json: runs })
    if (url.pathname === '/api/collector-versions') {
      return route.fulfill({ json: { default: '0.166.0', versions: [{ contrib: '0.166.0', stable: '1.72.0', source: 'in-process' }] } })
    }
    if (url.pathname.startsWith('/api/runs/')) {
      return route.fulfill({ json: { trace_data: { marker: url.pathname.split('/').pop() }, log_data: { marker: 'logs' } } })
    }
    if (url.pathname === '/api/ottl/pipeline/execute') return execute(route)
    if (url.pathname === '/api/ottl/pipeline/diff') {
      baselines.push(route.request().postDataJSON().before_data)
      return route.fulfill({ json: unchangedDiff })
    }
    return route.fulfill({ json: {} })
  })
}

test('renders empty state', async ({ mount }) => {
  const component = await mount(ResultsView, { props: { result: null } })
  await expect(component).toContainText('Execute a pipeline to see Collector results')
})

test('shows stale freshness without implying auto re-execution', async ({ mount }) => {
  const component = await mount(ResultsView, {
    props: {
      stale: true,
      result: {
        stages: [{
          stage_index: 0,
          stage_id: 'transform/set-env',
          input_span_count: 1,
          output_span_count: 1,
          statements_parsed: 1,
          duration_ns: 1000,
        }],
        final_span_count: 1,
      },
    },
  })
  await expect(component).toContainText('Input or configuration changed · results out of date')
  await expect(component).toContainText('These results still show the previous execution. Re-execute to refresh evidence.')
})

test('evidence follows the selected run and signal without losing its baseline', async ({ mount, page }) => {
  const baselines: unknown[] = []
  await mockAppApi(page, route => route.fulfill({ json: execution }), baselines)
  const app = await mount(App)
  await app.getByRole('button', { name: 'Pipeline', exact: true }).click()
  const run = app.getByLabel('Run', { exact: true })
  await expect(run).toHaveValue('A')
  await app.getByRole('button', { name: 'Execute', exact: true }).click()
  await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  await expect(app.locator('.outcome')).toHaveText('0 modified · 0 added · 0 removed')
  await expect(app.locator('.diff-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => baselines.length).toBeGreaterThan(0)
  await run.selectOption('B')
  await expect(app.locator('#freshness')).toContainText('results out of date')
  await run.selectOption('A')
  await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  await app.getByRole('radio', { name: 'logs' }).click()
  await expect(app.locator('#freshness')).toContainText('results out of date')
  await app.getByRole('radio', { name: 'traces' }).click()
  await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  expect(baselines.every(value => JSON.stringify(value) === JSON.stringify({ marker: 'A' }))).toBe(true)
})

test('late Quick execution remains stale for Pipeline selection and retains Quick baseline', async ({ mount, page }) => {
  const baselines: unknown[] = []
  const requestStarted = Promise.withResolvers<void>()
  const responseReady = Promise.withResolvers<void>()
  await mockAppApi(page, async route => {
    requestStarted.resolve()
    await responseReady.promise
    await route.fulfill({ json: execution })
  }, baselines)
  const app = await mount(App)
  await app.getByRole('button', { name: 'Quick', exact: true }).click()
  await expect(app.getByLabel('Run', { exact: true })).toHaveValue('A')
  await app.getByRole('button', { name: 'Execute', exact: true }).click()
  await requestStarted.promise
  await app.getByRole('button', { name: 'Pipeline', exact: true }).click()
  const run = app.getByLabel('Run', { exact: true })
  await expect(run).toHaveValue('A')
  await run.selectOption('B')
  responseReady.resolve()
  await expect(app.locator('#freshness')).toContainText('results out of date')
  await expect.poll(() => baselines.length).toBeGreaterThan(0)
  expect(baselines.at(-1)).toEqual({ marker: 'A' })
})

// ─── Check with Weaver ──────────────────────────────────────────────

type WeaverSample = 'findings' | 'resolved' | 'partial' | 'no_findings' | 'no_output' | 'unavailable' | 'timeout' | 'error'

/** Verbatim copies of the server's responses, one file per state. The casts keep each sample checked
 *  against the mirrored Go struct (JSON imports widen `status` to string). */
const weaverSample: Record<WeaverSample, WeaverCheckResult> = {
  findings: findings as WeaverCheckResult,
  resolved: resolved as WeaverCheckResult,
  partial: partial as WeaverCheckResult,
  no_findings: noFindings as WeaverCheckResult,
  no_output: noOutput as WeaverCheckResult,
  unavailable: unavailable as WeaverCheckResult,
  timeout: timeout as WeaverCheckResult,
  error: error as WeaverCheckResult,
}

const executedRequests: { url: string; body: string | null }[] = []

/** Mounts the App, executes once on the Pipeline tab and opens the Final result tab. */
async function mountExecuted(
  mount: ComponentFixtures['mount'],
  page: Page,
  weaver: (route: Route) => Promise<void>,
) {
  await mockAppApi(page, route => recordAndFulfill(route, execution), [])
  await page.route('**/api/ottl/pipeline/weaver-check?*', weaver)
  const app = await mount(App)
  await app.getByRole('button', { name: 'Pipeline', exact: true }).click()
  await expect(app.getByLabel('Run', { exact: true })).toHaveValue('A')
  await app.getByRole('button', { name: 'Execute', exact: true }).click()
  await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  await app.getByRole('tab', { name: 'Final result' }).click()
  await expect(app.locator('#final-panel')).toBeVisible()
  return app
}

async function recordAndFulfill(route: Route, json: unknown) {
  executedRequests.push({ url: route.request().url(), body: route.request().postData() })
  await route.fulfill({ json })
}

test.describe('Check with Weaver', () => {
  test.beforeEach(() => { executedRequests.length = 0 })

  test('posts the executed YAML with run, signal and collector version, then lists introduced, resolved and unchanged findings', async ({ mount, page }) => {
    const weaverRequests: { url: string; body: string | null; contentType: string | undefined }[] = []
    const app = await mountExecuted(mount, page, async route => {
      weaverRequests.push({
        url: route.request().url(),
        body: route.request().postData(),
        contentType: route.request().headers()['content-type'],
      })
      await recordAndFulfill(route, weaverSample.findings)
    })
    await expect(app.locator('[data-od-id="weaver-check"]')).toHaveCount(0)
    await app.getByRole('button', { name: 'Check with Weaver' }).click()

    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Pipeline introduced 7 kinds of findings, resolved 0, left 2 unchanged')
    await expect(card.locator('.meta').first()).toHaveText('semconv 1.30.0 · weaver 0.28.0 · 3 spans checked · 11 ms')
    await expect(card.locator('.meta').nth(1)).toHaveText('violations 1 → 13 · improvements 1 → 7 · information 0 → 3')
    await expect(card.locator('summary')).toHaveText(['Introduced (7)', 'Resolved (0)', 'Unchanged (2)'])
    await expect(card.locator('details').nth(0)).toHaveJSProperty('open', true)
    await expect(card.locator('details').nth(1)).toHaveJSProperty('open', true)
    await expect(card.locator('details').nth(2)).toHaveJSProperty('open', false)
    await expect(card.locator('.group-empty')).toHaveText('Nothing resolved')
    const firstRow = card.locator('.row').first()
    await expect(firstRow).toContainText('violation')
    await expect(firstRow).toContainText('span attribute')
    await expect(firstRow.locator('.key')).toHaveText('db.system')
    await expect(firstRow.locator('.counts')).toHaveText('0 → 3')
    await expect(firstRow.locator('.message')).toHaveText(
      "Attribute 'db.system' is deprecated; reason = 'uncategorized', note = 'Replaced by `db.system.name`.'.",
    )
    await expect(card.locator('.row').nth(6).locator('.key')).toHaveText('http.request.method = "FETCH"')
    await expect(card.locator('.row').nth(6).locator('.level')).toHaveText('information')
    await expect(card.locator('.provenance')).toHaveText(
      'Weaver checks attributes against the registry in v1 mode: span names and the schema URL are not checked.',
    )

    // The payload stays under the card, and the request is the executed pipeline, not a payload.
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
    expect(weaverRequests).toHaveLength(1)
    const url = new URL(weaverRequests[0].url)
    expect(url.pathname).toBe('/api/ottl/pipeline/weaver-check')
    expect(url.searchParams.get('run_id')).toBe('A')
    expect(url.searchParams.get('signal')).toBe('traces')
    expect(url.searchParams.get('collector_version')).toBe('0.166.0')
    expect(weaverRequests[0].contentType).toBe('application/x-yaml')
    const executeRequest = executedRequests.find(r => r.url.includes('/pipeline/execute'))
    expect(weaverRequests[0].body).toBe(executeRequest?.body)
    expect(weaverRequests[0].body).toContain('stages:')
  })

  test('lists resolved findings open with their before → after counts', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.resolved }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Pipeline introduced 6 kinds of findings, resolved 1, left 2 unchanged')
    await expect(card.locator('summary')).toHaveText(['Introduced (6)', 'Resolved (1)', 'Unchanged (2)'])
    const resolvedRow = card.locator('details').nth(1).locator('.row')
    await expect(resolvedRow).toHaveCount(1)
    await expect(resolvedRow.locator('.key')).toHaveText('db.system')
    await expect(resolvedRow.locator('.counts')).toHaveText('3 → 0')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('flags a partial sample with the server\'s reason and a scoped headline', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.partial }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('.meta').first()).toHaveText('semconv 1.30.0 · weaver 0.28.0 · first 1000 of 2800 spans checked · 2413 ms')
    await expect(card.locator('.partial')).toHaveText(
      'Partial sample: first 1000 of 2800 spans in the input checked; first 1000 of 2800 spans in the final output checked',
    )
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('says so when the final output has no findings', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.no_findings }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('No findings in the final output')
    await expect(card.locator('summary')).toHaveText(['Introduced (0)', 'Resolved (0)', 'Unchanged (0)'])
    await expect(card.locator('.group-empty')).toHaveText(['Nothing introduced', 'Nothing resolved', 'No findings carried over from the input'])
    await expect(card.locator('.meta').nth(1)).toHaveText('violations 1 → 0')
    await expect(card.locator('.provenance')).toBeVisible()
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('shows no output as a titled note beside the payload', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.no_output }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('No output to check')
    await expect(card.locator('.notice-text')).toHaveText('The pipeline produced no output to check.')
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('names the provisioning variables when Weaver is unavailable', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.unavailable }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Weaver unavailable')
    await expect(card.locator('.notice-text')).toContainText('O11Y_WEAVER_BIN')
    await expect(card.locator('.notice-text')).toContainText('O11Y_WEAVER_REGISTRY')
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('reports a timeout in the card, not as an execution error', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.timeout }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Weaver timed out')
    await expect(card.locator('.notice-text')).toHaveText(
      'Weaver did not finish checking the final output: it did not produce its report within 20s.',
    )
    await expect(app.locator('.error-box')).toHaveCount(0)
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('keeps Weaver\'s multi-line output in monospace and the payload visible when it fails', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.error }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Weaver check failed')
    await expect(card.locator('.notice-text')).toHaveText(
      'Weaver failed while checking the final output: it exited before serving (exit status 2)',
    )
    await expect(card.locator('.notice-output')).toHaveText(
      "Weaver's last output:\n⚠ The `deprecated` property in `code.function` is invalid.\nfake weaver: boom",
    )
    await expect(card.locator('.notice-output')).toHaveCSS('font-family', /mono|Mono/)
    await expect(app.locator('.error-box')).toHaveCount(0)
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('shows a non-OK response\'s error text in the card and keeps the result', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route =>
      route.fulfill({ status: 500, json: { error: 'Re-executing the pipeline failed: boom' } }),
    )
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Weaver check failed')
    await expect(card.locator('.notice-text')).toHaveText('Re-executing the pipeline failed: boom')
    await expect(app.locator('.error-box')).toHaveCount(0)
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
    await expect(app.locator('h3').filter({ hasText: 'Pipeline output' })).toHaveText('Pipeline output · 1 span')
  })

  test('an empty 200 body reads as a failed check, not an empty card', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ status: 200, body: '' }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    const card = app.locator('[data-od-id="weaver-check"]')
    await expect(card.locator('h4')).toHaveText('Weaver check failed')
    await expect(card.locator('.notice-text')).toHaveText('Weaver check returned no result')
    await expect(app.locator('#final-panel .payload-code')).toContainText('"marker"')
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
  })

  test('says it is checking while the request is held, and disables the button', async ({ mount, page }) => {
    const responseReady = Promise.withResolvers<void>()
    const app = await mountExecuted(mount, page, async route => {
      await responseReady.promise
      await route.fulfill({ json: weaverSample.findings })
    })
    const button = app.getByRole('button', { name: 'Check with Weaver' })
    await expect(button).toBeEnabled()
    await button.click()
    await expect(button).toBeDisabled()
    await expect(app.locator('[data-od-id="weaver-check"]')).toHaveText('Checking with Weaver…')
    await expect(app.locator('[data-od-id="weaver-check"] .spinner')).toHaveCount(0)
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
    responseReady.resolve()
    await expect(app.locator('[data-od-id="weaver-check"] h4')).toHaveText(
      'Pipeline introduced 7 kinds of findings, resolved 0, left 2 unchanged',
    )
    await expect(button).toBeEnabled()
  })

  test('a new Execute clears the card; a stale result keeps it', async ({ mount, page }) => {
    const app = await mountExecuted(mount, page, route => route.fulfill({ json: weaverSample.unavailable }))
    await app.getByRole('button', { name: 'Check with Weaver' }).click()
    await expect(app.locator('[data-od-id="weaver-check"] h4')).toHaveText('Weaver unavailable')
    // Merely changing the selection marks the result stale; the card stays.
    await app.getByLabel('Run', { exact: true }).selectOption('B')
    await expect(app.locator('#freshness')).toContainText('results out of date')
    await expect(app.locator('[data-od-id="weaver-check"] h4')).toHaveText('Weaver unavailable')
    // A new Execute clears it.
    await app.getByRole('button', { name: 'Execute', exact: true }).click()
    await expect(app.locator('#freshness')).toHaveText('Executed · evidence current')
    await expect(app.locator('[data-od-id="weaver-check"]')).toHaveCount(0)
    await expect(app.getByRole('button', { name: 'Check with Weaver' })).toBeEnabled()
  })

  test('the button is disabled when the execute returned no final_data', async ({ mount }) => {
    const component = await mount(ResultsView, {
      props: { result: { stages: [], final_span_count: 0 }, onCheckWithWeaver: () => {} },
    })
    await component.getByRole('tab', { name: 'Final result' }).click()
    await expect(component.getByRole('button', { name: 'Check with Weaver' })).toBeDisabled()
    await expect(component.getByRole('button', { name: 'Export JSON' })).toHaveCount(0)
  })
})
