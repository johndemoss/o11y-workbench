import type { PipelinesBySignal, Pipeline, SignalType, Stage, StageType } from './types'
import { SIGNALS } from './types'
import { normalizePipelines } from './pipeline-defaults'
import { exportPipelinesToYamlLocal } from './export-yaml'

/**
 * The Prototyper's authoring draft, kept in the browser so a reload brings the
 * work back. Results, run selections and evidence are never part of it: a
 * restored draft must not change which run is in view or execute anything.
 */

/** Same prefix as the collector-version picker (`collector-version.ts`). */
export const DRAFT_KEY = 'o11y.pipeline_draft'

/**
 * Fingerprint of every field the draft relies on. Bump it when Stage, Pipeline
 * or the Quick authoring shape changes: a draft saved under another fingerprint
 * is ignored with a notice instead of half-applied.
 */
export const PIPELINE_SHAPE = [
  'stage:id,type,error_mode,processor_ref',
  'pipeline:stages,processors,receivers,exporters,receiver_configs,exporter_configs',
  'quick:type,statements,signal',
  'view:activeTab,selectedSignal',
].join(';')

export type AuthorTab = 'quick' | 'pipeline' | 'graph'

export interface QuickDraft {
  type: Extract<StageType, 'transform' | 'filter'>
  statements: string
  signal: SignalType
}

/** Everything a person authors, as App.svelte holds it. */
export interface DraftAuthoringState {
  pipelines: PipelinesBySignal
  /** The YAML editor's text while it owns the draft (synced); null when the graph owns it. */
  yaml: string | null
  quick: QuickDraft
  activeTab: AuthorTab
  selectedSignal: SignalType
}

export interface PipelineDraft extends DraftAuthoringState {
  schema: string
  savedAt: number
}

export type DraftRestore =
  | { kind: 'restored'; draft: PipelineDraft }
  | { kind: 'ignored'; reason: 'empty' | 'schema' | 'invalid' }

/** The part of `Storage` the draft uses, so tests can pass a plain object. */
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const STAGE_TYPES: ReadonlySet<string> = new Set(['transform', 'filter', 'receiver', 'exporter', 'connector'])
const QUICK_TYPES: ReadonlySet<string> = new Set(['transform', 'filter'])
const TABS: ReadonlySet<string> = new Set(['quick', 'pipeline', 'graph'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isConfigMap(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(isRecord)
}

function isStage(value: unknown): value is Stage {
  return isRecord(value) && typeof value.id === 'string' && value.id !== '' && typeof value.processor_ref === 'string'
    && typeof value.type === 'string' && STAGE_TYPES.has(value.type)
}

function isPipeline(value: unknown): value is Pipeline {
  if (!isRecord(value) || !Array.isArray(value.stages) || !value.stages.every(isStage)) return false
  // The graph uses the id as its node id, so a lane cannot repeat one.
  if (new Set(value.stages.map((stage) => stage.id)).size !== value.stages.length) return false
  if (!isConfigMap(value.processors)) return false
  for (const key of ['receivers', 'exporters'] as const) {
    if (value[key] !== undefined && !isStringArray(value[key])) return false
  }
  for (const key of ['receiver_configs', 'exporter_configs'] as const) {
    if (value[key] !== undefined && !isConfigMap(value[key])) return false
  }
  return true
}

function isSignal(value: unknown): value is SignalType {
  return typeof value === 'string' && (SIGNALS as string[]).includes(value)
}

/** A JSON text with sorted keys, so equal content compares equal however the state was built. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** The authoring state as a comparable string, to tell an edit from a re-render. */
export function draftKey(state: DraftAuthoringState): string {
  return canonical(state)
}

/** The authored part alone: a tab or signal switch changes the draft but not what the person wrote. */
export function authoredKey(state: DraftAuthoringState): string {
  return canonical([state.pipelines, state.yaml, state.quick])
}

export function serializeDraft(state: DraftAuthoringState, savedAt: number): string {
  return JSON.stringify({ schema: PIPELINE_SHAPE, savedAt, ...state } satisfies PipelineDraft)
}

/**
 * Validates a stored draft. A draft is applied whole or not at all: its shape
 * must match, every lane must be a pipeline the graph can render, and the
 * restored lanes must go through the same normalize and serialization path as
 * an import.
 */
export function parseDraft(raw: string | null): DraftRestore {
  const invalid: DraftRestore = { kind: 'ignored', reason: 'invalid' }
  if (raw === null || raw === '') return { kind: 'ignored', reason: 'empty' }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return invalid
  }
  if (!isRecord(value)) return invalid
  if (value.schema !== PIPELINE_SHAPE) return { kind: 'ignored', reason: 'schema' }
  if (!isRecord(value.pipelines) || typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return invalid
  const lanes: Partial<PipelinesBySignal> = {}
  for (const signal of SIGNALS) {
    const lane = value.pipelines[signal]
    if (lane === undefined) continue
    if (!isPipeline(lane)) return invalid
    lanes[signal] = lane
  }
  let pipelines: PipelinesBySignal
  try {
    pipelines = normalizePipelines(lanes)
    exportPipelinesToYamlLocal(pipelines)
  } catch {
    return invalid
  }
  const quick = value.quick
  if (!isRecord(quick) || typeof quick.type !== 'string' || !QUICK_TYPES.has(quick.type)
    || typeof quick.statements !== 'string' || !isSignal(quick.signal)) return invalid
  if (value.yaml !== null && typeof value.yaml !== 'string') return invalid
  if (typeof value.activeTab !== 'string' || !TABS.has(value.activeTab)) return invalid
  if (!isSignal(value.selectedSignal)) return invalid
  return {
    kind: 'restored',
    draft: {
      schema: PIPELINE_SHAPE,
      savedAt: value.savedAt,
      pipelines,
      yaml: value.yaml,
      quick: { type: quick.type as QuickDraft['type'], statements: quick.statements, signal: quick.signal },
      activeTab: value.activeTab as AuthorTab,
      selectedSignal: value.selectedSignal,
    },
  }
}

function browserStorage(): DraftStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readDraft(storage: DraftStorage | null = browserStorage()): DraftRestore {
  if (!storage) return { kind: 'ignored', reason: 'empty' }
  try {
    return parseDraft(storage.getItem(DRAFT_KEY))
  } catch {
    return { kind: 'ignored', reason: 'empty' }
  }
}

/** Save failures (private mode, quota) stay quiet, as the collector-version picker's do. */
export function writeDraft(state: DraftAuthoringState, storage: DraftStorage | null = browserStorage(), savedAt = Date.now()): void {
  if (!storage) return
  try {
    storage.setItem(DRAFT_KEY, serializeDraft(state, savedAt))
  } catch {
    /* ignore */
  }
}

export function clearDraft(storage: DraftStorage | null = browserStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(DRAFT_KEY)
  } catch {
    /* ignore */
  }
}

/** The state a person starts from when nothing is restored. */
export function defaultDraftState(): DraftAuthoringState {
  return {
    pipelines: normalizePipelines({}),
    yaml: null,
    quick: { type: 'transform', statements: '', signal: 'traces' },
    activeTab: 'graph',
    selectedSignal: 'traces',
  }
}
