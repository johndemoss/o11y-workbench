<script lang="ts">
  import type { SignalType, WeaverCheckResult, WeaverFindingGroup, WeaverLevel } from './types'
  import type { WeaverCheckState } from './weaver-check'

  let { check, signal = 'traces' }: { check: WeaverCheckState; signal?: SignalType } = $props()

  const LEVELS: WeaverLevel[] = ['violation', 'improvement', 'information']

  let result = $derived(check.phase === 'done' ? check.result : null)
  /** Only findings and no_findings carry a before/after diff worth listing. */
  let diff = $derived(
    result && (result.status === 'findings' || result.status === 'no_findings') ? result : null,
  )
  let groups = $derived({
    introduced: diff?.introduced ?? [],
    resolved: diff?.resolved ?? [],
    unchanged: diff?.unchanged ?? [],
  })
  let noun = $derived(signal === 'traces' ? 'spans' : signal === 'logs' ? 'log records' : 'metrics')

  let outcome = $derived.by(() => {
    const { introduced, resolved, unchanged } = groups
    if (introduced.length === 0 && resolved.length === 0) {
      return unchanged.length > 0 ? 'No new findings' : 'No findings in the final output'
    }
    return `Pipeline introduced ${introduced.length} ${introduced.length === 1 ? 'kind' : 'kinds'} of findings, resolved ${resolved.length}, left ${unchanged.length} unchanged`
  })

  let meta = $derived.by(() => {
    const r = diff
    if (!r) return ''
    const c = r.checked
    const checked = !c
      ? ''
      : c.output_checked < c.output_total
        ? `first ${c.output_checked} of ${c.output_total}\u00a0${noun}\u00a0checked`
        : `${c.output_checked}\u00a0${noun}\u00a0checked`
    return [r.registry, r.weaver_version ? `weaver ${r.weaver_version}` : '', checked, `${r.duration_ms} ms`]
      .filter(Boolean)
      .join(' · ')
  })

  let levelCounts = $derived.by(() => {
    const r = diff
    if (!r) return ''
    return LEVELS.map((level) => ({
      level,
      before: r.levels?.before?.[level] ?? 0,
      after: r.levels?.after?.[level] ?? 0,
    }))
      .filter((l) => l.before > 0 || l.after > 0)
      .map((l) => `${l.level}${l.level === 'information' ? '' : 's'} ${l.before}\u00a0→\u00a0${l.after}`)
      .join(' · ')
  })

  /** The states without a diff: a titled text box. Weaver's own output follows in monospace. */
  let notice = $derived.by((): {
    kind: 'error' | 'warning' | 'neutral'
    title: string
    text: string
    output: string
  } | null => {
    if (check.phase === 'failed') {
      return { kind: 'error', title: 'Weaver check failed', ...splitMessage(check.message) }
    }
    const r = result
    if (!r || diff) return null
    const message = splitMessage(r.message ?? '')
    switch (r.status) {
      case 'timeout':
        return { kind: 'warning', title: 'Weaver timed out', ...message }
      case 'error':
        return { kind: 'error', title: 'Weaver check failed', ...message }
      case 'no_output':
        return { kind: 'neutral', title: 'No output to check', ...message }
      default:
        return { kind: 'neutral', title: 'Weaver unavailable', ...message }
    }
  })

  function splitMessage(message: string): { text: string; output: string } {
    const [text = '', ...rest] = message.split('\n')
    return { text, output: rest.join('\n') }
  }
</script>

