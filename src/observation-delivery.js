// Tool-selected evidence pages, bounded worker reports and source ranges are
// complete observations. The lab's full-context option also preserves shell
// and visual observations: losing their middle caused repeated diagnostics.
// Context pressure may evict whole older turns instead of cutting their bytes.
export function fullObservation(action, fullReadContext = false) {
  return action?.a === "rea_tool" || action?.a === "rea_tools" || action?.a === "delegate" || action?.a === "parallel_files" ||
    Boolean(fullReadContext && action);
}
