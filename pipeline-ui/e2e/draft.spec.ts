import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { addTransformStages, hoverStageCard, installGraphApiFallback, openGraphBuilder } from './helpers'

const DRAFT_KEY = 'o11y.pipeline_draft'

type StoredDraft = {
  schema?: string
  activeTab?: string
  selectedSignal?: string
  yaml?: string | null
  quick?: { type: string; statements: string; signal: string }
  pipelines?: Record<string, { stages: unknown[] }>
}

const savedDraft = (page: Page) =>
  page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as StoredDraft) : null
  }, DRAFT_KEY)

/** The stored draft as text, so a rewrite that only bumps savedAt counts as a change too. */
const rawDraft = (page: Page) => page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)

/** A second tab of the same browser profile: same origin, so the same localStorage. */
async function openSecondTab(context: BrowserContext): Promise<Page> {
  const other = await context.newPage()
  await installGraphApiFallback(other)
  await openGraphBuilder(other)
  return other
}

/** Tab A saves a draft, tab B opens and restores it, then tab A saves a newer one. */
async function olderDraftInSecondTab(page: Page, context: BrowserContext): Promise<{ other: Page; newer: string }> {
  await addTransformStages(page, 1)
  await expect.poll(async () => (await savedDraft(page))?.pipelines?.traces.stages.length).toBe(1)
  const other = await openSecondTab(context)
  await expect(status(other)).toContainText('Draft restored from your last visit')
  await page.getByRole('button', { name: 'Add Transform blank stage' }).click()
  await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(2)
  await expect.poll(async () => (await savedDraft(page))?.pipelines?.traces.stages.length).toBe(2)
  return { other, newer: (await rawDraft(page))! }
}

/** Removes the only stage of a lane through the node card, as a person does. */
async function deleteOnlyStage(page: Page): Promise<void> {
  const node = page.locator('.svelte-flow__node-stage').first()
  await hoverStageCard(node)
  await node.getByRole('button', { name: 'Delete stage' }).click()
  await page.getByRole('button', { name: 'Yes' }).click()
  await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(0)
}

const tab = (page: Page, name: 'Quick' | 'Graph' | 'Pipeline') =>
  page.getByRole('navigation', { name: 'Pipeline views' }).getByRole('button', { name, exact: true })

const status = (page: Page) => page.locator('[data-od-id="draft-status"]')

/** The editor behind Show YAML; closed on every fresh visit. */
const yamlEditor = (page: Page) => page.locator('#yaml-panel .cm-content')

/** One transform stage on traces, as the Go API answers a YAML draft that defines it. */
const FROM_YAML = {
  traces: {
    stages: [{ id: 'yaml-stage', type: 'transform', processor_ref: 'transform/yaml' }],
    processors: { 'transform/yaml': { statements: ['set(name, "from yaml")'] } },
    receivers: ['otlp'],
    exporters: ['debug'],
  },
  logs: { stages: [], processors: {}, receivers: ['otlp'], exporters: ['debug'] },
  metrics: { stages: [], processors: {}, receivers: ['otlp'], exporters: ['debug'] },
}

const AUTHORED_YAML = `receivers:
  otlp:
    protocols:
      grpc: {}
processors:
  transform/yaml:
    statements:
      - set(name, "from yaml")
exporters:
  debug: {}
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [transform/yaml]
      exporters: [debug]
`

/** A visit that starts without a saved draft shows no notice. */
test.beforeEach(async ({ page }) => {
  await installGraphApiFallback(page)
  await openGraphBuilder(page)
  await expect(status(page)).toHaveCount(0)
})

