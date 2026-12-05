import { test, expect, type Page } from '@playwright/test'
import { SWIMLANE_GAP, FIT_MAX_ZOOM } from '../src/lib/svg-utils'
import { installGraphApiFallback, openGraphBuilder, viewportZoom } from './helpers'

/** 'inside' when every lane keeps the fit's 5% padding inside the canvas; otherwise the shortfall. */
const fittedMargin = (page: Page) =>
  page.evaluate(() => {
    const canvas = (document.querySelector('.svelte-flow') as Element).getBoundingClientRect()
    const lanes = Array.from(document.querySelectorAll('.svelte-flow__node-swimlane')).map(
      (lane) => lane.getBoundingClientRect(),
    )
    const left = Math.min(...lanes.map((lane) => lane.left)) - canvas.left
    const top = Math.min(...lanes.map((lane) => lane.top)) - canvas.top
    const minWidth = canvas.width * 0.05 - 1
    const minHeight = canvas.height * 0.05 - 1
    return left >= minWidth && top >= minHeight
      ? 'inside'
      : `left ${left.toFixed(1)} of ${minWidth.toFixed(1)}, top ${top.toFixed(1)} of ${minHeight.toFixed(1)}`
  })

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

    // Lanes of different heights still keep the gap between them, in graph units rather than on screen.
    const gapBetweenLanes = () =>
      page.evaluate(() => {
        const zoom = Number(/scale\(([^)]+)\)/.exec((document.querySelector('.svelte-flow__viewport') as HTMLElement).style.transform)?.[1])
        const lanes = Array.from(document.querySelectorAll('.svelte-flow__node-swimlane'))
          .map((lane) => lane.getBoundingClientRect())
          .sort((a, b) => a.top - b.top)
        return lanes.length < 2 ? NaN : Math.min(...lanes.slice(1).map((lane, i) => (lane.top - lanes[i].bottom) / zoom))
      })
    await expect.poll(gapBetweenLanes).toBeGreaterThanOrEqual(SWIMLANE_GAP - 0.5)
  })

  test('the graph opens between zoomed out and fitted on a wide canvas, and Fit View still fills it', async ({
    page,
  }) => {
    // Tall enough that the canvas width, not its height, sets the fit, so the bounds below have slack.
    await page.setViewportSize({ width: 1440, height: 1080 })
    await openGraphBuilder(page)
    // The opening fit stops at the cap: neither the uncapped fit (1.40 here, too close) nor 1:1 (too far
    // out). Capped, the lanes are centred with well over the fit's 5% padding, which keeps their handles
    // out of the auto-pan zone.
    await expect.poll(() => viewportZoom(page)).toBeLessThanOrEqual(FIT_MAX_ZOOM)
    await expect.poll(() => viewportZoom(page)).toBeGreaterThanOrEqual(1.1)
    await expect.poll(() => fittedMargin(page)).toBe('inside')
    // Fit View is still a true fit: it zooms in past the cap to fill the canvas.
    await page.getByRole('button', { name: 'Fit View' }).click()
    await expect.poll(() => viewportZoom(page)).toBeGreaterThanOrEqual(1.3)
  })

  test('signal switchers take the chip radius, not a pill', async ({ page }) => {
    // The Stage library's Lane picker and the Execute bar's Signal selector are one control. Both
    // take the design system's chip radius, like the Transform/Filter chips beside the Lane picker.
    await page.locator('[data-od-id="toggle-results"]').click()
    const radii = await page.evaluate(() => {
      const radius = (el: Element | null) => (el ? parseFloat(getComputedStyle(el).borderTopLeftRadius) : NaN)
      const read = (group: Element | null) => ({ group: radius(group), button: radius(group?.querySelector('button') ?? null) })
      return {
        'Lane picker': read(document.querySelector('[data-od-id="template-target"]')),
        'Signal selector': read(document.querySelector('[data-od-id="execution-controls"] [role="radiogroup"]')),
      }
    })
    for (const [name, { group, button }] of Object.entries(radii)) {
      expect(group, `${name} group`).toBeLessThanOrEqual(6)
      expect(button, `${name} button`).toBeLessThanOrEqual(6)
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

  test('canvas follows the Theme select in both themes', async ({ page }) => {
    // The canvas is painted by the same token as the shell paper. Svelte Flow 2 sets its own
    // color-scheme on the flow, which would resolve that token against the OS scheme instead.
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        const select = document.querySelector('.wb-shell select') as HTMLSelectElement
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }, theme)
      await expect(page.locator('html')).toHaveAttribute('data-wb-theme', theme)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const canvas = getComputedStyle(document.querySelector('.svelte-flow') as Element)
            const paper = getComputedStyle(document.body).backgroundColor
            return canvas.backgroundColor === paper ? 'matches' : `${canvas.backgroundColor} vs ${paper}`
          }),
        )
        .toBe('matches')
    }
  })

  test('zoom controls keep their icons at a readable size', async ({ page }) => {
    // The shell pads every button; without the controls' own box the icons collapse to a couple of
    // pixels. Each icon is drawn at its own aspect ratio, so the minus stays a thin bar.
    const icons = page.locator('.svelte-flow__controls-button svg')
    await expect(icons).toHaveCount(4)
    const sizes = await icons.evaluateAll((svgs) =>
      svgs.map((svg) => {
        const box = svg.getBoundingClientRect()
        return { width: box.width, height: box.height }
      }),
    )
    for (const { width, height } of sizes) {
      expect(width).toBeGreaterThanOrEqual(10)
      expect(height).toBeGreaterThanOrEqual(1)
    }
  })

  test('a focused zoom control shows its focus ring', async ({ page }) => {
    // The shell draws an outset focus ring; the control bar must not clip it away.
    const controls = page.locator('.svelte-flow__controls')
    const box = (await controls.boundingBox()) as { x: number; y: number; width: number; height: number }
    const clip = { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: box.height + 16 }
    const resting = await page.screenshot({ clip })
    await page.locator('button[title="Toggle minimap"]').focus()
    for (let step = 0; step < 4; step++) await page.keyboard.press('Shift+Tab')
    await expect(controls.getByRole('button', { name: 'Zoom In' })).toBeFocused()
    const focused = await page.screenshot({ clip })
    expect(focused.equals(resting)).toBe(false)
  })

  test('minimap draws the whole map inside its box', async ({ page }) => {
    await page.locator('button[title="Toggle minimap"]').click()
    const panel = (await page.locator('.svelte-flow__minimap').boundingBox()) as { width: number; height: number }
    const map = (await page.locator('.svelte-flow__minimap-svg').boundingBox()) as { width: number; height: number }
    expect(map.width).toBeLessThanOrEqual(panel.width)
    expect(map.height).toBeLessThanOrEqual(panel.height)
  })

  test('fitted swimlanes keep a margin inside the canvas', async ({ page }) => {
    // The fit leaves Svelte Flow's 5% padding on every side. Without it the lanes touch the edge
    // and their handles sit in the auto-pan zone, so a connection drag pans the canvas instead.
    await expect.poll(() => fittedMargin(page)).toBe('inside')
  })
})