{#snippet group(title: string, items: WeaverFindingGroup[], emptyText: string, open: boolean)}
  <details {open}>
    <summary><span>{title}</span> <span class="count">({items.length})</span></summary>
    {#if items.length === 0}
      <p class="group-empty">{emptyText}</p>
    {:else}
      <ul class="rows">
        {#each items as item, i (i)}
          <li class="row">
            <span class="level level-{item.level}">{item.level}</span>
            <div class="row-head">
              <span class="kind">{item.kind}</span>{#if item.key}<span class="sep" aria-hidden="true">·</span>{/if}
              <code class="key">{item.key}{#if item.value}{' = '}"{item.value}"{/if}</code>
            </div>
            <span class="counts">{item.before} → {item.after}</span>
            <p class="message">{item.message}</p>
          </li>
        {/each}
      </ul>
    {/if}
  </details>
{/snippet}

<div
  class="weaver"
  class:box={check.phase !== 'running'}
  class:is-error={notice?.kind === 'error'}
  class:is-warning={notice?.kind === 'warning'}
  class:is-neutral={notice?.kind === 'neutral'}
  data-od-id="weaver-check"
>
  <!-- One persistent live region: its content changes when the check finishes. -->
  <div class="head" role="status">
    {#if check.phase === 'running'}
      <p class="running">Checking with Weaver…</p>
    {:else if notice}
      <h4>{notice.title}</h4>
      <p class="notice-text">{notice.text}</p>
    {:else if diff}
      <h4>{outcome}</h4>
      <p class="meta">{meta}</p>
      {#if levelCounts}
        <p class="meta">{levelCounts}</p>
      {/if}
    {/if}
  </div>

  {#if notice?.output}
    <pre class="notice-output">{notice.output}</pre>
  {:else if diff}
    {#key diff}
      {#if diff.partial}
        <p class="partial" role="note">Partial sample: {diff.partial_reason}</p>
      {/if}
      <div class="groups">
        {@render group('Introduced', groups.introduced, 'Nothing introduced', true)}
        {@render group('Resolved', groups.resolved, 'Nothing resolved', true)}
        {@render group('Unchanged', groups.unchanged, 'No findings carried over from the input', false)}
      </div>
      <p class="provenance">
        Weaver checks attributes against the registry in v1 mode: span names and the schema URL are not checked.
      </p>
    {/key}
  {/if}
</div>

<style>
  .weaver {
    margin: 0 0 12px;
    min-width: 0;
    container: weaver / inline-size;
  }
  .weaver.box {
    padding: 12px 16px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    background: var(--color-surface);
  }
  .weaver.is-error {
    background: var(--color-error-bg);
    color: var(--color-error-text);
    border-color: var(--color-error, #ef4444);
  }
  .weaver.is-warning {
    background: var(--color-warning-bg);
    color: var(--color-warning-text);
    border-color: var(--color-warning-text);
  }
  .weaver.is-neutral {
    background: transparent;
    border: 1px dashed var(--color-border);
    color: var(--color-text-secondary);
  }

  .head h4 {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.4;
    color: inherit;
  }
  .running {
    margin: 0;
    padding: 4px 0;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
  }
  .meta {
    margin: 4px 0 0;
    font: 12px var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--color-text-secondary);
  }
  .notice-text {
    margin: 4px 0 0;
    font-size: 0.8125rem;
    line-height: 1.5;
  }
  .notice-output {
    margin: 12px 0 0;
    padding: 8px 12px;
    font: 12px/1.6 var(--font-mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--color-text);
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm, 4px);
  }

  .partial {
    margin: 12px 0 0;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background: var(--color-info-bg);
    color: var(--color-info-text);
    font-size: 12px;
    line-height: 1.5;
  }

  .groups { margin-top: 8px; }
  details + details { border-top: 1px solid var(--color-border); }
  summary {
    min-height: 44px;
    padding: 10px 4px;
    font-size: 0.8125rem;
    font-weight: 600;
    cursor: pointer;
    list-style-position: inside;
  }
  summary .count {
    font: 12px var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
    color: var(--color-text-secondary);
  }
  .group-empty {
    margin: 0;
    padding: 0 4px 12px 20px;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0 0 8px 20px;
  }
  /* Level | kind · key | counts, with the message under the key so keys align down the list. */
  .row {
    display: grid;
    grid-template-columns: 5.5rem minmax(0, 1fr) auto;
    column-gap: 10px;
    row-gap: 2px;
    align-items: baseline;
    padding: 10px 0;
  }
  .row + .row { border-top: 1px solid var(--color-border); }
  .row-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 6px;
    row-gap: 2px;
    min-width: 0;
  }
  .level { font-size: 0.8125rem; font-weight: 600; }
  .level-violation { color: var(--color-error-text); }
  .level-improvement { color: var(--color-warning-text); }
  .level-information { color: var(--color-info-text); }
  .kind, .sep { font-size: 0.8125rem; color: var(--color-text-secondary); }
  .key { font-size: 0.8125rem; color: var(--color-text); overflow-wrap: break-word; }
  .counts {
    font: 12px var(--font-mono);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--color-text-secondary);
  }
  .message {
    grid-column: 2 / -1;
    margin: 0;
    font-size: 0.8125rem;
    line-height: 1.5;
    color: var(--color-text-secondary);
  }
  /* A phone-width card has no room for a level column: level and counts first, key and message full-width. */
  @container weaver (max-width: 26rem) {
    .row { grid-template-columns: minmax(0, 1fr) auto; }
    .level { grid-column: 1; grid-row: 1; }
    .counts { grid-column: 2; grid-row: 1; }
    .row-head { grid-column: 1 / -1; grid-row: 2; }
    .message { grid-column: 1 / -1; grid-row: 3; }
  }
  .provenance {
    margin: 12px 0 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--color-text-secondary);
  }
</style>
