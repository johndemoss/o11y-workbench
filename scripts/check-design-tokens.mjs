#!/usr/bin/env node
// Keep the app's design-token copies equal to docs/design-system/tokens.css, and keep Light as adopted.
// The reference is not loaded by the product: the Dashboard, the shell and the Pipeline Prototyper each
// carry a copy of its light-dark() pairs. This check fails when a copy drifts from the reference, or
// when a Light half changes. Changing Light is deliberate: update LIGHT below in the same commit.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The adopted Light half of every reference pair. */
export const LIGHT = {
  canvas: '#f2f5fb', surface: '#ffffff', panel: '#eaf0fa', text: '#182338', muted: '#4c5d78', divider: '#cbd6e7',
  'control-border': '#7688a6', focus: '#2057c5', wordmark: '#98550c', 'action-fill': '#1f59cf', 'action-hover': '#1949ae',
  'action-text': '#ffffff', 'selection-fill': '#dfebff', 'selection-text': '#1b3e88', 'traces-fill': '#e4edff', 'traces-text': '#234a99',
  'logs-fill': '#efe8fb', 'logs-text': '#59358e', 'metrics-fill': '#e0f0f5', 'metrics-text': '#175671', 'current-fill': '#e2f3e9',
  'current-text': '#225638', 'stale-fill': '#fff0cc', 'stale-text': '#694900', 'removed-fill': '#f8e5da', 'removed-text': '#8d391d',
  'error-fill': '#f9e6ec', 'error-text': '#8a284b',
};
/** The shell's Light values; muted, control and accent are its own, the rest follow the reference. */
export const SHELL_LIGHT = { paper: '#f2f5fb', surface: '#ffffff', text: '#182338', muted: '#53647e', line: '#cbd6e7', control: '#7586a7', accent: '#174db1', brand: '#98550c' };

/** Shell token -> reference role (the dark block follows the reference). */
const SHELL_ROLES = { paper: 'canvas', surface: 'surface', text: 'text', muted: 'muted', line: 'divider', control: 'control-border', accent: 'focus', brand: 'wordmark' };
/** Pipeline Prototyper remaps: CSS variable -> reference role. */
const GRAPH_ROLES = {
  'color-bg': 'canvas', 'color-surface': 'surface', 'color-surface-2': 'panel', 'color-surface-hover': 'selection-fill',
  'color-border': 'divider', 'color-text': 'text', 'color-text-secondary': 'muted', 'focus': 'focus',
  'color-error-text': 'error-text', 'color-error-bg': 'error-fill', 'color-warning-text': 'stale-text', 'color-warning-bg': 'stale-fill',
  'color-success-text': 'current-text', 'color-success-bg': 'current-fill', 'action-bg': 'action-fill', 'action-fg': 'action-text',
  'selection-bg': 'selection-fill', 'selection-fg': 'selection-text', 'graph-control-border': 'control-border',
  'graph-traces': 'traces-text', 'graph-logs': 'logs-text', 'graph-metrics': 'metrics-text',
};
const RESULTS_ROLES = {
  'color-bg': 'canvas', 'color-surface': 'surface', 'color-surface-hover': 'panel', 'color-text': 'text', 'color-text-secondary': 'muted',
  'color-border': 'divider', 'control-border': 'control-border', 'focus': 'focus', 'color-info-bg': 'selection-fill', 'color-info-text': 'selection-text',
  'color-success-bg': 'current-fill', 'color-success-text': 'current-text', 'color-warning-bg': 'stale-fill', 'color-warning-text': 'stale-text',
  'color-error-bg': 'error-fill', 'color-error-text': 'error-text', 'removed-bg': 'removed-fill', 'removed-text': 'removed-text',
};

export const TOKEN_FILES = {
  reference: 'docs/design-system/tokens.css',
  dashboard: 'internal/server/web/styles.css',
  shell: 'internal/server/web/assets/workbench-shell.css',
  graph: 'pipeline-ui/src/App.svelte',
  results: 'pipeline-ui/src/lib/ResultsView.svelte',
  swimlanes: 'pipeline-ui/src/lib/Swimlane.svelte',
};
const EXPECTED_REFERENCE_PAIRS = Object.keys(LIGHT).length;
// Distinct reference roles per copy: the Dashboard has every pair but the wordmark (its shell carries it);
// the graph remap's --color-surface-hover and --selection-bg share the selection-fill role.
const EXPECTED_ROLES = { dashboard: 27, graph: 21, results: 18, swimlanes: 6 };

const normalize = (hex) => {
  let h = hex.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(h)) h = '#' + [...h.slice(1)].map((c) => c + c).join('');
  return h;
};

