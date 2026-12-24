import type { Context, Step } from '../types'

// Sizes the pane and its scene share, in cells. The desktop app takes parts of one

export type Metrics = { head: number; row: number; gap: number; cap: number; split: number; edge: number; between: number; inset: number; note: number; after: number; under: number; bar: number; chart: number; bars: number }
export const TERMINAL: Metrics = { head: 2, row: 1, gap: 0, cap: 1, split: 0, edge: 1, between: 0, inset: 2, note: 5, after: 0, under: 1, bar: 3, chart: 1, bars: 2 }
export const DESKTOP: Metrics = { head: 2.9, row: 1.45, gap: 0.25, cap: 1.5, split: 0.35, edge: 0.4, between: 0.6, inset: 0.9, note: 4, after: 0.6, under: 0.4, bar: 2.7, chart: 1.2, bars: 3 }

/** How long a step of a replay stays (ms). */
export const PACE: Record<Step['type'], number> = { prompt: 1600, request: 2400, block: 1050, stop: 1000, tool_start: 1500, tool_end: 1300, steer: 1600, cut: 1600, compact: 3600, fold: 2600, compacted: 2600 }
/** How long a replay of these steps takes, its last one read included. */
export const playTime = (steps: readonly Step[]): number => 500 + steps.reduce((n, s) => n + PACE[s.type], 0)

/** Text of a pane at rest on the desktop app: a step below its dim text, in both themes. */
export const FAINT = '#8a8a86'

/** Whether the context bar has a mark where auto-compact runs, and a line that names it. */
export const hasLimit = (c: Context | null): boolean => !!c && c.compactAt > 0 && c.compactAt < Math.max(c.window, c.used)

/** Rows of the context bar's legend: the four sources side by side only where each has room for its name and its number. */
export const legendOf = (columns: number, isDesktop: boolean): 1 | 2 => (columns >= (isDesktop ? 72 : 92) ? 1 : 2)

/** The foot of the pane, from its top: the chart, and the context bar at the very bottom. With isFramed each has a box. */
export type Foot = { chartBox: [number, number]; chart: number; contextBox: [number, number]; context: number; height: number }
export function footOf(m: Metrics, legendRows: number, isFramed: boolean): Foot {
  const edge = isFramed ? m.edge : 0
  const chartBox: [number, number] = [0, m.chart + m.bars + 2 * edge]
  const contextBox: [number, number] = [chartBox[1] + (isFramed ? m.between : m.under), m.bar + legendRows + 2 * edge]
  return { chartBox, chart: edge, contextBox, context: contextBox[0] + edge, height: contextBox[0] + contextBox[1] }
}

/** The gap between the pane's own list, its buttons and the foot. In the terminal the foot's borders do. */
export const gapOf = (isDesktop: boolean, isFramed: boolean): number => (isDesktop ? 0.45 : isFramed ? 0 : 1)

/** The rows the list of subagents and the buttons take between the note and the foot, with the gap below each. */
export function controlsOf(isDesktop: boolean, isFramed: boolean, columns: number, rows: { agents: number | null; labels: readonly string[]; last: string }): number {
  const [button, pitch] = isDesktop ? [1.45, 1.6] : [1, 1]
  const gap = gapOf(isDesktop, isFramed)
  const list = rows.agents === null ? 0 : button + rows.agents * pitch + (isFramed ? (isDesktop ? 0.9 : 2) : 0) + (isDesktop ? gap : 0)
  // The last one keeps to the right end. The others go on a line below where the pane is too
  // narrow for all of them beside it
  const wideOf = (label: string) => (isDesktop ? label.length * 0.8 + 3.7 : label.length + 4)
  const room = columns - wideOf(rows.last) - 1
  let [lines, x] = [1, 0]
  for (const label of rows.labels) {
    if (x && x + 1 + wideOf(label) > room) [lines, x] = [lines + 1, 0]
    x += (x ? 1 : 0) + wideOf(label)
  }
  return list + lines * button + gap
}
