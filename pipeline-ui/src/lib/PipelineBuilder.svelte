<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Pipeline, Stage, StageType, ProcessorConfig, SignalType } from './types'
  import StageEditor from './StageEditor.svelte'

  let { pipeline = { stages: [], processors: {} }, signal, pipelineYaml = '', onValidate, onImport, onchange, signalBar, headingNote }: {
    pipeline: Pipeline
    signal: SignalType
    pipelineYaml?: string
    onValidate?: (p: Pipeline) => void
    onImport?: () => void
    onchange?: (p: Pipeline) => void
    /** The Signal select lives in App.svelte; it sits in the heading row next to the actions. */
    signalBar?: Snippet
    /** A note under the heading, such as the restored-draft status (App.svelte). */
    headingNote?: Snippet
  } = $props()

  let dragIdx: number | null = $state(null)
  let dropIdx: number | null = $state(null)
  let deleteConfirmIdx: number | null = $state(null)

  function commit(next: Pipeline): void {
    if (onchange) onchange(next)
  }

  function addStage(): void {
    let next = 1
    while (pipeline.stages.some((stage) => stage.id === `stage-${next}`) ||
      `transform/stage-${next}` in pipeline.processors ||
      pipeline.stages.some((stage) => stage.processor_ref === `transform/stage-${next}`)) next++
    const id = `stage-${next}`
    const procName = `transform/${id}`
    commit({
      ...pipeline,
      stages: [...pipeline.stages, {
        id,
        type: 'transform' as StageType,
        processor_ref: procName,
      }],
      processors: { ...pipeline.processors, [procName]: {} },
    })
  }

  function removeStage(idx: number): void {
    const removed = pipeline.stages[idx]
    const stages = pipeline.stages.filter((_, i) => i !== idx)
    let processors = pipeline.processors
    if (!stages.some((stage) => stage.processor_ref === removed.processor_ref)) {
      const { [removed.processor_ref]: _, ...rest } = processors
      processors = rest
    }
    deleteConfirmIdx = null
    commit({ ...pipeline, stages, processors })
  }

  function updateStage(idx: number, stage: Stage): void {
    const prev = pipeline.stages[idx]
    let next = stage
    let processors = pipeline.processors
    const refType = prev.processor_ref.split('/')[0]
    if (refType !== stage.type) {
      const suffix = prev.processor_ref.split('/').slice(1).join('/') || prev.processor_ref
      let ref = `${stage.type}/${suffix}`
      if (ref !== prev.processor_ref && ref in processors) ref = `${ref}-${idx + 1}`
      const config = processors[prev.processor_ref] ?? {}
      const { [prev.processor_ref]: _, ...rest } = processors
      processors = { ...rest, [ref]: config }
      next = { ...stage, processor_ref: ref }
    }
    commit({ ...pipeline, processors, stages: pipeline.stages.map((s, i) => i === idx ? next : s) })
  }

  function updateProcessor(idx: number, config: ProcessorConfig): void {
    const stage = pipeline.stages[idx]
    commit({ ...pipeline, processors: { ...pipeline.processors, [stage.processor_ref]: config } })
  }

  function swapStages(a: number, b: number): void {
    const stages = [...pipeline.stages]
    const tmp = stages[a]
    stages[a] = stages[b]
    stages[b] = tmp
    commit({ ...pipeline, stages })
  }

  function moveUp(idx: number): void {
    if (idx === 0) return
    swapStages(idx, idx - 1)
  }

  function moveDown(idx: number): void {
    if (idx === pipeline.stages.length - 1) return
    swapStages(idx, idx + 1)
  }

  function onDragStart(e: DragEvent, idx: number): void {
    dragIdx = idx
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  }

  function onDragOver(e: DragEvent, idx: number): void {
    e.preventDefault()
    dropIdx = idx
  }

  function onDrop(): void {
    if (dragIdx === null || dropIdx === null || dragIdx === dropIdx) {
      dragIdx = null; dropIdx = null; return
    }
    const stages = [...pipeline.stages]
    const [moved] = stages.splice(dragIdx, 1)
    stages.splice(dropIdx, 0, moved)
    commit({ ...pipeline, stages })
    dragIdx = null; dropIdx = null
  }
</script>

