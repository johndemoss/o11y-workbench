import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { LIGHT, SHELL_LIGHT, TOKEN_FILES, checkDesignTokens, readReferencePairs, readRemapPairs, readShellBlocks } from './check-design-tokens.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A scratch copy of the token files that can drift without touching the checkout. */
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'o11y-design-tokens-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of Object.values(TOKEN_FILES)) cpSync(resolve(repo, file), join(dir, file));
  const edit = (file, from, to) => {
    const path = join(dir, TOKEN_FILES[file]);
    const source = readFileSync(path, 'utf8');
    assert.ok(source.includes(from), `${file} should contain ${from}`);
    writeFileSync(path, source.replace(from, to));
  };
  return { dir, edit };
}

test('every copy in the repository matches the reference and Light is as adopted', () => {
  assert.deepEqual(checkDesignTokens(repo), []);
  assert.equal(Object.keys(LIGHT).length, 28);
  assert.equal(Object.keys(SHELL_LIGHT).length, 8);
});

test('a drifted Tokyo Night value, in any copy, is reported against the reference', t => {
  const { dir, edit } = scratch(t);
  edit('dashboard', '--wb-canvas: light-dark(#f2f5fb, #0e0f16);', '--wb-canvas: light-dark(#f2f5fb, #1a1b26);');
  edit('graph', '--color-text-secondary: light-dark(#4c5d78, #9da9cd);', '--color-text-secondary: light-dark(#4c5d78, #a9b6d7);');
  edit('results', '--color-border: light-dark(#cbd6e7, #333a55);', '--color-border: light-dark(#cbd6e7, #414866);');
  edit('shell', '--shell-muted:#9da9cd', '--shell-muted:#a9b6d7');
  // The swimlanes must keep their own signal: a logs lane in the traces tint is the drift this guards.
  edit('swimlanes', '.swimlane--logs { --fill: light-dark(#efe8fb, #32274a); --ink: light-dark(#59358e, #dfc8ff); }',
    '.swimlane--logs { --fill: light-dark(#efe8fb, #22355c); --ink: light-dark(#59358e, #b6ceff); }');
  const problems = checkDesignTokens(dir);
  assert.deepEqual(problems, [
    'internal/server/web/styles.css: canvas Tokyo Night #1a1b26 differs from the reference #0e0f16',
    'pipeline-ui/src/App.svelte: muted Tokyo Night #a9b6d7 differs from the reference #9da9cd',
    'pipeline-ui/src/lib/ResultsView.svelte: divider Tokyo Night #414866 differs from the reference #333a55',
    'pipeline-ui/src/lib/Swimlane.svelte: logs-fill Tokyo Night #22355c differs from the reference #32274a',
    'pipeline-ui/src/lib/Swimlane.svelte: logs-text Tokyo Night #b6ceff differs from the reference #dfc8ff',
    'internal/server/web/assets/workbench-shell.css: --shell-muted Tokyo Night #a9b6d7 differs from the reference #9da9cd',
  ]);
});

test('a changed Light half is reported wherever it appears, and in the reference itself', t => {
  const { dir, edit } = scratch(t);
  edit('dashboard', '--wb-selection-fill: light-dark(#dfebff, #2a3b6e);', '--wb-selection-fill: light-dark(#dceafe, #2a3b6e);');
  edit('graph', '--color-surface: light-dark(#fff, #1b1d2a);', '--color-surface: light-dark(#fdfdfd, #1b1d2a);');
  edit('shell', '--shell-accent:#174db1', '--shell-accent:#2057c5');
  edit('reference', '--wb-muted: light-dark(#4c5d78, #9da9cd);', '--wb-muted: light-dark(#4a5b76, #9da9cd);');
  const problems = checkDesignTokens(dir);
  assert.deepEqual(problems, [
    'docs/design-system/tokens.css: --wb-muted Light is #4a5b76, adopted #4c5d78 (update LIGHT in scripts/check-design-tokens.mjs deliberately)',
    'internal/server/web/styles.css: muted Light #4c5d78 differs from the reference #4a5b76',
    'internal/server/web/styles.css: selection-fill Light #dceafe differs from the reference #dfebff',
    'pipeline-ui/src/App.svelte: surface Light #fdfdfd differs from the reference #ffffff',
    'pipeline-ui/src/App.svelte: muted Light #4c5d78 differs from the reference #4a5b76',
    'pipeline-ui/src/lib/ResultsView.svelte: muted Light #4c5d78 differs from the reference #4a5b76',
    'internal/server/web/assets/workbench-shell.css: --shell-accent Light #2057c5, adopted #174db1 (update SHELL_LIGHT deliberately)',
  ]);
});

test('a dropped or renamed pair cannot pass silently', t => {
  const { dir, edit } = scratch(t);
  edit('results', '    --removed-bg: light-dark(#f8e5da, #3d272f);\n', '');
  edit('reference', '  --wb-wordmark: light-dark(#98550c, #ffc178);\n', '');
  assert.deepEqual(checkDesignTokens(dir), [
    'docs/design-system/tokens.css: 27 light-dark() pairs, expected 28',
    'pipeline-ui/src/lib/ResultsView.svelte: 17 pairs matched the reference, expected 18',
    'internal/server/web/assets/workbench-shell.css: no reference token --wb-wordmark',
  ]);
});

test('the readers normalize hex spelling and find both shell blocks', () => {
  assert.deepEqual([...readReferencePairs(':root { --wb-canvas: light-dark(#f2f5fb, #0E0F16); --wb-panel: light-dark(#fff, #262a3d); --wb-depth-0: light-dark(#234a99, #b6ceff); }')],
    [['canvas', ['#f2f5fb', '#0e0f16']], ['panel', ['#ffffff', '#262a3d']], ['depth-0', ['#234a99', '#b6ceff']]]);
  assert.deepEqual([...readRemapPairs('--color-bg: light-dark(#f2f5fb, #0e0f16); --action-fg: light-dark(#FFF, #16213a); --unmapped: light-dark(#000, #fff);', { 'color-bg': 'canvas', 'action-fg': 'action-text' })],
    [['canvas', ['#f2f5fb', '#0e0f16']], ['action-text', ['#ffffff', '#16213a']]]);
  assert.deepEqual(readShellBlocks(':root { color-scheme:light; --shell-paper:#f2f5fb; --shell-scheme:light; }\n:root[data-wb-theme=dark] { color-scheme:dark; --shell-paper:#0e0f16; --shell-scheme:dark; }'),
    { light: { paper: '#f2f5fb' }, dark: { paper: '#0e0f16' } });
});
