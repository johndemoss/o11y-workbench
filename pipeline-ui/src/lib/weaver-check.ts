import { withCollectorVersion } from './collector-version'
import type { SignalType, WeaverCheckResult } from './types'

/** What the Final result tab shows for the last Check with Weaver click. */
export type WeaverCheckState =
  | { phase: 'running' }
  | { phase: 'done'; result: WeaverCheckResult }
  | { phase: 'failed'; message: string }

/** Same request shape as execute: the executed pipeline YAML as the body, never a payload. */
export async function requestWeaverCheck(runId: string, signal: SignalType, yaml: string): Promise<WeaverCheckState> {
  try {
    const res = await fetch(
      withCollectorVersion(
        `/api/ottl/pipeline/weaver-check?run_id=${encodeURIComponent(runId)}&signal=${encodeURIComponent(signal)}`,
      ),
      { method: 'POST', headers: { 'Content-Type': 'application/x-yaml' }, body: yaml },
    )
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      return { phase: 'failed', message: data?.error || `Request failed with status ${res.status}` }
    }
    if (!data) {
      return { phase: 'failed', message: 'Weaver check returned no result' }
    }
    return { phase: 'done', result: data as WeaverCheckResult }
  } catch (e) {
    return { phase: 'failed', message: e instanceof Error ? e.message : 'Network error' }
  }
}