<div class="pipeline-builder">
  <header class="builder-header">
    <span class="eyebrow">PIPELINE / BUILDER</span>
    <div class="builder-head-row">
      <h2>Stages for {signal}</h2>
      <div class="builder-tools">
        {@render signalBar?.()}
        <button type="button" onclick={() => onValidate?.(pipeline)} class="btn">Validate</button>
        <button type="button" onclick={() => onImport?.()} class="btn">Import Config</button>
      </div>
    </div>
    {@render headingNote?.()}
  </header>

  <div class="stage-list">
    {#if pipeline.stages.length === 0}
      <p class="empty-state">No stages yet. Click Add stage to begin.</p>
    {:else}
      {#each pipeline.stages as stage, idx (stage.id)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="stage-card-wrapper"
          draggable="true"
          ondragstart={(e) => onDragStart(e, idx)}
          ondragover={(e) => onDragOver(e, idx)}
          ondrop={onDrop}
          ondragend={() => { dragIdx = null; dropIdx = null }}
          class:drag-over={dropIdx === idx && dragIdx !== idx}
        >
          <div class="drag-handle" aria-hidden="true">⠿</div>
          <div class="move-buttons">
            <button type="button" onclick={() => moveUp(idx)} disabled={idx === 0} class="move-btn" title="Move up" aria-label="Move stage up">↑</button>
            <button type="button" onclick={() => moveDown(idx)} disabled={idx === pipeline.stages.length - 1} class="move-btn" title="Move down" aria-label="Move stage down">↓</button>
          </div>
          <StageEditor {stage} {signal} {pipelineYaml} processor={pipeline.processors[stage.processor_ref] || {}} onupdate={(s) => updateStage(idx, s)} onupdateProcessor={(c) => updateProcessor(idx, c)} />
          <button type="button" onclick={() => { deleteConfirmIdx = idx }} class="btn-delete" title="Delete stage" aria-label="Delete stage">✕</button>
          {#if deleteConfirmIdx === idx}
            <div class="delete-confirm" role="group" aria-label="Delete this stage">
              <span>Delete <strong>{stage.processor_ref || stage.id}</strong>?</span>
              <button type="button" onclick={() => removeStage(idx)} class="btn-danger">Yes</button>
              <button type="button" onclick={() => { deleteConfirmIdx = null }} class="btn">No</button>
            </div>
          {/if}
        </div>
      {/each}
    {/if}
  </div>

  <button type="button" onclick={addStage} class="btn-add-stage">Add stage</button>
</div>

<style>
  /* Same heading pattern as the Graph tab's `.author-heading` (App.svelte). */
  .builder-header { color: var(--shell-text); }
  .eyebrow { font: 600 10px var(--font-mono); letter-spacing: .1em; color: var(--shell-muted); }
  .builder-head-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
    margin: 2px 0 20px;
  }
  .builder-head-row h2 { font-size: clamp(22px, 2vw, 32px); margin: 0; }
  .builder-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-left: auto; }

  /* Secondary actions: bordered surface buttons; Execute stays the only filled action. */
  .btn {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    background: var(--color-surface);
    color: var(--color-text);
    font-size: 13px;
    font-weight: 500;
  }
  .btn:hover { background: var(--color-surface-hover); border-color: var(--color-text-secondary); }

  .stage-list { display: flex; flex-direction: column; gap: 12px; margin-bottom: 12px; }

  /* Handle · move arrows · editor (takes the remaining width) · delete; a delete confirm joins as a
     footer row so the statement editor never reflows sideways. */
  .stage-card-wrapper {
    position: relative;
    display: grid;
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    align-items: start;
    gap: 8px;
    padding: 12px 12px 12px 8px;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    background: var(--color-surface);
    cursor: move;
    transition: border-color var(--transition-fast), background var(--transition-fast);
  }
  .stage-card-wrapper.drag-over { border-color: var(--focus); background: var(--color-surface-hover); }
  /* The card is the drag target (cursor: move); its editor keeps the normal cursors. */
  .stage-card-wrapper :global(.stage-editor) { min-width: 0; cursor: auto; }
  /* Three error modes do not need the card's width. */
  .stage-card-wrapper :global(#error-mode) { max-width: 240px; }
  .drag-handle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 44px;
    color: var(--color-text-secondary);
    font-size: 1.1rem;
    user-select: none;
    cursor: grab;
  }

  .move-buttons { display: flex; flex-direction: column; gap: 4px; }
  .move-btn {
    width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: var(--radius-md);
    font-size: 14px;
    line-height: 1;
  }

  .btn-delete {
    width: 44px;
    min-height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--color-error-text);
    font-size: 16px;
    line-height: 1;
  }
  .btn-delete:hover { background: var(--color-error-bg); color: var(--color-error-text); }

  .delete-confirm {
    grid-column: 3 / -1;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    margin-top: 8px;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background: var(--color-error-bg);
    color: var(--color-error-text);
    font-size: 13px;
  }
  .delete-confirm strong { font-family: var(--font-mono); font-weight: 600; }
  .delete-confirm .btn-danger { margin-left: auto; }
  .delete-confirm .btn { background: var(--color-surface); }
  .btn-danger {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--color-error-text);
    border-radius: var(--radius-md);
    background: var(--color-surface);
    color: var(--color-error-text);
    font-size: 13px;
    font-weight: 600;
  }
  .btn-danger:hover { background: var(--color-error-bg); border-color: var(--color-error-text); }

  .empty-state {
    margin: 0;
    padding: 24px 0;
    text-align: center;
    color: var(--color-text-secondary);
    font-size: 13px;
  }

  .btn-add-stage {
    width: 100%;
    min-height: 44px;
    border: 2px dashed var(--color-border);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 13px;
    font-weight: 500;
  }
  .btn-add-stage:hover { background: var(--color-surface); color: var(--color-text); }

  @media (max-width: 600px) {
    .drag-handle { display: none; }
    .stage-card-wrapper { grid-template-columns: auto minmax(0, 1fr) auto; padding-left: 12px; }
    .delete-confirm { grid-column: 1 / -1; }
  }
</style>
