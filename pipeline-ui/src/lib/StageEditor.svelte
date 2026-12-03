<script lang="ts">
import type { Stage, ErrorMode, StageType, ProcessorConfig, SignalType } from './types'
import { extractOttlLines, buildProcessorFromOttlLines } from './snippets'
import { withCollectorVersion } from './collector-version'
import { onDestroy } from 'svelte'

const stageTypes: { value: StageType; label: string }[] = [
  { value: 'transform', label: 'Transform' },
  { value: 'filter', label: 'Filter' },
]

let {
  stage,
  processor,
  signal,
  pipelineYaml = '',
  onupdate,
  onupdateProcessor,
  onvalidate,
}: {
  stage: Stage
  processor: ProcessorConfig
  signal: SignalType
  /** Full pipeline YAML for Collector validation when available. */
  pipelineYaml?: string
  onupdate: (s: Stage) => void
  onupdateProcessor?: (config: ProcessorConfig) => void
  onvalidate?: () => void
} = $props()

let statementText = $state('')
let diagnostic = $state('Not checked. OTTL validation uses the Collector backend.')
let diagnosticKind = $state<'idle' | 'ok' | 'error' | 'warn'>('idle')
let validating = $state(false)
let lastWritten: { signal: SignalType; id: string; ref: string; type: StageType; config: string } | null = null
let validationGeneration = 0
let validationKey = ''
onDestroy(() => { validationGeneration++ })

function invalidateValidation() {
  validationGeneration++
  validating = false
  diagnostic = 'Draft changed locally. Re-run Collector validation.'
  diagnosticKind = 'warn'
}

function emitProcessor(config: ProcessorConfig, type: StageType = stage.type) {
  lastWritten = { signal, id: stage.id, ref: stage.processor_ref, type, config: JSON.stringify(config) }
  onupdateProcessor?.(config)
}

$effect(() => {
  const identity = { signal, id: stage.id, ref: stage.processor_ref, type: stage.type }
  const config = JSON.stringify(processor)
  const key = JSON.stringify([identity, config, pipelineYaml])
  if (key !== validationKey) {
    validationKey = key
    invalidateValidation()
  }
  const ownUpdate = lastWritten && lastWritten.signal === identity.signal &&
    lastWritten.id === identity.id && lastWritten.ref === identity.ref &&
    lastWritten.type === identity.type && lastWritten.config === config
  if (!ownUpdate) {
    lastWritten = null
    statementText = extractOttlLines(stage.type, processor as Record<string, unknown>, signal)
  }
})

let statementLabel = $derived(
  stage.type === 'filter' ? 'OTTL drop conditions' : 'OTTL statements',
)

let contextLabel = $derived(
  signal === 'logs' ? 'log' : signal === 'metrics' ? 'datapoint' : 'span',
)

let signalLabel = $derived(signal.charAt(0).toUpperCase() + signal.slice(1))

let statementHelp = $derived(
  stage.type === 'filter'
    ? `True condition drops the ${contextLabel}. Multiple lines are ORed.`
    : `Statements run in order in ${contextLabel} context.`,
)

let docsHref = $derived(
  stage.type === 'filter'
    ? 'https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/filterprocessor'
    : 'https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/transformprocessor',
)

function handleTypeToggle() {
  const newType: StageType = stage.type === 'transform' ? 'filter' : 'transform'
  const next = buildProcessorFromOttlLines(newType, signal, statementText, { error_mode: stage.error_mode ?? 'ignore' })
  invalidateValidation()
  onupdate({ ...stage, type: newType })
  emitProcessor(next, newType)
}

/** WAI-ARIA radio group: the checked chip is the one tab stop; arrows move selection with focus. */
function handleTypeKey(e: KeyboardEvent) {
  const current = stageTypes.findIndex((t) => t.value === stage.type)
  let next = current
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (current + 1) % stageTypes.length
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (current - 1 + stageTypes.length) % stageTypes.length
  else return
  e.preventDefault()
  if (next !== current) handleTypeToggle()
  const chips = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')
  chips[next]?.focus()
}

function handleErrorModeChange(e: Event) {
  const val = (e.target as HTMLSelectElement).value as ErrorMode | ''
  const mode = (val || 'ignore') as ErrorMode
  invalidateValidation()
  onupdate({ ...stage, error_mode: mode })
  emitProcessor({ ...processor, error_mode: mode })
}

function handleStatementInput(e: Event) {
  invalidateValidation()
  const val = (e.target as HTMLTextAreaElement).value
  statementText = val
  const next = buildProcessorFromOttlLines(
    stage.type === 'filter' ? 'filter' : 'transform',
    signal,
    val,
    {
      ...(processor as Record<string, unknown>),
      error_mode: stage.error_mode ?? 'ignore',
    },
  )
  emitProcessor(next)
  diagnostic = 'Draft changed locally. Check with Collector to validate.'
  diagnosticKind = 'warn'
}

