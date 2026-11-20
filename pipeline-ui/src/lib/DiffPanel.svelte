<script lang="ts">
  import { formatValue, highlightJSON } from './diff'
  import type { UnifiedDiffLine } from './diff'
  import type { StageDiff } from './types'

  let { stageDiff, unifiedDiff, stageIndex, diffView, onToggleView, onExpandChange }: {
    stageDiff: StageDiff
    unifiedDiff: UnifiedDiffLine[]
    stageIndex: number
    diffView: 'inline' | 'unified'
    onToggleView: () => void
    onExpandChange?: (expanded: boolean) => void
  } = $props()

  let expanded = $state(false)
  const pageSize = 10

  let modifiedPage = $state(0)
  let addedPage = $state(0)
  let removedPage = $state(0)
  let unifiedPage = $state(0)

  function toggleExpanded() {
    expanded = !expanded
    onExpandChange?.(expanded)
    if (expanded) {
      modifiedPage = 0
      addedPage = 0
      removedPage = 0
      unifiedPage = 0
    }
  }

  function totalPages(count: number) {
    return Math.max(1, Math.ceil(count / pageSize))
  }

  function prevPage(setter: (p: number) => void, current: number) {
    if (current > 0) setter(current - 1)
  }

  function nextPage(setter: (p: number) => void, current: number, total: number) {
    if (current < total - 1) setter(current + 1)
  }
</script>