test.describe('Pipeline Prototyper draft', () => {
  test('authored work survives a reload in every tab, says so, and shows no results', async ({ page }) => {
    await addTransformStages(page, 1)
    await page.getByRole('radiogroup', { name: 'Lane' }).getByRole('radio', { name: 'Logs' }).click()
    await page.getByRole('button', { name: 'Add Filter blank stage' }).click()
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(2)

    await tab(page, 'Quick').click()
    await page.getByRole('radio', { name: 'Filter' }).click()
    await page.getByRole('radiogroup', { name: 'Signal' }).getByRole('radio', { name: 'logs' }).click()
    await page.getByLabel('OTTL statements').fill('kind == "SpanKind"')

    await tab(page, 'Pipeline').click()
    await page.locator('#signal-select').selectOption('metrics')
    await expect(page.locator('.builder-head-row h2')).toHaveText('Stages for metrics')

    await expect.poll(async () => (await savedDraft(page))?.activeTab).toBe('pipeline')
    const draft = (await savedDraft(page))!
    expect(draft.schema).toBe('stage:id,type,error_mode,processor_ref;pipeline:stages,processors,receivers,exporters,receiver_configs,exporter_configs;quick:type,statements,signal;view:activeTab,selectedSignal')
    expect(draft).toMatchObject({
      activeTab: 'pipeline',
      selectedSignal: 'metrics',
      yaml: null,
      quick: { type: 'filter', statements: 'kind == "SpanKind"', signal: 'logs' },
    })
    expect(draft.pipelines?.traces.stages).toHaveLength(1)
    expect(draft.pipelines?.logs.stages).toHaveLength(1)
    expect(draft.pipelines?.metrics.stages).toHaveLength(0)

    await page.reload()

    // The tab, the signal and the pipeline come back, with the notice in the authoring heading.
    await expect(page.locator('.pipeline-builder')).toBeVisible()
    await expect(page.locator('#signal-select')).toHaveValue('metrics')
    await expect(page.locator('.builder-head-row h2')).toHaveText('Stages for metrics')
    await expect(status(page)).toContainText('Draft restored from your last visit')
    await expect(status(page)).toHaveAttribute('role', 'status')
    await expect(page.locator('#freshness')).toHaveText('No execution evidence')

    await tab(page, 'Graph').click()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(2)
    await expect(status(page)).toBeVisible()
    // Results stay out of view: the Execute & Results panel is collapsed, as on any fresh visit.
    await expect(page.locator('[data-od-id="toggle-results"]')).toHaveText('Expand')

    await tab(page, 'Quick').click()
    await expect(page.getByRole('radio', { name: 'Filter' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('radiogroup', { name: 'Signal' }).getByRole('radio', { name: 'logs' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByLabel('OTTL statements')).toHaveValue('kind == "SpanKind"')
    await expect(status(page)).toBeVisible()

    // The first authored change clears the notice.
    await page.getByLabel('OTTL statements').fill('kind == "SpanKind" and name == "GET /cart"')
    await expect(status(page)).toHaveCount(0)
    await expect.poll(async () => (await savedDraft(page))?.quick?.statements).toBe('kind == "SpanKind" and name == "GET /cart"')
  })

  test('a synced YAML draft comes back as the text that was authored', async ({ page }) => {
    await page.route(/\/api\/ottl\/pipeline\/from-yaml/, async (route) => {
      await route.fulfill({ json: FROM_YAML })
    })
    await page.getByRole('button', { name: 'Show YAML' }).click()
    await yamlEditor(page).fill(AUTHORED_YAML)
    await expect(page.getByRole('button', { name: 'Hide pipeline YAML' })).toBeEnabled()
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(1)
    await expect.poll(async () => (await savedDraft(page))?.yaml).toBe(AUTHORED_YAML)

    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(page.locator('.svelte-flow__node-stage[data-id="yaml-stage"]')).toBeVisible()
    await expect(status(page)).toBeVisible()
    await page.getByRole('button', { name: 'Show YAML' }).click()
    await expect(yamlEditor(page)).toHaveText(AUTHORED_YAML, { useInnerText: true })
    await expect(page.getByRole('button', { name: 'Hide pipeline YAML' })).toBeEnabled()
  })

  test('a reload in the middle of a rejected YAML draft restores the last synced state', async ({ page }) => {
    await addTransformStages(page, 1)
    await expect.poll(async () => (await savedDraft(page))?.pipelines?.traces.stages.length).toBe(1)
    await page.getByRole('button', { name: 'Show YAML' }).click()
    await yamlEditor(page).fill('receivers: [')
    await expect(page.locator('#yaml-panel [role="alert"]')).toBeVisible()
    await expect(page.locator('.workspace')).toHaveAttribute('inert', '')

    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(1)
    await expect(page.locator('.workspace')).not.toHaveAttribute('inert', '')
    await page.getByRole('button', { name: 'Show YAML' }).click()
    await expect(yamlEditor(page)).toContainText('transform-stage-1')
    await expect(yamlEditor(page)).not.toContainText('receivers: [')
    expect((await savedDraft(page))?.yaml).toBeNull()
  })

  test('Reset to default asks first, then clears the draft and the notice', async ({ page }) => {
    await addTransformStages(page, 2)
    await expect.poll(async () => (await savedDraft(page))?.pipelines?.traces.stages.length).toBe(2)
    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(2)
    await expect(status(page)).toBeVisible()

    const reset = page.getByRole('button', { name: 'Reset to default', exact: true })
    await reset.focus()
    await page.keyboard.press('Enter')
    const dialog = page.locator('[data-od-id="reset-draft-dialog"]')
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAccessibleDescription(/saved draft is cleared/)
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()

    // Cancel and Escape both keep the work.
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(2)
    await expect(reset).toBeFocused()
    await reset.click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    expect(await savedDraft(page)).not.toBeNull()

    await reset.click()
    await dialog.getByRole('button', { name: 'Reset to default' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(0)
    expect(await savedDraft(page)).toBeNull()
    await expect(status(page)).toHaveCount(0)

    // Past the debounce, the defaults are still not a draft, and a view change does not make them one.
    await page.waitForTimeout(600)
    expect(await savedDraft(page)).toBeNull()
    await tab(page, 'Quick').click()
    await page.waitForTimeout(600)
    expect(await savedDraft(page)).toBeNull()

    // A fresh visit: the Graph tab, the defaults, and nothing left to announce.
    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(0)
    await expect(status(page)).toHaveCount(0)
    expect(await savedDraft(page)).toBeNull()
    await expect(page.locator('[data-od-id="pipeline-views"] [aria-current="page"]')).toHaveText('Graph')
  })

  test('undoing everything back to the defaults clears the draft this tab saved', async ({ page }) => {
    await addTransformStages(page, 1)
    await expect.poll(async () => (await savedDraft(page))?.pipelines?.traces.stages.length).toBe(1)

    await deleteOnlyStage(page)
    await expect.poll(() => rawDraft(page)).toBeNull()

    // The defaults are not a draft afterwards either, whatever view is shown.
    await tab(page, 'Quick').click()
    await page.waitForTimeout(600)
    expect(await rawDraft(page)).toBeNull()
  })

  test('a view switch moves only the view of this tab\'s saved draft, keeping its save time and content', async ({ page }) => {
    await addTransformStages(page, 1)
    await tab(page, 'Quick').click()
    await page.getByLabel('OTTL statements').fill('kind == "SpanKind"')
    await expect.poll(async () => (await savedDraft(page))?.quick?.statements).toBe('kind == "SpanKind"')
    const before = (await savedDraft(page))!
    expect(before.activeTab).toBe('quick')

    // Graph, then the Pipeline tab on another signal: the saved draft follows at once, nothing else changes.
    await tab(page, 'Graph').click()
    await expect.poll(async () => (await savedDraft(page))?.activeTab).toBe('graph')
    await tab(page, 'Pipeline').click()
    await page.locator('#signal-select').selectOption('metrics')
    await expect.poll(async () => (await savedDraft(page))?.selectedSignal).toBe('metrics')
    expect(await savedDraft(page)).toEqual({ ...before, activeTab: 'pipeline', selectedSignal: 'metrics' })

    // An edit followed by a view switch inside the debounce window: the one save that follows carries both.
    await tab(page, 'Quick').click()
    await page.getByLabel('OTTL statements').fill('kind == "SpanKind" and name == "GET /cart"')
    expect((await savedDraft(page))?.quick?.statements).toBe('kind == "SpanKind"')
    await tab(page, 'Graph').click()
    await expect.poll(async () => (await savedDraft(page))?.quick?.statements).toBe('kind == "SpanKind" and name == "GET /cart"')
    const edited = (await savedDraft(page))!
    expect({ ...edited, savedAt: 0 }).toEqual({
      ...before,
      savedAt: 0,
      activeTab: 'graph',
      selectedSignal: 'metrics',
      quick: { type: 'transform', statements: 'kind == "SpanKind" and name == "GET /cart"', signal: 'traces' },
    })
  })

  test('a second tab that only switches views does not clear the draft the first tab saved', async ({ page, context }) => {
    // Tab B opens on the defaults before anything is saved, and is never edited.
    const other = await openSecondTab(context)
    expect(await rawDraft(other)).toBeNull()

    // Tab A authors a stage and a Quick statement.
    await addTransformStages(page, 1)
    await tab(page, 'Quick').click()
    await page.getByLabel('OTTL statements').fill('kind == "SpanKind"')
    await expect.poll(async () => (await savedDraft(page))?.quick?.statements).toBe('kind == "SpanKind"')
    const saved = await rawDraft(page)
    expect(saved).not.toBeNull()

    // Tab B switches views only: Graph → Quick, the Pipeline tab's signal, back to Graph.
    await tab(other, 'Quick').click()
    await tab(other, 'Pipeline').click()
    await other.locator('#signal-select').selectOption('metrics')
    await tab(other, 'Graph').click()
    await other.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    // Past the debounce window, A's draft is still there, byte for byte.
    await other.waitForTimeout(600)
    expect(await rawDraft(other)).toBe(saved)
  })

  test('a second tab that restored an older draft does not overwrite the newer one by switching views', async ({ page, context }) => {
    const { other, newer } = await olderDraftInSecondTab(page, context)

    // B switches views only, past the debounce window.
    await tab(other, 'Quick').click()
    await tab(other, 'Graph').click()
    await other.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await other.waitForTimeout(600)
    expect(await rawDraft(other)).toBe(newer)
  })

  test('undoing everything in a second tab does not clear the newer draft the first tab saved', async ({ page, context }) => {
    const { other, newer } = await olderDraftInSecondTab(page, context)

    // B deletes its only stage, back to the defaults; past the debounce window A's draft is untouched.
    await deleteOnlyStage(other)
    await other.waitForTimeout(600)
    expect(await rawDraft(other)).toBe(newer)
  })

  test('a draft from another version is announced once, then dropped', async ({ page }) => {
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ schema: 'stage:id', savedAt: Date.now(), pipelines: {} }))
    }, DRAFT_KEY)
    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(status(page)).toContainText('another version of the Workbench')
    await expect(page.locator('.svelte-flow__node-stage')).toHaveCount(0)
    expect(await savedDraft(page)).toBeNull()

    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(status(page)).toHaveCount(0)
  })

  test('an unreadable draft falls back to the defaults with a notice', async ({ page }) => {
    await page.evaluate((key) => {
      localStorage.setItem(key, '{not json')
    }, DRAFT_KEY)
    await page.reload()
    await page.locator('.svelte-flow').waitFor({ state: 'visible', timeout: 15_000 })
    await expect(status(page)).toContainText('could not be read')
    expect(await savedDraft(page)).toBeNull()
  })
})
