<script lang="ts">
  import type { Pipeline, PipelineResult, Stage, ProcessorConfig, PipelinesBySignal, SignalType } from './lib/types'
  import { SIGNALS } from './lib/types'
  import Layout from './lib/Layout.svelte'
  import PipelineBuilder from './lib/PipelineBuilder.svelte'
  import SwimlaneFlowBuilder from './lib/SwimlaneFlowBuilder.svelte'
  import EditorPanel from './lib/EditorPanel.svelte'
  import StageEditor from './lib/StageEditor.svelte'
  import StageInspector from './lib/StageInspector.svelte'
  import RunSelector from './lib/RunSelector.svelte'
  import ResultsView from './lib/ResultsView.svelte'
  import ConfigImport from './lib/ConfigImport.svelte'
  import QuickTab from './lib/QuickTab.svelte'
  import { exportPipelinesToYaml, exportPipelinesToYamlLocal, downloadYaml } from './lib/export-yaml'
  import { withCollectorVersion } from './lib/collector-version'
  import { requestWeaverCheck, type WeaverCheckState } from './lib/weaver-check'
  import { defaultPipeline, normalizePipelines } from './lib/pipeline-defaults'
  import { authoredKey, clearDraft, defaultDraftState, readDraft, writeDraft, type DraftAuthoringState, type QuickDraft } from './lib/pipeline-draft'
  import { debounce } from './lib/debounce'
  import { dump } from 'js-yaml'
  import { tick } from 'svelte'

  // The authoring draft is restored whole before the first render, so a reload never flashes
  // the defaults. A draft that cannot be applied is announced once, then dropped.
  type DraftNotice = { kind: 'restored'; savedAt: number } | { kind: 'ignored'; reason: 'schema' | 'invalid' }
  const restored = readDraft()
  const start = restored.kind === 'restored' ? restored.draft : defaultDraftState()
  /** Why this visit starts from a saved draft, or why it could not; the first authored change clears it. */
  let draftNotice = $state<DraftNotice | null>(
    restored.kind === 'restored' ? { kind: 'restored', savedAt: restored.draft.savedAt }
    : restored.reason === 'empty' ? null : { kind: 'ignored', reason: restored.reason })
  if (restored.kind === 'ignored' && restored.reason !== 'empty') clearDraft()
  let pipelinesBySignal: PipelinesBySignal = $state(start.pipelines)
  let selectedSignal: SignalType = $state(start.selectedSignal)
  let pipeline = $derived(pipelinesBySignal[selectedSignal] || defaultPipeline())
  let result: PipelineResult | null = $state(null)
  let resultError: string | undefined = $state(undefined)
  let originalData: unknown = $state(null)
  let selectedRunPayload: unknown = $state(null)
  let showImport: boolean = $state(false)
  let importGeneration = 0
  let importHandler = $state<(p: PipelinesBySignal, yaml: string) => void>(() => {})
  function openImport() {
    const generation = ++importGeneration
    importHandler = (p, yaml) => { if (generation === importGeneration) handleImport(p, yaml) }
    showImport = true
  }
  function closeImport() {
    importGeneration++
    showImport = false
  }
  let pipelineYaml: string = $state('')
  let authoredYaml = $state<string | null>(start.yaml)
  let draftReady = $state(true)
  let quickYaml = $state('')
  let quickType = $state<QuickDraft['type']>(start.quick.type)
  let quickStatements = $state(start.quick.statements)
  let quickSignal = $state<SignalType>(start.quick.signal)
  let executedSource = $state<'quick' | 'pipeline' | 'graph'>('graph')
  let resultSignal = $state<SignalType>('traces')
  let activeTab: 'quick' | 'pipeline' | 'graph' = $state(start.activeTab)
  let graphYaml = $derived(exportPipelinesToYamlLocal(pipelinesBySignal))
  let executableYaml = $derived(activeTab === 'graph' && authoredYaml !== null ? authoredYaml : pipelineYaml)
  /** Modal editor for Quick/Pipeline tabs only — Graph uses persistent StageInspector. */
  let editingStage: { stage: Stage; processor: ProcessorConfig; signal: SignalType } | null = $state(null)
  let selectedNodeId: string | null = $state(null)
  let yamlOpen = $state(false)
  let panelHeight = $state(320)
  let isCollapsed = $state(true)
  let savedHeight = $state(300)
  let resultsDialog: HTMLDialogElement | undefined = $state()
  let fillViewportButton: HTMLButtonElement | undefined = $state()
  let viewportOpen = $state(false)
  /** YAML fingerprint captured at last successful execute — config edits mark results stale. */
  let executedYaml = $state<string | null>(null)
  /** Run/signal identity captured at last successful execute. */
  let executedRunId = $state<string | null>(null)
  let executedSignal = $state<SignalType | null>(null)
  /** Check with Weaver card for the last successful execute; every new Execute clears it. */
  let weaverCheck: WeaverCheckState | null = $state(null)
  let weaverGeneration = 0
  let selections = $state<Record<'quick' | 'pipeline' | 'graph', { runId: string; signal: SignalType }>>({
    quick: { runId: '', signal: 'traces' },
    graph: { runId: '', signal: 'traces' },
    pipeline: { runId: '', signal: 'traces' },
  })

  type InspectorSelection =
    | { kind: 'stage'; stage: Stage; processor: ProcessorConfig; signal: SignalType }
    | { kind: 'receiver'; name: string }
    | null

  let inspectorSelection = $state<InspectorSelection>(null)
  let highlightedReceiver = $derived.by(() => {
    const sel = inspectorSelection
    return sel?.kind === 'receiver' ? sel.name : null
  })
  let resultsStale = $derived(!!result && (
    selections[activeTab].runId !== executedRunId ||
    selections[activeTab].signal !== executedSignal ||
    (executedYaml !== null && (executedSource === 'quick' ? quickYaml : executedSource === 'graph' ? authoredYaml ?? graphYaml : yamlStringify(pipelinesBySignal[resultSignal])) !== executedYaml)
  ))
  let selectedResultStageId = $derived.by(() => {
    const sel = inspectorSelection
    return sel?.kind === 'stage' ? sel.stage.id : null
  })

  function toggleCollapse() {
    if (!isCollapsed) { savedHeight = panelHeight; isCollapsed = true }
    else { isCollapsed = false; panelHeight = savedHeight }
  }

  function openResultsViewport() {
    isCollapsed = false
    viewportOpen = true
  }

  function closeResultsViewport() {
    if (resultsDialog?.open) resultsDialog.close()
    else viewportOpen = false
  }

  async function onResultsDialogClose() {
    viewportOpen = false
    await tick()
    fillViewportButton?.focus()
  }

  $effect(() => {
    if (!viewportOpen) return
    const dialog = resultsDialog
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
  })

  function handleResizeStart(e: MouseEvent) {
    e.preventDefault()
    savedHeight = panelHeight
    if (isCollapsed) isCollapsed = false
    const startY = e.clientY
    const startHeight = panelHeight
    const graphShell = (e.target as HTMLElement).closest('.graph-shell') as HTMLElement | null
    function onMouseMove(e: MouseEvent) {
      if (!graphShell) return
      const delta = startY - e.clientY
      const newHeight = Math.max(120, Math.min(graphShell.clientHeight - 120, startHeight + delta))
      if (newHeight <= 120) { if (!isCollapsed) { savedHeight = panelHeight; isCollapsed = true } }
      else { if (isCollapsed) isCollapsed = false; panelHeight = newHeight }
    }
    function onMouseUp() { window.removeEventListener('mousemove', onMouseMove); window.removeEventListener('mouseup', onMouseUp) }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  // ─── Draft ─────────────────────────────────────────────────────────────────
  /** A copy, not the live state: the debounced save writes what was authored when it was scheduled. */
  function draftSnapshot(): DraftAuthoringState {
    return {
      pipelines: $state.snapshot(pipelinesBySignal),
      yaml: authoredYaml,
      quick: { type: quickType, statements: quickStatements, signal: quickSignal },
      activeTab,
      selectedSignal,
    }
  }
  /** The authored key this tab last saved or restored: an unchanged one is not written again. */
  let lastAuthoredKey = authoredKey(draftSnapshot())
  /** The notice stays until the person authors something; a tab or signal switch is not an edit. */
  const startAuthoredKey = authoredKey(draftSnapshot())
  /** The default pipeline is what a fresh visit shows, so it is never saved as a draft. */
  const defaultsAuthoredKey = authoredKey(defaultDraftState())
  let pendingDraft: DraftAuthoringState | null = null
  const saveDraft = debounce(() => {
    if (pendingDraft) writeDraft(pendingDraft)
    pendingDraft = null
  }, 300)

  /** A view switch is not a save. It only keeps the view current on this tab's own draft: the
   *  snapshot still waiting to be written, or the saved one when no other tab authored since. */
  function keepDraftView(snapshot: DraftAuthoringState) {
    const view = { activeTab: snapshot.activeTab, selectedSignal: snapshot.selectedSignal }
    if (pendingDraft) {
      pendingDraft = { ...pendingDraft, ...view }
      return
    }
    const stored = readDraft()
    if (stored.kind !== 'restored' || authoredKey(stored.draft) !== lastAuthoredKey) return
    if (stored.draft.activeTab === view.activeTab && stored.draft.selectedSignal === view.selectedSignal) return
    const { pipelines, yaml, quick, savedAt } = stored.draft
    writeDraft({ pipelines, yaml, quick, ...view }, undefined, savedAt)
  }

  let draftNoticeText = $derived.by(() => {
    if (draftNotice?.kind === 'restored') return `Draft restored from your last visit · ${formatSavedAt(draftNotice.savedAt)}`
    if (draftNotice?.kind === 'ignored') return draftNotice.reason === 'schema'
      ? 'Your saved draft came from another version of the Workbench and was not restored. The default pipeline is shown.'
      : 'Your saved draft could not be read, so the default pipeline is shown.'
    return ''
  })

  function formatSavedAt(savedAt: number): string {
    const saved = new Date(savedAt)
    const sameDay = saved.toDateString() === new Date().toDateString()
    return saved.toLocaleString([], sameDay
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }

  $effect(() => {
    const snapshot = draftSnapshot()
    const authored = authoredKey(snapshot)
    if (authored !== startAuthoredKey) draftNotice = null
    // An unready YAML draft is mid-change; the last synced snapshot stays saved.
    if (!draftReady) return
    // Only an authored change is saved; a view change alone may touch this tab's own draft, never another tab's.
    if (authored === lastAuthoredKey) {
      keepDraftView(snapshot)
      return
    }
    const previous = lastAuthoredKey
    lastAuthoredKey = authored
    if (authored === defaultsAuthoredKey) {
      // The defaults are never a draft. Undoing everything drops the draft this tab
      // itself saved, never one another tab saved since.
      saveDraft.cancel()
      pendingDraft = null
      const stored = readDraft()
      if (stored.kind === 'restored' && authoredKey(stored.draft) === previous) clearDraft()
      return
    }
    pendingDraft = snapshot
    saveDraft()
  })

  $effect(() => {
    // A reload or closed tab inside the debounce window still saves the latest snapshot.
    const flush = () => {
      saveDraft.cancel()
      if (pendingDraft) writeDraft(pendingDraft)
      pendingDraft = null
    }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  })

  let resetDialog: HTMLDialogElement | undefined = $state()
  function resetToDefault() {
    const empty = defaultDraftState()
    pipelinesBySignal = empty.pipelines
    authoredYaml = null
    draftReady = true
    quickType = empty.quick.type
    quickStatements = empty.quick.statements
    quickSignal = empty.quick.signal
    selectedSignal = empty.selectedSignal
    inspectorSelection = null
    selectedNodeId = null
    editingStage = null
    clearResults()
    // Nothing is saved until the next authored change: a tab or signal switch alone is not one.
    lastAuthoredKey = authoredKey(draftSnapshot())
    saveDraft.cancel()
    pendingDraft = null
    clearDraft()
    draftNotice = null
  }

  function clearResults() {
    result = null
    resultError = undefined
    executedYaml = null
    clearWeaverCheck()
  }

  function clearWeaverCheck() {
    weaverCheck = null
    weaverGeneration++
  }

  /** Re-runs the executed pipeline and diffs Weaver's findings on its final output. */
  async function checkWithWeaver() {
    if (executedYaml === null || executedRunId === null || executedSignal === null) return
    const generation = ++weaverGeneration
    weaverCheck = { phase: 'running' }
    const outcome = await requestWeaverCheck(executedRunId, executedSignal, executedYaml)
    // A new Execute or a newer check owns the card now; drop the late response.
    if (generation !== weaverGeneration) return
    weaverCheck = outcome
  }

  function handleResultStageSelect(stageId: string | null) {
    if (!stageId || !result) return
    for (const sig of SIGNALS) {
      const stage = pipelinesBySignal[sig].stages.find((s) => s.id === stageId)
      if (stage) {
        inspectorSelection = {
          kind: 'stage',
          stage,
          processor: pipelinesBySignal[sig].processors[stage.processor_ref] ?? {},
          signal: sig,
        }
        selectedNodeId = stage.id
        return
      }
    }
  }

  function handlePipelinesChange(p: PipelinesBySignal, fromEditor = false) {
    if (!fromEditor) authoredYaml = null
    pipelinesBySignal = normalizePipelines(p, pipelinesBySignal)
    // Keep inspector bound to current stage identity after graph sync
    if (inspectorSelection?.kind === 'stage') {
      const selected = inspectorSelection
      const sig = selected.signal
      const stage = pipelinesBySignal[sig].stages.find((s) => s.id === selected.stage.id)
      if (!stage) {
        inspectorSelection = null
        return
      }
      inspectorSelection = {
        kind: 'stage',
        stage,
        processor: pipelinesBySignal[sig].processors[stage.processor_ref] ?? {},
        signal: sig,
      }
    }
  }

  function handleNodeSelected(nodeId: string | null) {
    selectedNodeId = nodeId
    if (!nodeId) {
      inspectorSelection = null
      return
    }

    // Infra receiver ids: infra-{signal}-receiver-{name}
    const recvMatch = /^infra-[^-]+-receiver-(.+)$/.exec(nodeId)
    if (recvMatch || nodeId.includes('-receiver-')) {
      const name = recvMatch?.[1] ?? resolveReceiverName(nodeId)
      inspectorSelection = { kind: 'receiver', name }
      return
    }

    for (const sig of SIGNALS) {
      const p = pipelinesBySignal[sig]
      const stage = p.stages.find((s) => s.id === nodeId || s.processor_ref === nodeId)
      if (stage) {
        inspectorSelection = {
          kind: 'stage',
          stage,
          processor: p.processors[stage.processor_ref] ?? {},
          signal: sig,
        }
        return
      }
    }
  }

  function resolveReceiverName(nodeId: string): string {
    // Prefer an actual shared receiver name present across pipelines
    const names = new Set<string>()
    for (const sig of SIGNALS) {
      for (const r of pipelinesBySignal[sig]?.receivers ?? []) names.add(r)
    }
    for (const n of names) {
      if (nodeId.includes(n)) return n
    }
    return [...names][0] ?? 'otlp'
  }

  async function handleExport() {
    if (!draftReady) {
      alert('Synchronize or resync the YAML draft before downloading.')
      return
    }
    if (authoredYaml !== null) {
      downloadYaml('pipeline-config.yaml', authoredYaml)
      return
    }
    const snapshot = graphYaml
    try {
      const yaml = await exportPipelinesToYaml(pipelinesBySignal)
      if (draftReady && authoredYaml === null && snapshot === graphYaml) downloadYaml('pipeline-config.yaml', yaml)
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    }
  }
  function handlePipelineChange(p: Pipeline) {
    handlePipelinesChange({ ...pipelinesBySignal, [selectedSignal]: p })
  }
  function handleValidate(p: Pipeline) {
    if (activeTab === 'graph' && !draftReady) {
      alert('Synchronize or resync the YAML draft before validation.')
      return
    }
    const body = activeTab === 'graph' ? executableYaml : yamlStringify(p)
    const url = activeTab === 'graph'
      ? withCollectorVersion('/api/ottl/pipeline/validate')
      : withCollectorVersion(`/api/ottl/pipeline/validate?signal=${encodeURIComponent(selectedSignal)}`)
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-yaml' }, body })
      .then(r => r.json()).then(d => alert(d.valid ? 'Pipeline is valid!' : 'Validation errors:\n' + (d.errors || []).join('\n')))
      .catch(e => alert('Validation failed: ' + e.message))
  }
  function handleRunSelect(source: 'quick' | 'pipeline' | 'graph', runId: string, payload: unknown, sig: SignalType) {
    selections[source] = { runId, signal: sig }
    selectedRunPayload = payload
    if (source !== 'quick') selectedSignal = sig
  }
  function handleExecuteResult(r: PipelineResult | null, err?: string, _runId?: string, originalPayload?: unknown, submittedYaml?: string, submittedSignal?: SignalType, source: 'quick' | 'pipeline' | 'graph' = activeTab) {
    clearWeaverCheck()
    result = r
    resultError = err
    if (!r) {
      executedYaml = null
      return
    }
    originalData = originalPayload !== undefined ? originalPayload : selectedRunPayload
    executedYaml = submittedYaml ?? null
    executedSource = source
    resultSignal = submittedSignal ?? selectedSignal
    executedRunId = _runId ?? null
    executedSignal = submittedSignal ?? selectedSignal
  }
  function handleImport(p: PipelinesBySignal, yaml: string) {
    handlePipelinesChange(p, true)
    authoredYaml = yaml
    draftReady = true
    const withStages = (['traces', 'logs', 'metrics'] as SignalType[]).find(s => (pipelinesBySignal[s]?.stages?.length ?? 0) > 0)
    if (withStages) selectedSignal = withStages
    closeImport()
    if (activeTab !== 'graph') activeTab = 'graph'
  }
  function handleNodeEdit(data: { stage: Stage; processor: ProcessorConfig; signal: SignalType }) {
    // Graph: persistent inspector. Other tabs: modal.
    if (activeTab === 'graph') {
      const stage = pipelinesBySignal[data.signal].stages.find((item) => item.id === data.stage.id) ?? data.stage
      const processor = pipelinesBySignal[data.signal].processors[stage.processor_ref] ?? data.processor
      inspectorSelection = { kind: 'stage', stage, processor, signal: data.signal }
      selectedNodeId = data.stage.id
      return
    }
    editingStage = data
  }
  function handleInspectorStageUpdate(s: Stage) {
    if (inspectorSelection?.kind !== 'stage') return
    const sig = inspectorSelection.signal
    const prev = inspectorSelection.stage
    authoredYaml = null
    if (s.type !== prev.type) s = renameStageProcessor(sig, prev, s)
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: {
        ...pipelinesBySignal[sig],
        stages: pipelinesBySignal[sig].stages.map(st => st.id === prev.id ? s : st),
      },
    }
    inspectorSelection = {
      kind: 'stage',
      stage: s,
      processor: pipelinesBySignal[sig].processors[s.processor_ref] ?? inspectorSelection.processor,
      signal: sig,
    }
  }
  function handleInspectorProcessorUpdate(c: ProcessorConfig) {
    if (inspectorSelection?.kind !== 'stage') return
    const sig = inspectorSelection.signal
    authoredYaml = null
    const ref = inspectorSelection.stage.processor_ref
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: {
        ...pipelinesBySignal[sig],
        processors: { ...pipelinesBySignal[sig].processors, [ref]: c },
      },
    }
    inspectorSelection = { ...inspectorSelection, processor: c }
  }

  function handleInspectorMove(direction: 'left' | 'right') {
    const sel = inspectorSelection
    if (sel?.kind !== 'stage') return
    const sig = sel.signal
    const stages = [...pipelinesBySignal[sig].stages]
    authoredYaml = null
    const idx = stages.findIndex((s) => s.id === sel.stage.id)
    if (idx < 0) return
    const swapWith = direction === 'left' ? idx - 1 : idx + 1
    if (swapWith < 0 || swapWith >= stages.length) return
    ;[stages[idx], stages[swapWith]] = [stages[swapWith], stages[idx]]
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: { ...pipelinesBySignal[sig], stages },
    }
  }

  function handleInspectorRemove() {
    const sel = inspectorSelection
    if (sel?.kind !== 'stage') return
    const sig = sel.signal
    authoredYaml = null
    const id = sel.stage.id
    const ref = sel.stage.processor_ref
    const stages = pipelinesBySignal[sig].stages.filter((s) => s.id !== id)
    const processors = { ...pipelinesBySignal[sig].processors }
    const stillUsed = stages.some((s) => s.processor_ref === ref)
    if (!stillUsed) delete processors[ref]
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: { ...pipelinesBySignal[sig], stages, processors },
    }
    inspectorSelection = null
    selectedNodeId = null
    clearResults()
  }
  function handleStageUpdate(s: Stage) {
    const sig = editingStage!.signal
    authoredYaml = null
    if (s.type !== editingStage!.stage.type) s = renameStageProcessor(sig, editingStage!.stage, s)
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: { ...pipelinesBySignal[sig], stages: pipelinesBySignal[sig].stages.map(st => st.id === editingStage!.stage.id ? s : st) }
    }
    editingStage = { ...editingStage!, stage: s }
  }
  function handleStageProcessorUpdate(c: ProcessorConfig) {
    const sig = editingStage!.signal
    authoredYaml = null
    pipelinesBySignal = {
      ...pipelinesBySignal,
      [sig]: { ...pipelinesBySignal[sig], processors: { ...pipelinesBySignal[sig].processors, [editingStage!.stage.processor_ref]: c } }
    }
    editingStage = { ...editingStage!, processor: c }
  }
  function yamlStringify(p: Pipeline): string {
    let out = 'stages:\n'
    for (const s of p.stages) out += `  - id: ${s.id}\n    type: ${s.type}\n    processor_ref: ${s.processor_ref}\n${s.error_mode ? `    error_mode: ${s.error_mode}\n` : ''}`
    out += 'processors:\n'
    for (const [k, v] of Object.entries(p.processors)) {
      if (v && typeof v === 'object' && Object.keys(v).length > 0) {
        const lines = dump(v, { indent: 2, noRefs: true, sortKeys: false }).trimEnd().split('\n')
        out += `  ${k}:\n`
        for (const l of lines) out += `    ${l}\n`
      } else out += `  ${k}: {}\n`
    }
    return out
  }

  function renameStageProcessor(sig: SignalType, previous: Stage, next: Stage): Stage {
    const used = new Set(SIGNALS.flatMap(signal => Object.keys(pipelinesBySignal[signal].processors)))
    const suffix = previous.processor_ref.includes('/') ? previous.processor_ref.slice(previous.processor_ref.indexOf('/') + 1) : previous.id
    const base = `${next.type}/${suffix}`
    let ref = base
    for (let n = 2; used.has(ref); n++) ref = `${base}_${n}`
    const lane = pipelinesBySignal[sig]
    const processors = { ...lane.processors, [ref]: lane.processors[previous.processor_ref] ?? {} }
    if (!lane.stages.some(stage => stage.id !== previous.id && stage.processor_ref === previous.processor_ref)) delete processors[previous.processor_ref]
    pipelinesBySignal = { ...pipelinesBySignal, [sig]: { ...lane, processors } }
    return { ...next, processor_ref: ref }
  }

  $effect(() => {
    pipelineYaml = activeTab === 'graph' ? graphYaml : yamlStringify(pipeline)
  })
