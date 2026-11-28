<script lang="ts">
  import { useSvelteFlow } from '@xyflow/svelte'

  let { width }: { width: number } = $props()
  const flow = useSvelteFlow()
  let previous = 0

  // Keep endpoints visible when the inspector or YAML changes the canvas width.
  // Don't reset the user's zoom on edits or selection within an open inspector.
  $effect(() => {
    if (!width) return
    const resized = previous !== 0 && previous !== width
    previous = width
    if (resized) {
      const frame = requestAnimationFrame(() => flow.fitView({ padding: 0.12 }))
      return () => cancelAnimationFrame(frame)
    }
  })
</script>
