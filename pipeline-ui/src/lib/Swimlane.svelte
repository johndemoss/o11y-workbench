<script lang="ts">
  import type { SignalType } from './types'

  let {
    signal,
    label,
    children,
  }: {
    signal: SignalType
    label: string
    children?: import('svelte').Snippet
  } = $props()


</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="swimlane swimlane--{signal}"
  role="region"
  aria-label="{label} pipeline"
>
  <div class="swimlane-tag">
    {label}
  </div>
  {#if children}
    {@render children()}
  {/if}
</div>

<style>
  .swimlane--traces { --fill: light-dark(#e4edff, #283d64); --ink: light-dark(#234a99, #b6ceff); }
  .swimlane--logs { --fill: light-dark(#efe8fb, #392e50); --ink: light-dark(#59358e, #dfc8ff); }
  .swimlane--metrics { --fill: light-dark(#e0f0f5, #223d49); --ink: light-dark(#175671, #a9e4f5); }
  .swimlane {
    /* Flow paints lane nodes above edges. Tint rather than obscure the connections. */
    background: color-mix(in srgb, var(--ink) 9%, transparent);
    border: 1px solid color-mix(in srgb, var(--ink) 45%, var(--fill));
    position: relative;
    border-radius: 8px;
    padding: 28px 16px 16px;
    min-height: 148px;
    width: 100%;
    box-sizing: border-box;
  }

  .swimlane-tag {
    position: absolute;
    top: 0;
    left: 12px;
    font-size: 1rem;
    color: var(--ink);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 2px 8px;
    border-radius: 0 0 4px 4px;
    z-index: 1;
  }
</style>
