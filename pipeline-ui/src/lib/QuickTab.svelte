<script lang="ts">
  import type { Snippet } from 'svelte'
  import RunSelector from './RunSelector.svelte'
  import type { PipelineResult, SignalType, StageType } from './types'
  import { dump } from 'js-yaml'

  /** The Quick tab authors one transform or filter stage. */
  type QuickType = Extract<StageType, 'transform' | 'filter'>

  let {
    onresult,
    ondraft,
    onrunselect,
    headingNote,
    statements = $bindable(''),
    stageType = $bindable('transform'),
    signal = $bindable('traces' as SignalType),
  }: {
    onresult?: (result: PipelineResult | null, error?: string, runId?: string, originalTrace?: unknown, submittedYaml?: string, signal?: SignalType) => void
    ondraft?: (yaml: string) => void
    onrunselect?: (runId: string, data: unknown, signal: SignalType) => void
    /** A note under the heading, such as the restored-draft status (App.svelte). */
    headingNote?: Snippet
    /** The Quick tab's authoring state lives in App.svelte so it survives a tab switch and a reload. */
    statements?: string
    stageType?: QuickType
    signal?: SignalType
  } = $props()

  const types: { value: QuickType; label: string }[] = [
    { value: 'transform', label: 'Transform' },
    { value: 'filter', label: 'Filter' },
  ]

  /** WAI-ARIA radio group: the checked chip is the one tab stop; arrows move selection with focus. */
  function onTypeKey(e: KeyboardEvent) {
    const current = types.findIndex((t) => t.value === stageType)
    let next = current
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (current + 1) % types.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (current - 1 + types.length) % types.length
    else return
    e.preventDefault()
    stageType = types[next].value
    const chips = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')
    chips[next]?.focus()
  }

  let yaml = $derived.by(() => {
    const lines = statements.split('\n').map(s => s.trim()).filter(Boolean)
    const field = signal === 'traces' ? 'span' : signal === 'logs' ? 'log_record' : 'datapoint'
    const processor = stageType === 'filter'
      ? { [signal]: { [field]: lines } }
      : { statements: lines }
    return dump({
      stages: [{ id: 'quick-stage', type: stageType, processor_ref: `${stageType}/quick` }],
      processors: { [`${stageType}/quick`]: processor },
    }, { noRefs: true, lineWidth: -1 })
  })
  $effect(() => { ondraft?.(yaml) })
</script>

<div class="quick-tab">
  <header class="tab-heading">
    <span>PIPELINE / QUICK</span>
    <h2>Quick {stageType}</h2>
    {@render headingNote?.()}
  </header>

  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <!-- Focus lives on the checked chip (roving tabindex); the group itself is not a tab stop. -->
  <div class="type-chips" role="radiogroup" aria-label="Stage type" onkeydown={onTypeKey}>
    {#each types as t (t.value)}
      <button
        type="button"
        role="radio"
        aria-checked={stageType === t.value}
        tabindex={stageType === t.value ? 0 : -1}
        onclick={() => stageType = t.value}
      >{t.label}</button>
    {/each}
  </div>

  <div class="statements-section">
    <label for="statements">OTTL statements</label>
    <textarea
      id="statements"
      bind:value={statements}
      placeholder={stageType === 'filter'
        ? 'kind == "SpanKind" and name == "GET /cart"'
        : 'set(attributes["service"], "demo")'}
      rows="6"
    ></textarea>
  </div>

  <section class="execution-section">
    <h2>Execute</h2>
    <RunSelector pipelineYaml={yaml} bind:signal {onresult} {onrunselect} />
  </section>
</div>

<style>
  .quick-tab {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  /* Same heading pattern as the Graph tab's `.author-heading` and the Pipeline Builder. */
  .tab-heading { color: var(--shell-text); }
  .tab-heading span { font: 600 10px var(--font-mono); letter-spacing: .1em; color: var(--shell-muted); }
  .tab-heading h2 { font-size: clamp(22px, 2vw, 32px); margin: 2px 0 0; }

  .type-chips { display: flex; gap: 6px; }
  .type-chips button {
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--radius-md);
    background: var(--color-surface);
    color: var(--color-text);
    font-size: 12px;
    font-weight: 600;
  }
  .type-chips button[aria-checked='true'],
  .type-chips button[aria-checked='true']:hover {
    background: var(--selection-bg);
    border-color: var(--selection-fg);
    color: var(--selection-fg);
  }

  .statements-section label {
    display: block;
    margin-bottom: 6px;
    font-size: 12px;
    color: var(--color-text-secondary);
  }
  textarea {
    width: 100%;
    min-height: 160px;
    padding: 10px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    background: var(--color-bg);
    color: var(--color-text);
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 1.5;
    resize: vertical;
  }

  /* Same Execute/Results sections as the Pipeline Builder (App.svelte). */
  .execution-section {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--color-border);
  }
  .execution-section h2 {
    font-size: var(--font-size-lg);
    font-weight: 600;
    margin: 0 0 12px 0;
    color: var(--color-text);
  }
  .execution-section :global(.run-selector) {
    max-width: 420px;
  }
</style>
