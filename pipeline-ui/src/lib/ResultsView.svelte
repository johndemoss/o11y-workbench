<script lang="ts">
  import {
    buildStageUnifiedDiffsLazy,
    computeUnifiedDiff,
    formatJSON,
    highlightJSON,
  } from './diff'
  import type { PipelineResult, StageDiff, SignalType } from './types'
  import type { WeaverCheckState } from './weaver-check'
  import DiffPanel from './DiffPanel.svelte'
  import WeaverFindings from './WeaverFindings.svelte'

  let {
    result,
    error,
    originalData,
    executedRunId = null,
    stale = false,
    signal = 'traces',
    selectedStageId = null,
    onSelectStage,
    weaverCheck = null,
    onCheckWithWeaver,
  }: {
    result: PipelineResult | null
    error?: string
    originalData?: unknown
    executedRunId?: string | null
    stale?: boolean
    signal?: SignalType
    selectedStageId?: string | null
    onSelectStage?: (stageId: string | null) => void
    /** Owned by App; cleared by every new Execute. */
    weaverCheck?: WeaverCheckState | null
    onCheckWithWeaver?: () => void
  } = $props()

  let weaverRunning = $derived(weaverCheck?.phase === 'running')

  let resultView: 'records' | 'payload' | 'final' = $state('records')
  let compareMode: 'split' | 'changes' = $state('changes')
  let payloadScope: 'stage' | 'pipeline' = $state('stage')
  let diffView: 'inline' | 'unified' = $state('inline')
  let diffExpandedStages: Set<number> = $state(new Set())
  let selectedIndex = $state(0)

  let stageDiff: StageDiff | null = $state(null)
  let diffIdentity = $state.raw<{
    result: PipelineResult
    input: unknown
    signal: SignalType
    stageIndex: number
  } | null>(null)
  let loadingDiff = $state(false)
  let diffError = $state<string | null>(null)

  $effect(() => {
    if (!result?.stages?.length) {
      selectedIndex = 0
      return
    }
    if (selectedStageId) {
      const idx = result.stages.findIndex((s) => s.stage_id === selectedStageId)
      if (idx >= 0) selectedIndex = idx
    }
    if (selectedIndex >= result.stages.length) selectedIndex = result.stages.length - 1
  })

  $effect(() => {
    const currentSignal = signal
    const input = originalData
    const index = selectedIndex
    if (!result?.stages?.length) {
      diffIdentity = null
      stageDiff = null
      diffError = null
      loadingDiff = false
      return
    }
    const stage = result.stages[index]
    if (!stage) {
      diffIdentity = null
      stageDiff = null
      return
    }
    const before = index === 0 ? (input ?? null) : result.stages[index - 1]?.intermediate_data
    const after = stage.intermediate_data
    if (before == null || after == null) {
      diffIdentity = null
      stageDiff = null
      diffError = null
      loadingDiff = false
      return
    }
    const currentResult = result
    const stageIndex = stage.stage_index
    const current = () =>
      !cancelled &&
      result === currentResult &&
      originalData === input &&
      signal === currentSignal &&
      selectedIndex === index
    let cancelled = false
    async function fetchStageDiff() {
      loadingDiff = true
      diffIdentity = null
      stageDiff = null
      diffError = null
      try {
        const res = await fetch(`/api/ottl/pipeline/diff?signal=${encodeURIComponent(currentSignal)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stage_index: stageIndex,
            before_data: before,
            after_data: after,
          }),
        })
        if (!current()) return
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
          if (!current()) return
          throw new Error(errBody.error || `Request failed with status ${res.status}`)
        }
        const diff: StageDiff = await res.json()
        if (!current()) return
        if (diff.stage_index !== stageIndex) {
          throw new Error(`Diff response stage_index mismatch: got ${diff.stage_index}, want ${stageIndex}`)
        }
        diffIdentity = { result: currentResult, input, signal: currentSignal, stageIndex }
        stageDiff = diff
      } catch (e) {
        if (!current()) return
        diffError = e instanceof Error ? e.message : 'Failed to compute stage diff'
        stageDiff = null
      } finally {
        if (current()) loadingDiff = false
      }
    }
    fetchStageDiff()
    return () => { cancelled = true }
  })

  const unifiedDiffCache = buildStageUnifiedDiffsLazy()

  $effect(() => {
    void result
    void originalData
    void signal
    void selectedIndex
    unifiedDiffCache.clear()
    diffExpandedStages = new Set()
  })

  function onDiffExpandChange(stageIndex: number, expanded: boolean) {
    const next = new Set(diffExpandedStages)
    if (expanded) next.add(stageIndex)
    else next.delete(stageIndex)
    diffExpandedStages = next
  }

  function toggleView() {
    diffView = diffView === 'inline' ? 'unified' : 'inline'
  }

  function getUnifiedDiff(stageIndex: number) {
    if (!result) return []
    const before =
      stageIndex === 0 ? originalData ?? null : result.stages[stageIndex - 1]?.intermediate_data
    const after = result.stages[stageIndex]?.intermediate_data
    return unifiedDiffCache.get(stageIndex, before, after, {
      expanded: diffExpandedStages.has(stageIndex),
      unified: diffView === 'unified',
    })
  }

  function stageBefore(index: number): unknown | undefined {
    if (!result) return undefined
    if (index === 0) return originalData ?? undefined
    return result.stages[index - 1]?.intermediate_data
  }

  function stageAfter(index: number): unknown | undefined {
    return result?.stages[index]?.intermediate_data
  }

  let unit = $derived(signal === 'traces' ? 'spans' : signal === 'logs' ? 'log records' : 'metric data points')
  let selectedStage = $derived(result?.stages[selectedIndex] ?? null)
  let selectedDiff = $derived.by((): StageDiff | undefined =>
    selectedStage &&
      diffIdentity?.result === result &&
      diffIdentity.input === originalData &&
      diffIdentity.signal === signal &&
      diffIdentity.stageIndex === selectedStage.stage_index &&
      stageBefore(selectedIndex) != null &&
      stageAfter(selectedIndex) != null
      ? stageDiff ?? undefined
      : undefined,
  )

  let payloadBefore = $derived.by(() => {
    if (!result) return undefined
    if (payloadScope === 'pipeline') return originalData
    return stageBefore(selectedIndex)
  })

  let payloadAfter = $derived.by(() => {
    if (!result) return undefined
    if (payloadScope === 'pipeline') return result.final_data
    return stageAfter(selectedIndex)
  })

  let payloadLines = $derived.by(() => {
    if (payloadBefore == null || payloadAfter == null) return null
    return computeUnifiedDiff(payloadBefore, payloadAfter)
  })

  function selectStage(index: number) {
    selectedIndex = index
    const id = result?.stages[index]?.stage_id ?? null
    onSelectStage?.(id)
  }

  function setResultView(next: 'records' | 'payload' | 'final') {
    resultView = next
  }

  function onViewKey(e: KeyboardEvent, key: 'records' | 'payload' | 'final') {
    const keys: Array<'records' | 'payload' | 'final'> = ['records', 'payload', 'final']
    let idx = keys.indexOf(key)
    if (e.key === 'ArrowRight') idx = (idx + 1) % 3
    else if (e.key === 'ArrowLeft') idx = (idx + 2) % 3
    else if (e.key === 'Home') idx = 0
    else if (e.key === 'End') idx = 2
    else return
    e.preventDefault()
    setResultView(keys[idx])
    document.getElementById(`view-${keys[idx]}`)?.focus()
  }

  function downloadJSON(data: unknown, filename: string) {
    const json = JSON.stringify(data, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  function formatDuration(ns: number): string {
    if (ns < 1000) return `${ns}ns`
    if (ns < 1_000_000) return `${(ns / 1000).toFixed(2)}µs`
    if (ns < 1_000_000_000) return `${(ns / 1_000_000).toFixed(2)}ms`
    return `${(ns / 1_000_000_000).toFixed(3)}s`
  }
</script>

<div class="results-view" data-od-id="stage-results">
  <div class="result-top">
    <div>
      {#if result && !error}
        <p class="input-context">Executed input · <code>{executedRunId ?? 'Run unavailable'}</code> · {signal}</p>
        <h3>Pipeline output · {result.final_span_count} {result.final_span_count === 1 ? unit.slice(0, -1) : unit}</h3>
      {:else}
        <h3>Pipeline results</h3>
      {/if}
    </div>
    <span
      class="badge"
      class:warn={stale && !error}
      class:err={!!error}
      class:ok={!!result && !stale && !error}
      id="freshness"
      role="status"
      aria-live="polite"
    >
      {#if error}
        Execution error
      {:else if !result}
        No execution evidence
      {:else if stale}
        Input or configuration changed · results out of date
      {:else}
        Executed · evidence current
      {/if}
    </span>
  </div>

  {#if error}
    <div class="error-box">{error}</div>
  {:else if !result}
    <div class="empty-state">Execute a pipeline to see Collector results. No mock evidence is shown.</div>
  {:else}
    {#if stale}
      <div class="status warn" role="status">
        These results still show the previous execution. Re-execute to refresh evidence.
      </div>
    {/if}

    <div class="stage-tabs" aria-label="Select stage evidence">
      {#each result.stages as stage, i}
        <button
          type="button"
          aria-pressed={selectedIndex === i}
          onclick={() => selectStage(i)}
        >
          {String(i + 1).padStart(2, '0')} · {stage.stage_id}
        </button>
      {/each}
    </div>

    <div class="result-views" role="tablist" aria-label="Result views" data-od-id="result-view-tabs">
      <button
        type="button"
        id="view-records"
        role="tab"
        aria-selected={resultView === 'records'}
        tabindex={resultView === 'records' ? 0 : -1}
        aria-controls="records-panel"
        data-od-id="records-tab"
        onclick={() => setResultView('records')}
        onkeydown={(e) => onViewKey(e, 'records')}
      >Per-record changes</button>
      <button
        type="button"
        id="view-payload"
        role="tab"
        aria-selected={resultView === 'payload'}
        tabindex={resultView === 'payload' ? 0 : -1}
        aria-controls="payload-panel"
        data-od-id="payload-diff-tab"
        onclick={() => setResultView('payload')}
        onkeydown={(e) => onViewKey(e, 'payload')}
      >Full-payload diff</button>
      <button
        type="button"
        id="view-final"
        role="tab"
        aria-selected={resultView === 'final'}
        tabindex={resultView === 'final' ? 0 : -1}
        aria-controls="final-panel"
        data-od-id="final-result-tab"
        onclick={() => setResultView('final')}
        onkeydown={(e) => onViewKey(e, 'final')}
      >Final result</button>
    </div>

    {#if loadingDiff}
      <div class="diff-loading">Computing stage diffs…</div>
    {/if}
    {#if diffError}
      <div class="diff-error-box"><strong>Diff computation failed:</strong> {diffError}</div>
    {/if}

    {#if resultView === 'records'}
      <div id="records-panel" role="tabpanel" aria-labelledby="view-records" data-od-id="record-comparison">
        {#if !selectedStage}
          <p class="unavailable">No stage selected.</p>
        {:else}
          <div class="comparison-bar">
            <div>
              {#if selectedDiff}
                <h3 class="outcome">
                  {#if signal === 'metrics'}Metric series · {/if}
                  <span class:changed={selectedDiff.modified.length > 0}>{selectedDiff.modified.length} modified</span> ·
                  <span class:changed={selectedDiff.added.length > 0}>{selectedDiff.added.length} added</span> ·
                  <span class:removed={selectedDiff.removed.length > 0}>{selectedDiff.removed.length} removed</span>
                </h3>
              {/if}
              <p class="stage-flow">Stage {selectedIndex + 1} · {selectedStage.input_span_count} → {selectedStage.output_span_count} {unit} · {formatDuration(selectedStage.duration_ns)}</p>
            </div>
            <div class="mode" aria-label="Comparison view">
              <button
                type="button"
                aria-pressed={compareMode === 'split'}
                data-od-id="before-after-mode"
                onclick={() => compareMode = 'split'}
              >Before / after</button>
              <button
                type="button"
                aria-pressed={compareMode === 'changes'}
                data-od-id="changes-only-mode"
                onclick={() => compareMode = 'changes'}
              >Inline changes</button>
            </div>
          </div>

          {#if compareMode === 'split'}
            {#if stageBefore(selectedIndex) === undefined || stageAfter(selectedIndex) === undefined}
              <div class="unavailable" role="status">
                Stage before/after payloads are unavailable. The backend did not supply
                intermediate_data{selectedIndex === 0 ? ' and/or original input' : ''} for this stage.
              </div>
            {:else}
              <div class="compare">
                <div>
                  <h4>Before · stage input</h4>
                  <pre class="code">{@html highlightJSON(formatJSON(stageBefore(selectedIndex)))}</pre>
                </div>
                <div>
                  <h4>After · stage output</h4>
                  <pre class="code">{@html highlightJSON(formatJSON(stageAfter(selectedIndex)))}</pre>
                </div>
              </div>
            {/if}
          {:else if selectedDiff}
            {#key result}
            {#key selectedIndex}
            {#key selectedDiff}
            <DiffPanel
              stageDiff={selectedDiff}
              unifiedDiff={getUnifiedDiff(selectedIndex)}
              stageIndex={selectedIndex}
              {diffView}
              onToggleView={toggleView}
              onExpandChange={(expanded) => onDiffExpandChange(selectedIndex, expanded)}
            />
            {/key}
            {/key}
            {/key}
          {:else if !loadingDiff && !diffError}
            <div class="unavailable" role="status">
              Per-record change evidence is unavailable for this stage.
            </div>
          {/if}

          {#if selectedStage.errors?.length}
            <div class="stage-errors">
              {#each selectedStage.errors as err}
                <div class="stage-error">{err}</div>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
    {:else if resultView === 'payload'}
      <div id="payload-panel" role="tabpanel" aria-labelledby="view-payload" data-od-id="full-payload-diff">
        <div class="scope-control">
          <label for="diff-scope">Compare</label>
          <select id="diff-scope" bind:value={payloadScope} data-od-id="payload-diff-scope">
            <option value="stage">Selected stage input → output</option>
            <option value="pipeline">Pipeline input → final result</option>
          </select>
        </div>
        {#if payloadLines === null}
          <div class="unavailable" role="status">
            Full-payload unified diff is unavailable for this scope. Missing
            {payloadScope === 'pipeline' ? 'original input and/or final_data' : 'stage intermediate_data / original input'}.
          </div>
        {:else}
          <p class="record-label" id="payload-caption">
            {payloadScope === 'pipeline'
              ? 'Pipeline input → final output · complete payload'
              : `${selectedStage?.stage_id ?? 'stage'} · complete stage input → output`}
          </p>
          <pre class="code payload-code" aria-label="Unified full payload diff">
{#each payloadLines as line}<span class="diff-line" class:diff-added={line.type === 'add'} class:diff-removed={line.type === 'remove'}><span class="diff-prefix">{line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}</span><span class="diff-text">{line.text}</span>
</span>{/each}</pre>
          <p class="provenance">Full OTLP JSON envelope · + added / − removed · unchanged context retained. Large comparisons may show a nonminimal removed/added middle to bound work.</p>
        {/if}
      </div>
    {:else}
      <div id="final-panel" role="tabpanel" aria-labelledby="view-final" data-od-id="final-result">
        <div class="comparison-bar">
          <h3>Final Result Data</h3>
          <div class="final-actions">
            <button
              type="button"
              id="check-with-weaver"
              data-od-id="check-with-weaver"
              onclick={onCheckWithWeaver}
              disabled={weaverRunning || result.final_data === undefined}
            >Check with Weaver</button>
            {#if result.final_data !== undefined}
              <button
                type="button"
                id="export-result"
                data-od-id="export-final-result"
                onclick={() => downloadJSON(result.final_data, 'pipeline-result.json')}
              >Export JSON</button>
            {/if}
          </div>
        </div>
        {#if result.final_data === undefined}
          <div class="unavailable" role="status">
            Final output is unavailable — execute did not return final_data.
          </div>
        {:else}
          <p class="record-label">
            Pipeline output · {result.final_span_count} {unit} · {result.stages.length} stages
          </p>
          {#if weaverCheck}
            <WeaverFindings check={weaverCheck} {signal} />
          {/if}
          <pre class="code payload-code">{@html highlightJSON(formatJSON(result.final_data))}</pre>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .results-view {
    /* Keep the design reference palette inside the evidence surface. */
    color-scheme: var(--shell-scheme, light dark);
    --color-bg: light-dark(#f2f5fb, #0e0f16);
    --color-surface: light-dark(#ffffff, #1b1d2a);
    --color-surface-hover: light-dark(#eaf0fa, #262a3d);
    --color-text: light-dark(#182338, #eef1ff);
    --color-text-secondary: light-dark(#4c5d78, #9da9cd);
    --color-border: light-dark(#cbd6e7, #333a55);
    --control-border: light-dark(#7688a6, #6a77a2);
    --focus: light-dark(#2057c5, #7aa2f7);
    --color-info-bg: light-dark(#dfebff, #2a3b6e);
    --color-info-text: light-dark(#1b3e88, #e8eeff);
    --color-success-bg: light-dark(#e2f3e9, #1f342d);
    --color-success-text: light-dark(#225638, #a9e7c4);
    --color-warning-bg: light-dark(#fff0cc, #3f3220);
    --color-warning-text: light-dark(#694900, #f1cf82);
    --color-error-bg: light-dark(#f9e6ec, #3d2539);
    --color-error-text: light-dark(#8a284b, #ffc0d7);
    --removed-bg: light-dark(#f8e5da, #3d272f);
    --removed-text: light-dark(#8d391d, #ffb18b);
    --font-mono: ui-monospace, 'Cascadia Mono', 'SFMono-Regular', Consolas, monospace;
    font-family: var(--font-family);
    font-size: 0.9375rem;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
    color: var(--color-text);
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    padding: clamp(0.75rem, 2vw, 1.5rem);
    min-width: 0;
  }
  .result-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
  }
  .result-top h3 {
    margin: 0;
    font-size: 1.25rem;
  }
  .input-context, .stage-flow { color: var(--color-text-secondary); font-size: 0.8125rem; margin: 0 0 0.25rem; }
  .input-context code { color: var(--color-text); }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 4px 8px;
    border-radius: 999px;
    font: 12px var(--font-mono);
    background: var(--color-info-bg);
    color: var(--color-info-text);
  }
  .badge.warn {
    background: var(--color-warning-bg);
    color: var(--color-warning-text);
  }
  .badge.err { background: var(--color-error-bg); color: var(--color-error-text); }
  .badge.ok {
    background: var(--color-success-bg);
    color: var(--color-success-text);
  }
  .status.warn {
    margin: 12px 0;
    padding: 12px;
    border-radius: var(--radius-md);
    background: var(--color-warning-bg);
    color: var(--color-warning-text);
    font-size: 12px;
  }
  .error-box {
    background: var(--color-error-bg);
    color: var(--color-error-text);
    border: 1px solid var(--color-error);
    padding: 12px;
    border-radius: var(--radius-md);
    margin-top: 12px;
  }
  .empty-state,
  .unavailable,
  .diff-loading {
    color: var(--color-text-secondary);
    padding: 16px 0;
    font-size: 12px;
  }
  .unavailable {
    border: 1px dashed var(--color-border);
    border-radius: var(--radius-md);
    padding: 12px;
    margin-top: 12px;
  }
  .diff-error-box {
    background: var(--color-error-bg);
    color: var(--color-error-text);
    border: 1px solid var(--color-error);
    padding: 12px;
    border-radius: var(--radius-md);
    margin: 12px 0;
  }
  .stage-tabs,
  .result-views,
  .mode {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin: 16px 0;
  }
  .result-views {
    border-bottom: 1px solid var(--color-border);
    gap: 4px;
  }
  .stage-tabs button,
  .mode button {
    font-size: 12px;
    min-height: 44px;
    background: var(--color-surface);
    border-color: var(--control-border);
  }
  .stage-tabs button[aria-pressed='true'],
  .mode button[aria-pressed='true'] {
    border-color: var(--focus);
    background: var(--color-surface-hover);
  }
  .mode button[aria-pressed='true'] {
    background: var(--color-info-bg);
    color: var(--color-info-text);
  }
  .result-views button {
    background: transparent;
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    font-size: 12px;
    min-height: 44px;
  }
  .result-views button[aria-selected='true'] {
    border-bottom-color: var(--focus);
    color: var(--color-info-text);
  }
  .comparison-bar,
  .scope-control {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .comparison-bar h3 {
    font-size: 1.25rem;
    margin: 0;
  }
  .comparison-bar .outcome { color: var(--color-text-secondary); font-size: 1rem; font-weight: 400; margin-bottom: 0.25rem; }
  .final-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .final-actions button {
    font-size: 12px;
    min-height: 44px;
    border-color: var(--control-border);
  }
  .outcome .changed, .outcome .removed { font-size: 1.25rem; font-weight: 650; color: var(--color-text); }
  .outcome .removed { color: var(--removed-text); }
  .scope-control label { margin: 0; }
  .scope-control select { width: auto; max-width: 100%; min-height: 44px; }
  .record-label {
    margin: 0 0 12px;
    font-size: 12px;
    color: var(--color-text-secondary);
  }
  .compare {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .compare > div { min-width: 0; }
  .compare h4 {
    font-size: 12px;
    font-weight: 500;
    color: var(--color-text-secondary);
    margin: 0 0 8px;
  }
  .code {
    padding: 12px;
    font: 12px/1.7 var(--font-mono);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    min-height: 160px;
    overflow: auto;
    margin: 0;
    white-space: pre-wrap;
  }
  .payload-code {
    white-space: pre;
    max-height: 540px;
  }
  .diff-line { display: flex; min-height: 1.5em; }
  .diff-prefix {
    width: 24px;
    flex-shrink: 0;
    color: var(--color-text-secondary);
    user-select: none;
  }
  .diff-added { background: var(--color-success-bg); }
  .diff-removed { background: var(--removed-bg); }
  .diff-added .diff-prefix { color: var(--color-success-text); }
  .diff-removed .diff-prefix { color: var(--removed-text); }
  /* highlightJSON supplies the spans; keep syntax colors local to result code. */
  .code :global(.json-key) { color: var(--color-info-text); }
  .code :global(.json-string) { color: var(--color-success-text); }
  .code :global(.json-number) { color: var(--removed-text); }
  .code :global(.json-bool) { color: var(--color-warning-text); }
  .code :global(.json-null) { color: var(--color-text-secondary); }
  .diff-text { white-space: pre; }
  .provenance {
    margin-top: 16px;
    font-size: 12px;
    color: var(--color-text-secondary);
  }
  .stage-errors { margin-top: 12px; }
  .stage-error {
    color: var(--color-error-text);
    background: var(--color-error-bg);
    padding: 8px;
    border-radius: 4px;
    margin-bottom: 4px;
    font-size: 12px;
  }
  @media (max-width: 960px) {
    .compare { grid-template-columns: minmax(0, 1fr); }
  }
</style>
