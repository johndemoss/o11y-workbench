<script lang="ts">
  import type { Snippet } from 'svelte'
  import { onMount } from 'svelte'
  import CollectorVersionSelect from './CollectorVersionSelect.svelte'
  import { loadCollectorVersions } from './collector-version'

  let { activeTab = 'graph', onTabChange, children }: {
    activeTab: 'quick' | 'pipeline' | 'graph'
    onTabChange?: (tab: 'quick' | 'pipeline' | 'graph') => void
    children?: Snippet
  } = $props()

  let versionsReady = $state(false)

  onMount(async () => {
    try {
      await loadCollectorVersions()
    } catch {
      /* picker stays empty if API unavailable */
    }
    versionsReady = true
  })
</script>

<main class="app" data-od-id="integrated-pipeline-workspace">
  <h1 class="sr-only" data-od-id="pipeline-title">Pipeline Prototyper</h1>
  <nav class="tab-bar" aria-label="Pipeline views" data-od-id="pipeline-views">
    <button
      type="button"
      class="tab-button"
      aria-current={activeTab === 'quick' ? 'page' : undefined}
      onclick={() => onTabChange?.('quick')}
    >
      Quick
    </button>
    <button
      type="button"
      class="tab-button"
      aria-current={activeTab === 'graph' ? 'page' : undefined}
      onclick={() => onTabChange?.('graph')}
    >
      Graph
    </button>
    <button
      type="button"
      class="tab-button"
      aria-current={activeTab === 'pipeline' ? 'page' : undefined}
      onclick={() => onTabChange?.('pipeline')}
    >
      Pipeline
    </button>
    {#if versionsReady}<div class="version"><CollectorVersionSelect /></div>{/if}
  </nav>

  <div class="app-body" class:legacy={activeTab !== 'graph'}>
    {@render children?.()}
  </div>
</main>

<style>
  .app {
    font-family: var(--font-family);
    padding: 0 var(--shell-gutter) 16px;
    max-width: 1800px;
    margin: 0 auto;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    box-sizing: border-box;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .tab-bar {
    --focus: var(--shell-accent);
    --color-surface: var(--shell-surface);
    --color-border: var(--shell-control);
    --color-text: var(--shell-text);
    --color-text-secondary: var(--shell-muted);
    display: flex;
    gap: 0;
    border-bottom: 1px solid var(--shell-line);
    align-items: center;
    flex-wrap: wrap;
    margin: 12px 0;
    flex-shrink: 0;
  }

  .tab-button {
    background: transparent;
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    min-width: 80px;
    min-height: 44px;
    padding: 8px 16px;
    color: var(--color-text-secondary);
    cursor: pointer;
    font-size: 12px;
  }

  .tab-button:hover {
    color: var(--color-text);
    background: var(--shell-surface);
  }

  .tab-button[aria-current='page'] {
    border-bottom-color: var(--shell-accent);
    color: var(--shell-accent);
  }

  .app-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* `.legacy` (Quick, Pipeline) paints no canvas of its own: the shell's paper shows through and
     grows with the content. App.svelte keys the design-system remap on the same class. */

  .version { margin-left:auto; padding:4px 8px; }
</style>