<div class="stage-diff">
  <button class="diff-toggle" aria-expanded={expanded} onclick={toggleExpanded}>
    <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> Inspect record changes
  </button>
  {#if expanded}
    <div class="diff-content">
      <div class="diff-view-toggle">
        <span>{stageDiff.input_count} → {stageDiff.output_count} {stageDiff.signal === 'metrics' ? 'metric series' : stageDiff.signal === 'logs' ? 'log records' : 'spans'}</span>
        <button aria-pressed={diffView === 'inline'} onclick={() => diffView !== 'inline' && onToggleView()}>Inline</button>
        <button aria-pressed={diffView === 'unified'} onclick={() => diffView !== 'unified' && onToggleView()}>Unified diff</button>
      </div>

      {#if diffView === 'inline'}
        {#each stageDiff.modified.slice(modifiedPage * pageSize, (modifiedPage + 1) * pageSize) as span}
          <div class="diff-item diff-modified">
            <div><span class="diff-badge">Modified</span> {span.name ?? ''}</div>
            {#if span.changes && span.changes.length > 0}
              <div class="diff-changes">
                {#each span.changes as change}
                  <div class="diff-change diff-change-{change.type}">
                    <span class="change-icon">
                      {#if change.type === 'added'}+{:else if change.type === 'removed'}-{:else}~{/if}
                    </span>
                    <span class="change-field">{change.field}</span>
                    {#if change.type === 'changed'}
                      <span class="change-value-before">{formatValue(change.before)}</span>
                      <span class="change-arrow">→</span>
                      <span class="change-value-after">{formatValue(change.after)}</span>
                    {:else if change.type === 'added'}
                      <span class="change-value-after">{formatValue(change.after)}</span>
                    {:else}
                      <span class="change-value-before">{formatValue(change.before)}</span>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
            <code class="diff-span-id">{span.id}</code>
          </div>
        {/each}
        {#if stageDiff.modified.length > pageSize}
          <div class="pagination">
            <button disabled={modifiedPage === 0} onclick={() => modifiedPage--}>Prev</button>
            <span>{modifiedPage + 1} / {Math.ceil(stageDiff.modified.length / pageSize)}</span>
            <button disabled={modifiedPage >= Math.ceil(stageDiff.modified.length / pageSize) - 1} onclick={() => modifiedPage++}>Next</button>
          </div>
        {/if}
        {#each stageDiff.added.slice(addedPage * pageSize, (addedPage + 1) * pageSize) as span}
          <div class="diff-item diff-added">
            <div><span class="diff-badge">Added</span> {span.name ?? ''}</div>
            <code class="diff-span-id">{span.id}</code>
            {#if span.after !== undefined}<pre>{JSON.stringify(span.after, null, 2)}</pre>{/if}
          </div>
        {/each}
        {#if stageDiff.added.length > pageSize}
          <div class="pagination">
            <button disabled={addedPage === 0} onclick={() => addedPage--}>Prev</button>
            <span>{addedPage + 1} / {Math.ceil(stageDiff.added.length / pageSize)}</span>
            <button disabled={addedPage >= Math.ceil(stageDiff.added.length / pageSize) - 1} onclick={() => addedPage++}>Next</button>
          </div>
        {/if}
        {#each stageDiff.removed.slice(removedPage * pageSize, (removedPage + 1) * pageSize) as span}
          <div class="diff-item diff-removed">
            <div><span class="diff-badge">Removed</span> {span.name ?? ''}</div>
            <code class="diff-span-id">{span.id}</code>
            {#if span.before !== undefined}<pre>{JSON.stringify(span.before, null, 2)}</pre>{/if}
          </div>
        {/each}
        {#if stageDiff.removed.length > pageSize}
          <div class="pagination">
            <button disabled={removedPage === 0} onclick={() => removedPage--}>Prev</button>
            <span>{removedPage + 1} / {Math.ceil(stageDiff.removed.length / pageSize)}</span>
            <button disabled={removedPage >= Math.ceil(stageDiff.removed.length / pageSize) - 1} onclick={() => removedPage++}>Next</button>
          </div>
        {/if}
        {#if stageDiff.added.length === 0 && stageDiff.removed.length === 0 && stageDiff.modified.length === 0}
          <div class="diff-empty">No changes detected</div>
        {/if}
      {:else}
        <div class="unified-diff">
          <p>Large comparisons may show a nonminimal removed/added middle to bound work.</p>
          {#if unifiedDiff && unifiedDiff.length > 0}
            {#each unifiedDiff as line}
              <div class="diff-line diff-line-{line.type}">
                <span class="diff-prefix">{line.type === 'context' ? ' ' : line.type === 'add' ? '+' : '-'}</span>
                <span class="diff-text">{@html highlightJSON(line.text)}</span>
              </div>
            {/each}
          {:else}
            <div class="diff-empty">No changes detected</div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .stage-diff {
    margin-top: 0.5rem;
    border-top: 1px solid var(--color-border, #334155);
    padding-top: 0.5rem;
  }
  .diff-toggle {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--control-border);
    background: var(--color-surface, #1e293b);
    color: var(--color-text, #f1f5f9);
    cursor: pointer;
    font-size: 0.85rem;
    border-radius: var(--radius-sm, 4px);
  }
  .diff-toggle:hover {
    background: var(--color-surface-hover, #334155);
  }
  .diff-content {
    padding-top: 0.75rem;
  }
  .diff-item {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.5rem;
    padding: 0.75rem;
    border-top: 1px solid var(--color-border);
    overflow-wrap: anywhere;
  }
  .diff-item pre { background: var(--color-bg); padding: 0.75rem; max-height: 24rem; overflow: auto; font-size: 0.8125rem; }
  .diff-added .diff-badge { background: var(--color-success-bg); color: var(--color-success-text); }
  .diff-removed .diff-badge { background: var(--removed-bg); color: var(--removed-text); }
  .diff-badge {
    font-size: 0.7rem;
    font-weight: 600;
    padding: 1px 4px;
    border-radius: var(--radius-sm, 4px);
    background: var(--color-surface-hover, #334155);
  }
  .diff-span-id {
    font-family: var(--font-mono, monospace);
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
  }
  .diff-span-id.zero-id {
    color: var(--color-error-text);
  }
  .diff-empty {
    color: var(--color-text-secondary, #94a3b8);
    font-style: italic;
    font-size: 0.85rem;
  }
  .diff-view-toggle {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
  }
  .diff-view-toggle button {
    padding: 0.2rem 0.6rem;
    font-size: 0.75rem;
    border: 1px solid var(--color-border, #334155);
    border-radius: var(--radius-sm, 4px);
    background: var(--color-surface, #1e293b);
    color: var(--color-text-secondary, #94a3b8);
    cursor: pointer;
  }
  .diff-view-toggle button[aria-pressed='true'] {
    background: var(--color-info-bg);
    color: var(--color-info-text);
    border-color: var(--focus);
  }
  .diff-changes {
    font-size: 0.9375rem;
  }
  .diff-change {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding: 0.25rem 0;
    font-family: var(--font-mono, 'SF Mono', 'Fira Code', monospace);
  }
  .change-icon { font-weight: bold; width: 1rem; text-align: center; }
  .change-field { font-weight: 500; }
  .change-arrow { color: var(--color-text-secondary, #94a3b8); }
  .change-value-before { background: var(--removed-bg); color: var(--removed-text); text-decoration: line-through; }
  .change-value-after { background: var(--color-success-bg); color: var(--color-success-text); }
  .change-value-before, .change-value-after { padding: 0 0.25rem; border-radius: 4px; max-width: 100%; }
  .unified-diff {
    font-family: var(--font-mono, 'SF Mono', 'Fira Code', monospace);
    font-size: 0.75rem;
    line-height: 1.5;
    background: var(--color-bg, #0f172a);
    border: 1px solid var(--color-border, #334155);
    border-radius: var(--radius-sm, 4px);
    overflow-x: auto;
    max-height: 400px;
    overflow-y: auto;
  }
  .diff-line {
    display: flex;
    padding: 0 0.5rem;
    min-height: 1.25rem;
  }
  .diff-line-context { background: transparent; }
  .diff-line-add { background: var(--color-success-bg); }
  .diff-line-remove { background: var(--removed-bg); }
  .diff-prefix {
    width: 1.2rem;
    flex-shrink: 0;
    color: var(--color-text-secondary, #64748b);
    text-align: center;
    user-select: none;
  }
  .diff-line-add .diff-prefix { color: var(--color-success-text); }
  .diff-line-remove .diff-prefix { color: var(--removed-text); }
  .diff-text { white-space: pre; }

  /* JSON syntax highlighting
     Note: :global() needed because highlightJSON() injects spans via {@html},
     which bypasses Svelte's scoped CSS. */
  .diff-text :global(.json-key) { color: var(--color-info-text); }
  .diff-text :global(.json-string) { color: var(--color-success-text); }
  .diff-text :global(.json-number) { color: var(--removed-text); }
  .diff-text :global(.json-bool) { color: var(--color-warning-text); }
  .diff-text :global(.json-null) { color: var(--color-text-secondary); font-style: italic; }

  .pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 0.5rem;
    font-size: 0.75rem;
    color: var(--color-text-secondary, #94a3b8);
  }
  .pagination button {
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--color-border, #334155);
    background: var(--color-surface, #1e293b);
    color: var(--color-text, #f1f5f9);
    cursor: pointer;
    border-radius: var(--radius-sm, 4px);
  }
  .pagination button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .pagination button:not(:disabled):hover {
    background: var(--color-border, #334155);
  }
</style>