async function handleCheck() {
  if (onvalidate) {
    onvalidate()
    return
  }
  if (!statementText.trim()) {
    diagnostic = 'Statement required before Collector validation.'
    diagnosticKind = 'error'
    return
  }
  if (!pipelineYaml.trim()) {
    diagnostic = 'Pipeline YAML unavailable. Collector validation cannot run yet.'
    diagnosticKind = 'error'
    return
  }
  const generation = ++validationGeneration
  validating = true
  diagnostic = 'Validating with Collector…'
  diagnosticKind = 'idle'
  const laneDraft = pipelineYaml.trimStart().startsWith('stages:')
  const url = withCollectorVersion(
    laneDraft
      ? `/api/ottl/pipeline/validate?signal=${encodeURIComponent(signal)}`
      : '/api/ottl/pipeline/validate',
  )
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-yaml' },
      body: pipelineYaml,
    })
    const data = await res.json()
    if (generation !== validationGeneration) return
    if (data.valid) {
      diagnostic = 'Collector validation passed for the current pipeline YAML.'
      diagnosticKind = 'ok'
    } else {
      diagnostic = 'Collector validation errors:\n' + (data.errors || []).join('\n')
      diagnosticKind = 'error'
    }
  } catch (e) {
    if (generation !== validationGeneration) return
    diagnostic = 'Collector validation failed: ' + (e instanceof Error ? e.message : String(e))
    diagnosticKind = 'error'
  } finally {
    if (generation === validationGeneration) validating = false
  }
}
</script>

<div class="stage-editor" data-od-id="stage-editor-body">
  <h3 id="stage-name" class="stage-name">{stage.processor_ref || stage.id}</h3>
  <p class="tiny muted" id="stage-context">{signalLabel} / {contextLabel} context</p>

  <div class="meta-row">
    <label for="error-mode">Error mode</label>
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <!-- Focus lives on the checked chip (roving tabindex); the group itself is not a tab stop. -->
    <div
      id="stage-type-toggle"
      class="type-chips"
      role="radiogroup"
      aria-label="Stage type"
      title="Switch stage type"
      onkeydown={handleTypeKey}
    >
      {#each stageTypes as t (t.value)}
        <button
          type="button"
          role="radio"
          aria-checked={stage.type === t.value}
          tabindex={stage.type === t.value ? 0 : -1}
          onclick={() => stage.type !== t.value && handleTypeToggle()}
        >{t.label}</button>
      {/each}
    </div>
  </div>
  <select
    id="error-mode"
    data-od-id="stage-error-mode"
    value={stage.error_mode ?? 'ignore'}
    onchange={handleErrorModeChange}
  >
    <option value="ignore">ignore</option>
    <option value="silent">silent</option>
    <option value="propagate">propagate</option>
  </select>

  <label for="statement" id="statement-label">{statementLabel}</label>
  <p id="statement-help" class="tiny muted help" data-od-id="ottl-context-help">{statementHelp}</p>
  <textarea
    id="statement"
    class="yaml-editor"
    rows="5"
    spellcheck="false"
    aria-describedby="statement-help statement-format"
    data-od-id="stage-statement"
    value={statementText}
    oninput={handleStatementInput}
    placeholder={stage.type === 'filter'
      ? 'kind == SPAN_KIND_INTERNAL'
      : 'set(attributes["env"], "prod")'}
  ></textarea>
  <p id="statement-format" class="tiny muted format-note">
    Native Collector OTTL · one expression per line.
  </p>
  <a
    id="ottl-docs"
    class="docs-link"
    href={docsHref}
    target="_blank"
    rel="noopener noreferrer"
    data-od-id="ottl-reference"
  >Collector OTTL reference ↗</a>

  <div class="toolbar">
    <button
      type="button"
      id="check"
      data-od-id="check-stage-draft"
      onclick={handleCheck}
      disabled={validating}
    >{validating ? 'Checking…' : 'Check with Collector'}</button>
  </div>

  <div
    class="status"
    class:ok={diagnosticKind === 'ok'}
    class:error={diagnosticKind === 'error'}
    class:warn={diagnosticKind === 'warn'}
    id="diagnostic"
    role="status"
    aria-live="polite"
  >{diagnostic}</div>
</div>

<style>
  .stage-editor {
    border: 0;
    background: transparent;
    margin: 0;
  }

  .stage-name {
    font: 14px var(--font-mono);
    margin: 0 0 2px;
    overflow-wrap: anywhere;
  }

  .tiny { font-size: 12px; }
  .muted { color: var(--color-text-secondary); }

  #stage-context {
    margin: 0 0 10px;
  }

  label {
    display: block;
    margin-top: 10px;
    margin-bottom: 4px;
    font-size: 12px;
    font-weight: 500;
    color: var(--color-text-secondary);
  }

  .meta-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .meta-row label {
    margin-top: 0;
  }

  .type-chips { display: flex; gap: 6px; }
  .type-chips button {
    min-height: 44px;
    padding: 0 14px;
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

  .help {
    margin: 0 0 6px;
  }

  .format-note {
    margin: 6px 0 0;
  }

  .yaml-editor {
    font-family: var(--font-mono);
    font-size: 12px;
    min-height: 108px;
    line-height: 1.45;
    background: var(--color-bg);
  }

  .docs-link {
    display: inline-flex;
    align-items: center;
    min-height: 28px;
    margin-top: 2px;
    font-size: 12px;
    color: var(--text-link);
  }

  .toolbar {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }

  .toolbar button {
    min-height: 44px;
    font-size: 12px;
  }

  .status {
    padding: 10px;
    margin-top: 10px;
    font-size: 12px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    white-space: pre-wrap;
  }

  .status.warn {
    background: var(--color-warning-bg);
    color: var(--color-warning-text);
  }

  .status.error {
    background: var(--color-error-bg);
    color: var(--color-error-text);
  }

  .status.ok {
    background: var(--color-success-bg);
    color: var(--color-success-text);
  }
</style>