</script>

{#snippet draftNote()}
  {#if draftNotice}<p class="draft-note" role="status" data-od-id="draft-status">{draftNoticeText}</p>{/if}
{/snippet}

<Layout {activeTab} onTabChange={(t) => { if (draftReady) activeTab = t; else alert('Synchronize or resync the YAML draft before switching tabs.') }}>
  {#if activeTab === 'quick'}
    <QuickTab bind:statements={quickStatements} bind:stageType={quickType} bind:signal={quickSignal} headingNote={draftNote} ondraft={(yaml) => quickYaml = yaml} onrunselect={(id, payload, signal) => handleRunSelect('quick', id, payload, signal)} onresult={(r, e, id, payload, yaml, signal) => handleExecuteResult(r, e, id, payload, yaml, signal, 'quick')} />
  {:else if activeTab === 'graph'}
    <div class="graph-shell">
      <header class="author-heading"><span>PIPELINE / AUTHORING</span><h2>Edit the pipeline</h2>{@render draftNote()}</header>
      <div class="layout" class:yaml-closed={!yamlOpen} class:inspecting={!!inspectorSelection} id="layout">
        <EditorPanel
          pipelines={pipelinesBySignal}
          yaml={executableYaml}
          graphYaml={pipelineYaml}
          {selectedNodeId}
          bind:open={yamlOpen}
          onPipelinesChange={(p) => handlePipelinesChange(p, true)}
          onDraftChange={(text, ready) => { authoredYaml = text; draftReady = ready }}
        />
        <div class="workspace" inert={!draftReady}>
          <div class="canvas-wrapper">
            <SwimlaneFlowBuilder
              pipelines={pipelinesBySignal}
              {result}
              {highlightedReceiver}
              {yamlOpen}
              onShowYaml={() => yamlOpen = true}
              onImport={openImport}
              onExport={handleExport}
              onReset={() => resetDialog?.showModal()}
              onNodeEdit={handleNodeEdit}
              onPipelinesChange={handlePipelinesChange}
              onNodeSelected={handleNodeSelected}
              onResultClear={clearResults}
            />
          </div>
        </div>
        {#if inspectorSelection}
        <div class="inspector-column" inert={!draftReady}>
        <StageInspector
          selection={inspectorSelection}
          pipelines={pipelinesBySignal}
          pipelineYaml={executableYaml}
          onupdate={handleInspectorStageUpdate}
          onupdateProcessor={handleInspectorProcessorUpdate}
          onMove={handleInspectorMove}
          onRemove={handleInspectorRemove}
        />
        </div>
        {/if}
      </div>

      {#snippet executeResultsBody()}
        <div class="bottom-content" id="bottom-content">
          <section class="execute" data-od-id="execution-panel" aria-label="Execute">
            <h3 title="Captured run → current YAML">Execute</h3>
            <RunSelector pipelineYaml={executableYaml} disabled={!draftReady} bind:signal={selectedSignal} onresult={(r, e, id, payload, yaml, signal) => handleExecuteResult(r, e, id, payload, yaml, signal, 'graph')} onrunselect={(id, payload, signal) => handleRunSelect('graph', id, payload, signal)} />
          </section>
          <section class="results" data-od-id="stage-results">
            <ResultsView
              {result}
              {executedRunId}
              error={resultError}
              {originalData}
              signal={resultSignal}
              stale={resultsStale}
              selectedStageId={selectedResultStageId}
              onSelectStage={handleResultStageSelect}
              {weaverCheck}
              onCheckWithWeaver={checkWithWeaver}
            />
          </section>
        </div>
      {/snippet}

      {#if viewportOpen}
        <dialog
          class="results-dialog"
          id="results-dialog"
          bind:this={resultsDialog}
          aria-label="Execute and results workspace"
          data-od-id="viewport-results"
          onclose={onResultsDialogClose}
        >
          <section class="panel bottom dialog-panel" data-od-id="execute-and-results">
            <div class="panel-head">
              <h2>Execute & Results</h2>
              <div class="toolbar">
                <button
                  type="button"
                  class="panel-max-btn"
                  onclick={closeResultsViewport}
                  data-od-id="maximize-results"
                >Exit viewport</button>
              </div>
            </div>
            {@render executeResultsBody()}
          </section>
        </dialog>
      {:else}
        <section
          class="panel bottom"
          class:collapsed={isCollapsed}
          style={isCollapsed ? undefined : `flex:0 0 auto;height:${panelHeight}px`}
          data-od-id="execute-and-results"
        >
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="resize-handle" onmousedown={handleResizeStart}></div>
          <div class="panel-head">
            <h2>Execute & Results</h2>
            <div class="toolbar">
              <button
                type="button"
                class="panel-max-btn"
                onclick={openResultsViewport}
                title="Fill viewport"
                bind:this={fillViewportButton}
                data-od-id="maximize-results"
                aria-haspopup="dialog"
              >Fill viewport</button>
              <button
                type="button"
                class="ghost"
                onclick={toggleCollapse}
                aria-expanded={!isCollapsed}
                aria-controls="bottom-content"
                data-od-id="toggle-results"
              >{isCollapsed ? 'Expand' : 'Collapse'}</button>
            </div>
          </div>
          {#if !isCollapsed}
            {@render executeResultsBody()}
          {/if}
        </section>
      {/if}
    </div>
  {:else}
    <PipelineBuilder {pipeline} signal={selectedSignal} pipelineYaml={pipelineYaml} headingNote={draftNote} onValidate={handleValidate} onImport={openImport} onchange={handlePipelineChange}>
      {#snippet signalBar()}
        <div class="signal-bar">
          <label for="signal-select">Signal</label>
          <select id="signal-select" bind:value={selectedSignal}>
            <option value="traces">traces</option>
            <option value="logs">logs</option>
            <option value="metrics">metrics</option>
          </select>
        </div>
      {/snippet}
    </PipelineBuilder>
    <section class="execution-section"><h2>Execute</h2><RunSelector {pipelineYaml} bind:signal={selectedSignal} onresult={(r, e, id, payload, yaml, signal) => handleExecuteResult(r, e, id, payload, yaml, signal, 'pipeline')} onrunselect={(id, payload, signal) => handleRunSelect('pipeline', id, payload, signal)} /></section>
  {/if}
  {#if activeTab !== 'graph'}
    <section class="results-section"><h2>Results</h2><ResultsView {result} {executedRunId} error={resultError} {originalData} stale={resultsStale} signal={resultSignal} {weaverCheck} onCheckWithWeaver={checkWithWeaver} /></section>
  {/if}
  {#if showImport}
    <div
      class="modal-overlay"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      onclick={(e) => { if (e.target === e.currentTarget) closeImport() }}
      onkeydown={(e) => e.key === 'Escape' && closeImport()}
    >
      <div class="modal"><ConfigImport onimport={importHandler} oncancel={closeImport} /><button class="btn-close" onclick={closeImport}>Close</button></div>
    </div>
  {/if}
  {#if editingStage !== null && activeTab !== 'graph'}
    <div
      class="modal-overlay"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      onclick={(e) => { if (e.target === e.currentTarget) editingStage = null }}
      onkeydown={(e) => e.key === 'Escape' && (editingStage = null)}
    >
      <div class="modal">
        <StageEditor stage={editingStage.stage} processor={editingStage.processor} signal={editingStage.signal} pipelineYaml={yamlStringify(pipelinesBySignal[editingStage.signal])} onupdate={handleStageUpdate} onupdateProcessor={handleStageProcessorUpdate} />
        <button class="btn-close" onclick={() => editingStage = null}>Close</button>
      </div>
    </div>
  {/if}
  <dialog class="reset-dialog" bind:this={resetDialog} aria-labelledby="reset-draft-heading" aria-describedby="reset-draft-description" data-od-id="reset-draft-dialog">
    <form method="dialog" class="reset-modal">
      <h2 id="reset-draft-heading">Reset to default?</h2>
      <p id="reset-draft-description">Your saved draft is cleared: every stage in all three signals, the YAML draft and the Quick statements. Results are cleared too.</p>
      <div class="reset-actions">
        <!-- svelte-ignore a11y_autofocus -->
        <button type="submit" value="cancel" class="ghost" autofocus>Cancel</button>
        <button type="submit" value="reset" class="danger" data-od-id="confirm-reset-draft" onclick={resetToDefault}>Reset to default</button>
      </div>
    </form>
  </dialog>
</Layout>

<style>
  .graph-shell {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: auto;
  }

  .author-heading { padding: 0 4px; color: var(--shell-text); }
  .author-heading span { font: 600 10px var(--font-mono); letter-spacing: .1em; color: var(--shell-muted); }
  .author-heading h2 { font-size: clamp(22px, 2vw, 32px); margin: 2px 0 0; }
  .draft-note { margin: 6px 0 0; font-size: 12px; line-height: 1.5; color: var(--shell-muted); }
  .inspector-column { min-height: 0; overflow: auto; background: var(--color-surface-2); border-inline-start: 1px solid var(--color-border); }
  /* One source for the design-system remap. Every scope sets color-scheme so light-dark() follows
     the shell's Theme select: the Graph shell (canvas, inspector, Execute & Results bar and its
     viewport dialog), the Quick/Pipeline body with its modals, the import dialog and the reset
     confirmation. ResultsView carries its own remap on .results-view, which overrides what it
     inherits from here. */
  .graph-shell,
  :global(.app-body.legacy),
  :global(.modal-overlay),
  .reset-dialog {
    color-scheme: var(--shell-scheme, light dark);
    --color-bg: light-dark(#f2f5fb, #0e0f16);
    --color-surface: light-dark(#fff, #1b1d2a);
    --color-surface-2: light-dark(#eaf0fa, #262a3d);
    --color-surface-hover: light-dark(#dfebff, #2a3b6e);
    --color-border: light-dark(#cbd6e7, #333a55);
    --color-text: light-dark(#182338, #eef1ff);
    --color-text-secondary: light-dark(#4c5d78, #9da9cd);
    --focus: light-dark(#2057c5, #7aa2f7);
    --color-info-text: var(--focus);
    --text-link: var(--focus);
    --color-error-text: light-dark(#8a284b, #ffc0d7);
    --color-error-bg: light-dark(#f9e6ec, #3d2539);
    --color-warning-text: light-dark(#694900, #f1cf82);
    --color-warning-bg: light-dark(#fff0cc, #3f3220);
    --color-success-text: light-dark(#225638, #a9e7c4);
    --color-success-bg: light-dark(#e2f3e9, #1f342d);
    --action-bg: light-dark(#1f59cf, #7aa2f7);
    --action-fg: light-dark(#fff, #16213a);
    /* Selection (checked chips and pills) is not an action: quieter than --action-bg, with a border. */
    --selection-bg: light-dark(#dfebff, #2a3b6e);
    --selection-fg: light-dark(#1b3e88, #e8eeff);
    --graph-control-border: light-dark(#7688a6, #6a77a2);
    --graph-traces: light-dark(#234a99, #b6ceff);
    --graph-logs: light-dark(#59358e, #dfc8ff);
    --graph-metrics: light-dark(#175671, #a9e4f5);
    color: var(--color-text);
  }

  /* Only control boundaries take the control-border token; ResultsView keeps its own. */
  .graph-shell :global(:is(button, input, select, textarea):not(.results-view *)),
  :global(.app-body.legacy) :global(:is(button, input, select, textarea):not(.results-view *)),
  :global(.modal-overlay) :global(:is(button, input, select, textarea)),
  .reset-dialog :is(button) {
    --color-border: var(--graph-control-border);
  }

  .reset-dialog {
    margin: auto;
    padding: 0;
    width: min(420px, calc(100vw - 32px));
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    background: var(--color-surface);
    color: var(--color-text);
  }

  .reset-dialog::backdrop { background: rgba(0, 0, 0, .4); }

  .reset-modal { padding: var(--space-lg); }
  .reset-modal h2 { font-size: var(--font-size-lg); margin: 0 0 8px; }
  .reset-modal p { margin: 0 0 16px; color: var(--color-text-secondary); }
  .reset-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .reset-actions button {
    min-height: 44px;
    padding: 0 14px;
    font-size: 13px;
    font-weight: 500;
    border-radius: var(--radius-md);
  }
  .reset-actions .danger { color: var(--color-error-text); border-color: var(--color-error-text); }

  .layout {
    display: grid;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    overflow: hidden;
    grid-template-columns: 360px minmax(0, 1fr);
    gap: 0;
    align-items: stretch;
    flex: 1 0 400px;
    min-height: 400px;
  }

  .layout.inspecting { grid-template-columns: 360px minmax(0, 1fr) 290px; }
  .layout.yaml-closed { grid-template-columns: minmax(0, 1fr); }
  .layout.yaml-closed.inspecting {
    grid-template-columns: minmax(0, 1fr) 290px;
  }

  .workspace {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .canvas-wrapper {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .panel.bottom {
    position: relative;
    display: flex;
    flex-direction: column;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    min-height: 0;
  }

  .panel.bottom:not(.dialog-panel):not(.collapsed) {
    max-height: max(160px, 60vh);
  }

  .panel.bottom.collapsed {
    flex: 0 0 auto;
  }

  .panel.bottom.collapsed .panel-head {
    padding-block: 2px 6px;
    min-height: 0;
    border: none;
  }

  .results-dialog {
    margin: 0;
    padding: 0;
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    background: var(--color-bg);
    color: var(--color-text);
    border: 0;
  }

  .results-dialog::backdrop {
    background: var(--color-bg);
  }

  .results-dialog .dialog-panel {
    margin: 0;
    border-radius: 0;
    min-height: 100%;
    height: 100%;
    border: 0;
  }

  .results-dialog .results {
    display: flex;
    flex-direction: column;
    padding: 24px;
  }

  .results-dialog .results > :global(.results-view) {
    flex: 1 0 auto;
  }

  :global(body:has(.results-dialog[open])) {
    overflow: hidden;
  }

  .panel.bottom .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--color-border);
    min-height: 58px;
    flex-shrink: 0;
  }

  .panel.bottom .panel-head h2 {
    font-size: 14px;
    margin: 0;
  }

  .panel.bottom .toolbar {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }

  .panel.bottom .toolbar button,
  .panel-max-btn {
    font-size: 12px;
    min-height: 44px;
  }

  .ghost {
    background: transparent;
  }

  .resize-handle {
    height: 8px;
    cursor: row-resize;
    flex-shrink: 0;
    position: relative;
    background: transparent;
  }

  .resize-handle:hover::after,
  .resize-handle:active::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 50%;
    transform: translateX(-50%);
    width: 40px;
    height: 2px;
    background: var(--color-primary);
    border-radius: 1px;
    opacity: .6;
  }

  .bottom-content {
    display: grid;
    grid-template-columns: minmax(220px, 250px) minmax(0, 1fr);
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .execute {
    padding: 12px;
    border-right: 1px solid var(--color-border);
    overflow: auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .execute h3 {
    margin: 0;
    font-size: 13px;
  }

  .results h3 {
    margin: 0 0 16px;
    font-size: 14px;
  }

  .results {
    padding: 16px;
    min-width: 0;
    overflow: auto;
  }

  .signal-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--color-text-secondary);
  }

  .signal-bar label {
    margin: 0;
    font-size: 12px;
  }

  .signal-bar select {
    width: auto;
    min-width: 120px;
    min-height: 44px;
    font-size: 13px;
  }

  /* The Execute controls keep the Graph column's width inside the full-width Builder column. */
  .execution-section :global(.run-selector) {
    max-width: 420px;
  }

  .execution-section,
  .results-section {
    margin-top: var(--space-xl);
    padding-top: var(--space-md);
    border-top: 1px solid var(--color-border);
  }

  .execution-section h2,
  .results-section h2 {
    font-size: var(--font-size-lg);
    font-weight: 600;
    margin: 0 0 12px 0;
    color: var(--color-text);
  }

  .modal-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,.4);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
  }

  .modal {
    background: var(--color-surface);
    border-radius: var(--radius-lg);
    padding: var(--space-lg);
    max-width: 700px;
    width: 90%;
    max-height: 80vh;
    overflow-y: auto;
  }

  .btn-close {
    margin-top: .75rem;
    padding: .4rem .9rem;
    background: var(--color-surface-hover);
    color: var(--color-text);
    border: none;
    border-radius: var(--radius-md);
    cursor: pointer;
    min-height: 44px;
  }

  @media (max-width: 1450px) {
    .layout.inspecting { grid-template-columns: minmax(0, 1fr) 290px; }
    .layout {
      grid-template-columns: minmax(0, 1fr);
      flex-basis: 612px;
      grid-template-rows: 200px minmax(400px, 1fr);
    }
    .layout.yaml-closed {
      flex-basis: 400px;
      grid-template-rows: minmax(400px, 1fr);
    }
    .layout :global(#yaml-panel) {
      grid-column: 1 / -1;
      width: 100% !important;
      min-height: 0;
      max-height: 200px;
    }
  }

  @media (max-width: 960px) {
    .layout, .layout.inspecting, .layout.yaml-closed.inspecting,
    .layout.yaml-closed {
      grid-template-columns: 1fr;
      flex-basis: auto;
      grid-template-rows: 200px 650px;
      grid-auto-rows: auto;
    }
    .layout.yaml-closed, .layout.yaml-closed.inspecting {
      flex-basis: auto;
      grid-template-rows: 650px;
    }
    .layout :global(.graph-workspace) {
      grid-template-rows: auto minmax(0, 1fr);
    }
    .layout :global(.palette) {
      width: 100%;
      min-height: 0;
    }
    .bottom-content {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(180px, auto) minmax(180px, 1fr);
      overflow: auto;
    }
    .execute {
      border-right: 0;
      border-bottom: 1px solid var(--color-border);
    }
    .results-dialog .bottom-content {
      display: flex;
      flex-direction: column;
    }
    .results-dialog .execute,
    .results-dialog .results {
      overflow: visible;
    }
    .results-dialog .execute {
      flex: none;
    }
    .results-dialog .results {
      flex: 1 0 auto;
    }
  }
</style>
