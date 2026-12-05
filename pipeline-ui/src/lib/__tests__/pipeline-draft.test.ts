import { describe, it, expect } from 'vitest'
import {
  DRAFT_KEY, PIPELINE_SHAPE, authoredKey, clearDraft, draftKey, parseDraft, readDraft, writeDraft,
  type DraftAuthoringState, type DraftStorage,
} from '../pipeline-draft'
import { defaultPipeline } from '../pipeline-defaults'
import { exportPipelinesToYamlLocal } from '../export-yaml'

/** A Storage stand-in; vitest runs in node, where localStorage does not exist. */
function memoryStorage(initial: Record<string, string> = {}): DraftStorage & { dump(): Record<string, string> } {
  const entries = new Map(Object.entries(initial))
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value) },
    removeItem: (key) => { entries.delete(key) },
    dump: () => Object.fromEntries(entries),
  }
}

const state: DraftAuthoringState = {
  pipelines: {
    traces: {
      stages: [{ id: 'stage-1', type: 'transform', processor_ref: 'transform/stage-1' }],
      processors: { 'transform/stage-1': { statements: ['set(name, "x")'] } },
      receivers: ['otlp'],
      exporters: ['debug'],
      receiver_configs: { otlp: { protocols: { grpc: {} } } },
      exporter_configs: { debug: {} },
    },
    logs: defaultPipeline(),
    metrics: defaultPipeline(),
  },
  yaml: 'stages:\n  - id: stage-1\n    type: transform\n',
  quick: { type: 'filter', statements: 'kind == "SpanKind"', signal: 'logs' },
  activeTab: 'quick',
  selectedSignal: 'logs',
}

describe('pipeline draft storage', () => {
  it('round-trips the authoring state', () => {
    const storage = memoryStorage()
    writeDraft(state, storage, 1_700_000_000_000)

    const restored = readDraft(storage)
    expect(restored).toEqual({
      kind: 'restored',
      draft: { schema: PIPELINE_SHAPE, savedAt: 1_700_000_000_000, ...state },
    })
    expect(Object.keys(storage.dump())).toEqual([DRAFT_KEY])
  })

  it('normalizes restored lanes and serializes them without throwing', () => {
    const storage = memoryStorage()
    // A lane saved without infrastructure gets the product defaults back.
    writeDraft({ ...state, pipelines: { traces: state.pipelines.traces, logs: { stages: [], processors: {} }, metrics: defaultPipeline() } }, storage)
    const restored = readDraft(storage)
    expect(restored.kind).toBe('restored')
    if (restored.kind !== 'restored') return
    expect(restored.draft.pipelines.logs.receivers).toEqual(['otlp'])
    expect(() => exportPipelinesToYamlLocal(restored.draft.pipelines)).not.toThrow()
    expect(exportPipelinesToYamlLocal(restored.draft.pipelines)).toContain('stage-1')
  })

  it('ignores a draft saved under another shape, without applying any of it', () => {
    const stored = JSON.stringify({ ...state, schema: 'stage:id;pipeline:stages', savedAt: 1 })
    expect(parseDraft(stored)).toEqual({ kind: 'ignored', reason: 'schema' })
  })

  const invalidDraft = (patch: Record<string, unknown>) =>
    JSON.stringify({ schema: PIPELINE_SHAPE, savedAt: 1, ...state, ...patch })

  it.each([
    ['non-JSON text', '{not json'],
    ['JSON null', 'null'],
    ['an array', '[]'],
    ['a lane that is not an object', invalidDraft({ pipelines: { ...state.pipelines, traces: 'otlp' } })],
    ['a stage without an id', invalidDraft({ pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [{ type: 'transform', processor_ref: 'x' }] } } })],
    ['a stage with an unknown type', invalidDraft({ pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [{ id: 'a', type: 'export', processor_ref: 'x' }] } } })],
    ['a stage with an empty id', invalidDraft({ pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [{ id: '', type: 'transform', processor_ref: 'x' }] } } })],
    ['a lane that repeats a stage id', invalidDraft({ pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [{ id: 'a', type: 'transform', processor_ref: 'x' }, { id: 'a', type: 'filter', processor_ref: 'y' }] } } })],
    ['processors that are not objects', invalidDraft({ pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, processors: { bad: 1 } } } })],
    ['a Quick type outside the Quick tab', invalidDraft({ quick: { ...state.quick, type: 'exporter' } })],
    ['a YAML draft that is not text', invalidDraft({ yaml: 5 })],
    ['an unknown tab', invalidDraft({ activeTab: 'results' })],
    ['an unknown signal', invalidDraft({ selectedSignal: 'profiles' })],
    ['a missing savedAt', JSON.stringify({ schema: PIPELINE_SHAPE, ...state })],
  ])('ignores %s as invalid', (_name, stored) => {
    expect(parseDraft(stored)).toEqual({ kind: 'ignored', reason: 'invalid' })
  })
})

