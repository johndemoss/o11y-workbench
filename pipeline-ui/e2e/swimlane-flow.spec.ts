import { test, expect } from '@playwright/test'
import { installGraphApiFallback, openGraphBuilder } from './helpers'

test.describe('Swimlane flow layout', () => {
  test.beforeEach(async ({ page }) => {
    await installGraphApiFallback(page)
    await openGraphBuilder(page)
  })

  test('swimlane regions are exposed to assistive labels', async ({ page }) => {
    await expect(page.getByRole('region', { name: 'Traces pipeline' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Logs pipeline' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Metrics pipeline' })).toBeVisible()
  })

  test('multiple infrastructure cards remain vertically separated', async ({ page }) => {
    await page.route(/\/api\/ottl\/pipeline\/import-config/, async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          traces: {
            stages: [{ id: 'imp-1', type: 'transform', processor_ref: 'transform/imp' }],
            processors: { 'transform/imp': {} },
            receivers: ['alpha', 'beta'],
            exporters: ['gamma', 'delta', 'epsilon'],
            receiver_configs: { alpha: { token: 'a' }, beta: { token: 'b' } },
            exporter_configs: { gamma: { q: 1 }, delta: {}, epsilon: { z: 3 } },
          },
          logs: { stages: [], processors: {}, receivers: ['otlp'], exporters: ['debug'] },
          metrics: { stages: [], processors: {}, receivers: ['otlp'], exporters: ['debug'] },
        }),
      })
    })

    await page.getByRole('button', { name: 'Import YAML', exact: true }).click()
    await page.locator('.config-import .import-btn').click()

    await expect(page.locator('[data-id="infra-traces-receiver-alpha"]')).toBeVisible()
    await expect(page.locator('[data-id="infra-traces-receiver-beta"]')).toBeVisible()
    await expect(page.locator('[data-id="infra-traces-exporter-gamma"]')).toBeVisible()

    const boxes = await page.locator('[data-id^="infra-traces-"]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { id: node.getAttribute('data-id'), top: box.top, bottom: box.bottom, left: box.left, right: box.right }
      }),
    )
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        const overlap = !(a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left)
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false)
      }
    }
  })

  test('stage palette remains keyboard-accessible alongside the graph', async ({ page }) => {
    const palette = page.locator('[data-od-id="stage-palette"]')
    await expect(palette).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add Transform blank stage' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add Filter blank stage' })).toBeVisible()
    // The library's search sits behind its Favorites disclosure, which opens from the keyboard.
    const favorites = palette.getByRole('button', { name: /Favorites/ })
    await favorites.focus()
    await favorites.press('Enter')
    await expect(favorites).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[data-od-id="library-search"]')).toBeVisible()
  })
})