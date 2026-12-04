const { test, expect } = require('@playwright/test');

// The Generation drawer adopted docs/design-system/tokens.css first. Every other
// Dashboard surface now points at the same --wb-* tokens, so matching roles must
// resolve to the same computed colour on both sides of the drawer, in each theme.

const themes = [
  { label: 'Light', option: 'light' },
  { label: 'Tokyo Night', option: 'dark' },
];

const DIALOG = '#config-section';

async function openDrawer(page) {
  await page.locator('#open-generator-btn').click();
  await expect(page.locator(DIALOG)).toBeVisible();
  await page.locator(DIALOG).evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.finish()));
  // The pointer would otherwise rest on the opener, which the drawer now covers: park it on the wordmark.
  await page.mouse.move(4, 4);
}

function style(locator, props) {
  return locator.evaluate((el, props) => {
    const cs = getComputedStyle(el);
    return Object.fromEntries(props.map(p => [p, cs[p]]));
  }, props);
}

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

const rgb = value => value.match(/\d+(\.\d+)?/g).map(Number);
const hex = value => '#' + rgb(value).slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');

function lab(hexColor) {
  const [r, g, b] = rgb(hexColor).map(v => { v /= 255; return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92; });
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const [fx, fy, fz] = [f(X), f(Y), f(Z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// CIEDE2000 (Sharma, Wu & Dalal 2005). Below ~15 two colours read as the same.
function deltaE(a, b) {
  const [L1, a1, b1] = lab(a), [L2, a2, b2] = lab(b);
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hue = (x, y) => (x === 0 && y === 0) ? 0 : ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
  const h1p = hue(a1p, b1), h2p = hue(a2p, b2);
  const dL = L2 - L1, dC = C2p - C1p;
  let dh = 0;
  if (C1p * C2p !== 0) { dh = h2p - h1p; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh * Math.PI / 360);
  const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hb = h1p + h2p;
  if (C1p * C2p !== 0) { if (Math.abs(h1p - h2p) <= 180) hb /= 2; else if (hb < 360) hb = (hb + 360) / 2; else hb = (hb - 360) / 2; }
  const T = 1 - 0.17 * Math.cos((hb - 30) * Math.PI / 180) + 0.24 * Math.cos(2 * hb * Math.PI / 180)
    + 0.32 * Math.cos((3 * hb + 6) * Math.PI / 180) - 0.2 * Math.cos((4 * hb - 63) * Math.PI / 180);
  const SL = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2);
  const SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
  const RT = -2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hb - 275) / 25) ** 2)) * Math.PI / 180);
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

function luminance(hexColor) {
  const [r, g, b] = rgb(hexColor).map(v => { v /= 255; return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// One nested trace: a root, a child and a grandchild, so the waterfall paints depths 0 to 2.
function nestedTrace() {
  const t = '0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f';
  const span = (spanId, parentSpanId, name, start, end) => ({
    traceId: t, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind: 'SPAN_KIND_INTERNAL',
    startTimeUnixNano: start, endTimeUnixNano: end, status: { code: 'STATUS_CODE_OK' },
  });
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'colors-svc' } }] },
      scopeSpans: [{ scope: { name: 'colors' }, spans: [
        span('a000000000000000', '', 'root', '1710000000000000000', '1710000000900000000'),
        span('b000000000000000', 'a000000000000000', 'child', '1710000000100000000', '1710000000800000000'),
        span('c000000000000000', 'b000000000000000', 'grandchild', '1710000000200000000', '1710000000300000000'),
      ] }],
    }],
  };
}

async function seedNestedTrace(page) {
  const response = await page.request.post('/api/runs/import', { data: nestedTrace() });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await expect(page.locator(`.run-card[data-run-id="${id}"]`)).toBeVisible();
  return id;
}

async function importNestedTrace(page) {
  const id = await seedNestedTrace(page);
  await page.locator(`.run-card[data-run-id="${id}"]`).click();
  await page.locator('#detail-section .detail-tab[data-tab="traces"]').click();
  await page.locator('#detail-section tr.trace-row').first().click();
  await expect(page.locator('#detail-section .span-bar.depth-2')).toBeVisible();
}

