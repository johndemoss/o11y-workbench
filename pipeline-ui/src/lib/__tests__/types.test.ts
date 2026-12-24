import { describe, it, expect } from 'vitest'
import type { SignalType, PipelinesBySignal, StageDiff } from '../types'
import { SIGNALS, SIGNAL_COLORS } from '../types'

describe('multi-signal types', () => {
  it('SignalType accepts only traces/logs/metrics', () => {
    const valid: SignalType[] = ['traces', 'logs', 'metrics']
    expect(valid).toHaveLength(3)
  })

  it('SIGNALS has exactly 3 entries', () => {
    expect(SIGNALS).toHaveLength(3)
    expect(SIGNALS).toContain('traces')
    expect(SIGNALS).toContain('logs')
    expect(SIGNALS).toContain('metrics')
  })

  it('SIGNAL_COLORS has entries for all signals', () => {
    for (const s of SIGNALS) {
      expect(SIGNAL_COLORS[s]).toBeDefined()
      expect(SIGNAL_COLORS[s].border).toBeTruthy()
      expect(SIGNAL_COLORS[s].bg).toBeTruthy()
      expect(SIGNAL_COLORS[s].tag).toBeTruthy()
      expect(SIGNAL_COLORS[s].label).toBeTruthy()
    }
  })

  it('PipelinesBySignal is a Record<SignalType, Pipeline>', () => {
    const p: PipelinesBySignal = {
      traces: { stages: [], processors: {} },
      logs: { stages: [], processors: {} },
      metrics: { stages: [], processors: {} }
    }
    expect(p.traces.stages).toEqual([])
  })

  it('models generic signal diffs', () => {
    const diff: StageDiff = {
      stage_index: 0, signal: 'logs', input_count: 1, output_count: 1,
      added: [], removed: [],
      modified: [{ id: 'log-1', status: 'modified', changes: [
        { field: 'resource.attributes.environment', type: 'changed', before: 'dev', after: 'prod' },
      ] }],
    }
    expect(diff.modified[0].changes?.[0].field).toContain('resource')
  })
})