/** `--wb-<name>: light-dark(<light>, <dark>)` pairs in a stylesheet, as name -> [light, dark]. */
export function readReferencePairs(css) {
  const pairs = new Map();
  for (const [, name, light, dark] of css.matchAll(/--wb-([\w-]+):\s*light-dark\(([^,]+),\s*(#[0-9a-fA-F]{3,6})\s*\)/g)) {
    pairs.set(name, [normalize(light), normalize(dark)]);
  }
  return pairs;
}

/** light-dark() pairs of a remap file, resolved to reference roles: role -> [light, dark]. */
export function readRemapPairs(css, roles) {
  const pairs = new Map();
  for (const [, variable, light, dark] of css.matchAll(/(--[\w-]+):\s*light-dark\(([^,]+),\s*(#[0-9a-fA-F]{3,6})\s*\)/g)) {
    const role = roles[variable.replace(/^--/, '')];
    if (role) pairs.set(role, [normalize(light), normalize(dark)]);
  }
  return pairs;
}

/** The shell's two theme blocks: name -> value for `--shell-<name>`. */
export function readShellBlocks(css) {
  const blocks = { light: {}, dark: {} };
  for (const [, theme, body] of css.matchAll(/:root(?:\[data-wb-theme=(dark)\])?\s*\{([^}]*)\}/g)) {
    const target = theme === 'dark' ? blocks.dark : blocks.light;
    for (const [, name, value] of body.matchAll(/--shell-(\w+):(#[0-9a-fA-F]{3,6})/g)) target[name] = normalize(value);
  }
  return blocks;
}

/**
 * Compare every copy with the reference. Returns the problems; an empty list means every copy matches
 * and Light is as adopted.
 */
export function checkDesignTokens(root) {
  const read = (key) => readFileSync(resolve(root, TOKEN_FILES[key]), 'utf8');
  const reference = readReferencePairs(read('reference'));
  const problems = [];
  if (reference.size !== EXPECTED_REFERENCE_PAIRS) {
    problems.push(`${TOKEN_FILES.reference}: ${reference.size} light-dark() pairs, expected ${EXPECTED_REFERENCE_PAIRS}`);
  }
  for (const [name, [light]] of reference) {
    if (name in LIGHT && light !== normalize(LIGHT[name])) {
      problems.push(`${TOKEN_FILES.reference}: --wb-${name} Light is ${light}, adopted ${normalize(LIGHT[name])} (update LIGHT in scripts/check-design-tokens.mjs deliberately)`);
    }
  }
  const compare = (key, pairs, expected = null, onlyReference = false) => {
    const roles = onlyReference ? [...pairs].filter(([role]) => reference.has(role)) : [...pairs];
    if (expected && roles.length !== expected) problems.push(`${TOKEN_FILES[key]}: ${roles.length} pairs matched the reference, expected ${expected}`);
    for (const [role, [light, dark]] of roles) {
      const ref = reference.get(role);
      if (!ref) { problems.push(`${TOKEN_FILES[key]}: no reference token --wb-${role}`); continue; }
      if (light !== ref[0]) problems.push(`${TOKEN_FILES[key]}: ${role} Light ${light} differs from the reference ${ref[0]}`);
      if (dark !== ref[1]) problems.push(`${TOKEN_FILES[key]}: ${role} Tokyo Night ${dark} differs from the reference ${ref[1]}`);
    }
  };
  // The Dashboard also carries its own waterfall depth and error-bar pairs; they have no reference token.
  compare('dashboard', readReferencePairs(read('dashboard')), EXPECTED_ROLES.dashboard, true);
  compare('graph', readRemapPairs(read('graph'), GRAPH_ROLES), EXPECTED_ROLES.graph);
  compare('results', readRemapPairs(read('results'), RESULTS_ROLES), EXPECTED_ROLES.results);
  const swimlanes = new Map();
  const swim = read('swimlanes');
  for (const [, signal, fillLight, fillDark, inkLight, inkDark] of swim.matchAll(/swimlane--(\w+) \{ --fill: light-dark\(([^,]+), (#[0-9a-fA-F]{3,6})\); --ink: light-dark\(([^,]+), (#[0-9a-fA-F]{3,6})\)\s*;?\s*\}/g)) {
    swimlanes.set(`${signal}-fill`, [normalize(fillLight), normalize(fillDark)]);
    swimlanes.set(`${signal}-text`, [normalize(inkLight), normalize(inkDark)]);
  }
  compare('swimlanes', swimlanes, EXPECTED_ROLES.swimlanes);
  const shell = readShellBlocks(read('shell'));
  for (const [name, role] of Object.entries(SHELL_ROLES)) {
    const ref = reference.get(role);
    if (!ref) { problems.push(`${TOKEN_FILES.shell}: no reference token --wb-${role}`); continue; }
    if (shell.dark[name] !== ref[1]) problems.push(`${TOKEN_FILES.shell}: --shell-${name} Tokyo Night ${shell.dark[name]} differs from the reference ${ref[1]}`);
    if (shell.light[name] !== normalize(SHELL_LIGHT[name])) {
      problems.push(`${TOKEN_FILES.shell}: --shell-${name} Light ${shell.light[name]}, adopted ${normalize(SHELL_LIGHT[name])} (update SHELL_LIGHT deliberately)`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const problems = checkDesignTokens(process.argv[2] ?? '.');
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    process.exitCode = 1;
  } else {
    console.log('design tokens: every copy matches docs/design-system/tokens.css; Light as adopted');
  }
}
