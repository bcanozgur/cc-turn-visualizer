/** Who a block comes from. Blocks and the context bar share these colors. */
export type Source = 'setup' | 'you' | 'claude' | 'tool'
/** One block, one line. k stays the same while the block moves, so it can be followed. */
export type Row = {
  k: string
  kind: Source | 'past' | 'more'
  label: string
  detail: string
  right: string
  /** What right says in tokens, so that rows can be summed up. */
  tokens?: number
  /** Something is happening in it now; since: when that began (ms). */
  isLive?: true
  since?: number
  /** The block it comes out of when first drawn. */
  from?: string
}
/** One moment: what Claude was sent, what came back, what runs on your machine and what waits. */
export type Step = {
  key: string
  type: 'prompt' | 'request' | 'block' | 'stop' | 'tool_start' | 'tool_end' | 'steer' | 'cut' | 'compact' | 'fold' | 'compacted'
  turn: number
  title: string
  hint: string
  past: Row | null
  input: Row[]
  output: Row[]
  machine: Row[]
  /** Work that goes on by itself; Claude hears of it when it ends. */
  background: Row[]
  /** Messages of yours that wait for the next request. */
  queue: Row[]
  read: number
  wrote: number
  isEstimate: boolean
  focus: string
  /** Nothing is under way: what Claude's box holds is from the turn before. */
  isOver?: true
  /** It is your turn: Claude has nothing left to do. */
  isIdle?: true
  /** The context at this moment, where it is not the turn's: a compaction changes it in between. */
  context?: Context
}
/** isFresh: the first turn after a compaction. */
export type Added = { n: number; fresh: number; total: number; cached: number; isFresh?: true }
/** compactAt: where auto-compact runs; 0 when it is off or not known. */
export type Context = { used: number; window: number; compactAt: number; parts: { source: Source; name: string; tokens: number }[] }
export type Slots = { input: number; output: number; machine: number; background: number; queue: number }
export type SceneProps = {
  conv: string
  steps: Step[]
  /** What waits right now, ahead of the steps. Empty in a replay. */
  queue: Row[]
  /** Whether messages the desktop app still holds are among them. */
  seesHeld: boolean
  /** What runs in the background right now; null while the session never had any. */
  background: Row[] | null
  fromStart: boolean
  /** What a block holds, in a few words, by its k. */
  previews: Record<string, string>
  context: Context | null
  added: Added[]
  slots: Slots
  isDesktop: boolean
  /** Lines of the context bar's legend. */
  legend: 1 | 2
  /** Whether the chart and the context bar have boxes; a low terminal has no rows to spare for them. */
  isFramed: boolean
  /** The calm view: no block flies, and each box sums up what it holds. */
  isCalm: boolean
  /** How fast a replay goes; 1 is time to read it. */
  speed: number
  /** Rows the pane keeps for its list of subagents and its buttons, above the note. */
  controls: number
  /** Nothing runs on its own and nothing waits: no subagent, no background work, no message. */
  isQuiet: boolean
  /** Rows the scene has on the desktop app. */
  room: number
}
/** What a subagent was asked, what it did and what came of it, a line each. gave: empty while it works. */
export type Report = { asked: string; did: string; gave: string; isRunning: boolean }
/** A block at work, where the light goes that it breathes with: rows from the top of the scene, and its color. */
export type Light = { y: number; hue: string }
export type AgentRow = { id: string; name: string; isRunning: boolean; note: string }
export type View = Omit<SceneProps, 'slots' | 'isDesktop' | 'legend' | 'isFramed' | 'isCalm' | 'speed' | 'controls' | 'isQuiet' | 'room'> & { title: string; agents: AgentRow[]; report: Report | null; turn: number; turns: number; notice: string }
/** Which conversation and which turn is shown; null: the main one, live. isPlaying: goes on by itself, turn after turn. */
export type Pick = { agent: string | null; turn: number | null; isPlaying?: boolean }
/** The card about the views. on: says which one was just switched to; quiet: that has been read, nothing shows. */
export type Told = '' | 'on' | 'quiet'
/** The conversation this run of Claude Code has open, by its transcript, and since when (ms). */
export type Run = { path: string; at: number }

declare module 'claude-code' {
  interface PluginState {
    'cc-turn-visualizer': { view: Shaped<View>; pick: Shaped<Pick>; allAgents: Shaped<boolean>; run: Shaped<Run>; speed: Shaped<number>; isCalm: Shaped<boolean | null>; told: Shaped<Told>; lights: Shaped<Light[]> }
  }
}