describe('nothing to restore', () => {
  it('reports an empty entry and an empty storage alike', () => {
    expect(parseDraft(null)).toEqual({ kind: 'ignored', reason: 'empty' })
    expect(readDraft(memoryStorage())).toEqual({ kind: 'ignored', reason: 'empty' })
  })

  it('works where localStorage does not exist', () => {
    expect(readDraft(null)).toEqual({ kind: 'ignored', reason: 'empty' })
    expect(() => writeDraft(state, null)).not.toThrow()
    expect(() => clearDraft(null)).not.toThrow()
  })

  it('stays quiet when storage refuses, as a full or blocked localStorage does', () => {
    const refuse = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('blocked') },
    }
    expect(readDraft(refuse)).toEqual({ kind: 'ignored', reason: 'empty' })
    expect(() => writeDraft(state, refuse)).not.toThrow()
    expect(() => clearDraft(refuse)).not.toThrow()
  })
})

describe('clearDraft', () => {
  it('removes the saved draft', () => {
    const storage = memoryStorage()
    writeDraft(state, storage)
    clearDraft(storage)
    expect(storage.getItem(DRAFT_KEY)).toBeNull()
    expect(readDraft(storage)).toEqual({ kind: 'ignored', reason: 'empty' })
  })
})

describe('draftKey and authoredKey', () => {
  it('draftKey is stable for equal state and changes with any saved field', () => {
    expect(draftKey(state)).toBe(draftKey({ ...state }))
    expect(draftKey(state)).not.toBe(draftKey({ ...state, selectedSignal: 'traces' }))
    expect(draftKey(state)).not.toBe(draftKey({ ...state, quick: { ...state.quick, statements: 'other' } }))
    expect(draftKey(state)).not.toBe(draftKey({ ...state, activeTab: 'graph' }))
    expect(draftKey(state)).not.toBe(draftKey({ ...state, yaml: null }))
    expect(draftKey(state)).not.toBe(draftKey({
      ...state,
      pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [] } },
    }))
  })

  it('authoredKey ignores the view and follows what the person wrote', () => {
    expect(authoredKey(state)).toBe(authoredKey({ ...state, activeTab: 'graph', selectedSignal: 'metrics' }))
    expect(authoredKey(state)).not.toBe(authoredKey({ ...state, yaml: null }))
    expect(authoredKey(state)).not.toBe(authoredKey({ ...state, quick: { ...state.quick, statements: 'other' } }))
    expect(authoredKey(state)).not.toBe(authoredKey({
      ...state,
      pipelines: { ...state.pipelines, traces: { ...state.pipelines.traces, stages: [] } },
    }))
  })

  it('both keys compare content, not the order a rebuild happened to write it in', () => {
    const lane = state.pipelines.traces
    const rebuilt = { exporters: lane.exporters, stages: lane.stages, processors: lane.processors, receivers: lane.receivers, receiver_configs: lane.receiver_configs, exporter_configs: lane.exporter_configs }
    const reordered = { ...state, pipelines: { logs: state.pipelines.logs, traces: rebuilt, metrics: state.pipelines.metrics } }
    expect(authoredKey(reordered)).toBe(authoredKey(state))
    expect(draftKey({ ...reordered, activeTab: state.activeTab, selectedSignal: state.selectedSignal })).toBe(draftKey(state))
  })
})
