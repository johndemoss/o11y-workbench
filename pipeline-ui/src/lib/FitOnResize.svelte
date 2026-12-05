<script lang="ts">
  import { useSvelteFlow } from '@xyflow/svelte'
  import { FIT_MAX_ZOOM } from './svg-utils'

  let { width, height }: { width: number; height: number } = $props()
  const flow = useSvelteFlow()
  let previous: [number, number] | undefined

  // Keep endpoints visible when the inspector or YAML changes either canvas dimension.
  // Don't reset the user's zoom on edits or selection within an open inspector.
  $effect(() => {
    if (!width || !height) return
    const resized = previous && (previous[0] !== width || previous[1] !== height)
    previous = [width, height]
    if (resized) {
      const frame = requestAnimationFrame(() => flow.fitView({ maxZoom: FIT_MAX_ZOOM }))
      return () => cancelAnimationFrame(frame)
    }
  })
</script>