test.describe('Dashboard colours share the drawer tokens', () => {
  // Read settled colours: theme switches and chip selections tween over 0.15s.
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  });

  for (const { label, option } of themes) {
    test(`buttons, inputs and focus rings match the drawer in ${label}`, async ({ page }) => {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await openDrawer(page);

      const props = ['backgroundColor', 'color'];
      const drawerPrimary = await style(page.locator('#run-btn'), props);
      for (const selector of ['#open-generator-btn', '#remotetap-connect-btn', '#import-btn']) {
        expect(await style(page.locator(selector), props), selector).toEqual(drawerPrimary);
      }
      const drawerSecondary = await style(page.locator('#cancel-generator-btn'), [...props, 'borderTopColor']);
      for (const selector of ['#open-import-modal-btn']) {
        expect(await style(page.locator(selector), props), selector).toEqual({ backgroundColor: drawerSecondary.backgroundColor, color: drawerSecondary.color });
      }
      // Remote TAP's Disconnect has a real border like the drawer's Cancel.
      expect(await style(page.locator('#remotetap-disconnect-btn'), [...props, 'borderTopColor']), '#remotetap-disconnect-btn').toEqual(drawerSecondary);
      // The Import modal keeps its unfilled padding, so its ring is painted instead of a border.
      for (const selector of ['#import-modal-overlay .import-modal-cancel']) {
        const s = await style(page.locator(selector), [...props, 'boxShadow']);
        expect(s, selector).toMatchObject({ backgroundColor: drawerSecondary.backgroundColor, color: drawerSecondary.color });
        expect(s.boxShadow, selector).toBe(`${drawerSecondary.borderTopColor} 0px 0px 0px 1px inset`);
      }

      const inputProps = ['backgroundColor', 'borderTopColor', 'color'];
      const drawerInput = await style(page.locator('#endpoints'), inputProps);
      for (const selector of ['#remotetap-endpoint', '#filter-search', '#import-file']) {
        expect(await style(page.locator(selector), inputProps), selector).toEqual(drawerInput);
      }

      // Focus rings: keyboard focus on an input, inside and outside the drawer.
      // Step away with the keyboard and back: the last interaction is a key, so :focus-visible matches.
      async function keyboardFocus(selector) {
        await page.locator(selector).focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(page.locator(selector)).toBeFocused();
      }
      const focusProps = ['outlineColor', 'outlineStyle', 'outlineWidth'];
      await keyboardFocus('#endpoints');
      const drawerRing = await style(page.locator('#endpoints'), focusProps);
      expect(drawerRing.outlineStyle).toBe('solid');
      expect(drawerRing.outlineColor).toBe(await token(page, '--wb-focus'));
      // The drawer returns focus to its opener from the dialog's queued close event; wait for that before moving on.
      await page.locator(DIALOG).evaluate(el => el.addEventListener('close', () => { el.dataset.closed = '1'; }, { once: true }));
      await page.keyboard.press('Escape');
      await expect(page.locator(DIALOG)).toHaveAttribute('data-closed', '1');
      await expect(page.locator('#open-generator-btn')).toBeFocused();
      for (const selector of ['#remotetap-endpoint', '#filter-search']) {
        await keyboardFocus(selector);
        expect(await style(page.locator(selector), focusProps), selector).toEqual(drawerRing);
      }
    });

    test(`signal chips and status colours match the drawer in ${label}`, async ({ page }) => {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await seedNestedTrace(page);
      await openDrawer(page);

      const chipProps = ['backgroundColor', 'color', 'borderTopColor'];
      // Only Traces is selected in the drawer; check the others long enough to read them.
      for (const signal of ['traces', 'logs', 'metrics']) {
        const drawerChip = await page.locator(`#signal-type input[value="${signal}"]`).evaluate((input, props) => {
          const was = input.checked;
          input.checked = true;
          const cs = getComputedStyle(input.closest('label'));
          const out = Object.fromEntries(props.map(p => [p, cs[p]]));
          input.checked = was;
          return out;
        }, chipProps);
        expect(await style(page.locator(`#run-filter-signals label:has(input[value="${signal}"]:checked)`), chipProps), signal).toEqual(drawerChip);
        expect(drawerChip.backgroundColor, signal).not.toBe(await token(page, '--wb-surface'));
      }
      // The Jobs badges and the footer equalizer name the same signals with the same colours.
      expect(await style(page.locator('.run-card .signal-badge.traces').first(), ['backgroundColor', 'color'])).toEqual({
        backgroundColor: await token(page, '--wb-traces-fill'), color: await token(page, '--wb-traces-text'),
      });
      expect(await style(page.locator('.eq-logs'), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-logs-text') });
      expect(await style(page.locator('.eq-metrics'), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-metrics-text') });

      // Job states use the status tokens, never a signal colour: the violet logs token stays off the Jobs list.
      expect(await style(page.locator('.run-card.completed .status-completed').first(), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-current-text') });
      expect(await style(page.locator('#pause-all-btn'), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-surface') });
      expect(await style(page.locator('#stop-all-btn'), ['backgroundColor', 'color'])).toEqual({ backgroundColor: await token(page, '--wb-error-bar'), color: await token(page, '--wb-surface') });
      const signalText = [await token(page, '--wb-traces-text'), await token(page, '--wb-logs-text'), await token(page, '--wb-metrics-text')];
      for (const state of ['pending', 'running', 'completed', 'failed', 'stopped', 'paused']) {
        const probe = await page.evaluate(state => {
          const el = document.createElement('i');
          el.className = `status-${state}`;
          document.body.appendChild(el);
          const value = getComputedStyle(el).backgroundColor;
          el.remove();
          return value;
        }, state);
        expect(probe, `status-${state} dot`).not.toBe('rgba(0, 0, 0, 0)');
        expect(signalText, `status-${state} dot is not a signal colour`).not.toContain(probe);
      }
      expect(await style(page.locator('#remotetap-status'), ['color', 'backgroundColor'])).toEqual({
        color: await token(page, '--wb-muted'), backgroundColor: await token(page, '--wb-panel'),
      });
      await page.keyboard.press('Escape');
      await expect(page.locator(DIALOG)).not.toBeVisible();
    });

    test(`waterfall depth colours stay off the signal colours in ${label}`, async ({ page }) => {
      await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(option);
      await importNestedTrace(page);
      expect(await style(page.locator('#detail-section .span-bar.depth-2'), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-depth-2') });
      expect(await style(page.locator('#detail-section .detail-toolbar .btn-secondary, #detail-section .trace-actions .btn-secondary').first(), ['backgroundColor'])).toEqual({ backgroundColor: await token(page, '--wb-surface') });

      const signals = { traces: await token(page, '--wb-traces-text'), logs: await token(page, '--wb-logs-text'), metrics: await token(page, '--wb-metrics-text') };
      const depths = Object.fromEntries(await Promise.all([0, 1, 2, 3, 4, 5].map(async n => [n, await token(page, `--wb-depth-${n}`)])));
      const errorBar = await token(page, '--wb-error-bar');
      // Depth 2 and 4 replaced a violet and a cyan that sat within ~10 dE of the logs and metrics text colours.
      for (const n of [2, 4]) {
        for (const [signal, value] of Object.entries(signals)) {
          expect(deltaE(depths[n], value), `depth-${n} vs ${signal} in ${label}`).toBeGreaterThanOrEqual(25);
        }
        expect(deltaE(depths[n], errorBar), `depth-${n} vs error bar in ${label}`).toBeGreaterThanOrEqual(18);
      }
      // The six depth colours must still tell each other apart, whichever pair sits on neighbouring rows.
      for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
        expect(deltaE(depths[i], depths[j]), `depth-${i} vs depth-${j} in ${label}`).toBeGreaterThanOrEqual(15);
      }
      // Bars stay visible on the row, the selected row and the detail row in both themes.
      const backgrounds = { surface: await token(page, '--wb-surface'), selection: await token(page, '--wb-selection-fill'), canvas: await token(page, '--wb-canvas') };
      for (const n of [2, 4]) {
        for (const [where, value] of Object.entries(backgrounds)) {
          expect(contrast(depths[n], value), `depth-${n} on ${where} in ${label}`).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }
});
