# Workbench design system

Open [`index.html`](index.html) locally to see the component specimen. [`tokens.css`](tokens.css) is the source for its semantic color, type, spacing, and control-size tokens. This is a standalone reference: neither the Dashboard nor the Pipeline Prototyper loads it.

## Identity and hierarchy

- **Header:** `o11y workbench` wordmark, without a mascot image. Olly belongs in optional moments such as the first-run empty state or the equalizer easter egg, not in navigation or critical status.
- **Theme:** Tokyo Night uses indigo-black surfaces, periwinkle actions, and readable pale text. Light mode keeps the same hierarchy with cool neutrals and darker ink. Honor the system preference unless the person explicitly chooses a theme. Keep theme independent of capture, editor, and result state.
- **Typography:** system sans for headings, controls, and explanations; monospace with tabular numbers for identifiers, code, and measured values. Use sentence case and lead with the outcome, not a raw counter or payload.
- **Layout:** one place gets the most space. In authoring, that's the graph or code; while inspecting, it's the selected capture and its evidence. Keep context and the next action visible, with configuration and raw payloads available without making every pane equally prominent.
- **Brand and semantics:** keep the app's own wordmark. Use OpenTelemetry identity where it identifies an OpenTelemetry integration or reference. Use signal tokens consistently across selectors and graphs: blue for traces, violet for logs, cyan for metrics. Signal color never indicates whether a job succeeded or whether evidence is current.

## Components and evidence

| Pattern | Use |
| --- | --- |
| Primary action, secondary action, form | One primary action per decision area. Use verbs such as **Start generation**, **Execute**, and **Check with Collector**. Keep input labels visible, make focus apparent, and leave rejected input available to correct. |
| Signal label and selection | Pair color with the signal name. Selected items have a distinct border and a semantic selected state. Keep selection separate from freshness and execution status. |
| Capture context | Above inspection or execution, name the run and signal, and make it clear which retained input is in view. Changes to a draft must not silently change the input to another run. |
| Stage path and result | Use input → stage → output order. Lead with added, modified, and removed counts when available. `50 → 50` alone doesn't say that 50 records changed. Keep per-record details, full-payload diff, and final output available. |
| Status | **Current** refers to results for the shown input and configuration; **Out of date** says to rerun after a change. **Removed** refers to an observed record change, not a failed execution. Show retention limits, errors, and unavailable evidence explicitly. |

Use text or icons with accessible names as well as color for each state. Target WCAG AA contrast for normal text (4.5:1) and visible control boundaries and focus indicators (3:1 against adjacent surfaces). Use the control-border token when a border is the only means of identifying a control, not the decorative divider. Keep focus order aligned with the visible order, use native controls where possible, and give primary controls a 44px target. Don't require hover, animation, or raw JSON to learn the outcome.

## Adoption boundary

**First adapt existing functionality without reducing it.** This reference changes no application styles, routes, defaults, data handling, or behavior. When adapting a surface, verify the existing workflows in both themes before moving on:

| Existing surface | Workflows to preserve |
| --- | --- |
| Dashboard | Generate traces, logs, and metrics; retain scenario uploads, seed, rate, volume, output, and endpoint controls; inspect, filter, pause/resume/stop jobs; import OTLP trace JSON; inspect and download available signals. |
| Remote TAP | Configure endpoint, filters, sampling, and retention; connect/disconnect; show status, usage, and final capture. Do not present a streaming capture as finalized input. |
| Pipeline Prototyper | Quick, Graph, and Pipeline Builder; all three signals; stage library and previews, editing and reorder; YAML import, authoring, export, and versioned Collector checks. Preserve explicit execution, stage evidence, full-payload diff, and final output. |

**After that, consider net-new functionality separately.** Exact capture handoff, record lineage across multiple stages, packaged replay fixtures, a standalone Cookbook, and repeatable OTTL method profiling are concept work, not requirements or current capabilities of this reference. In particular, the existing per-stage duration is not an OTTL comparison profiler. Do not add a dormant control or fake result for a concept during adaptation.

## Adoption status

The shared shell, every Dashboard surface, and the Pipeline Prototyper's Graph and Results use the design system in both themes. The Pipeline Quick and Builder tabs are not yet adapted.

| Surface | State |
| --- | --- |
| Shared shell | Uses the design system |
| Run Detail | Uses the design system |
| Generation drawer | Uses the design system |
| Jobs | Uses the design system |
| Remote TAP | Uses the design system |
| Pipeline Graph | Uses the design system |
| Pipeline Results | Uses the design system |
| Pipeline Quick and Builder | Not yet adapted |
