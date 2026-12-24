export type SegKind = 'system' | 'context' | 'prompt' | 'reply' | 'tool_result' | 'steer' | 'reminder' | 'notification' | 'summary' | 'kept'
export type Seg = {
  id: number
  kind: SegKind
  label: string
  text: string
  chars: number
  tokens: number
  est: boolean
  said?: string
  /** What a tool result is, in two or three words; empty when its text speaks for itself. */
  about?: string
  /** Of messages a compaction kept: whose they are. */
  who?: 'you' | 'claude' | 'tool'
  /** Of a summary: which compaction wrote it, "<turn>.<index>". */
  of?: string
  toolUseId?: string
  queuedAt?: number
  isError?: boolean
  toolNames?: string[]
  parts?: { name: string; chars: number }[]
}
export type Tool = { id: string; name: string; summary: string; about: string; start: number; end: number | null; result: Seg | null; isError: boolean }
export type ReplyBlock = { type: string; t: number; name?: string; id?: string; text: string; summary: string }
/** A compaction after a turn. before, after: tokens; after leaves out tools and system prompt. */
export type Compaction = { at: number; trigger: string; before: number; after: number; took: number; focus: string }
export type Turn = {
  n: number
  t: number
  model: string
  ttl: string | null
  thread: boolean
  compact: object | null
  epoch: number
  chain: Seg[]
  from: number
  fresh: Seg[]
  blocks: ReplyBlock[]
  tools: Tool[]
  hooks: { event: string; name: string; toolUseId: string }[]
  stop: string | null
  /** Set on a turn that ended before its time. by 'end': the run of Claude Code did, with the turn open; 'done': a subagent, by handing in its report. */
  cut: { t: number; by: 'you' | 'error' | 'end' | 'done'; text: string } | null
  reply: Seg | null
  compacts: Compaction[]
  opens?: boolean
  prompt?: number
  isOpen: boolean
  read: number
  write: number
  input: number
  out: number
  total: number
  cold: { idle: number; ttl: string | null; reason: 'model' | 'ttl' | 'prefix' } | null
}
/** Work that goes on by itself after the call that started it. end: null while it runs. */
export type Job = { id: string; kind: 'command' | 'agent' | 'monitor' | 'script'; name: string; start: number; end: number | null; toolUseId: string }
export type Session = {
  title: string
  model: string
  exact: boolean
  segs: Seg[]
  turns: Turn[]
  prompts: { n: number; lead: Seg | null; turns: number[] }[]
  pending: Seg[]
  /** Waiting for Claude now, oldest first; text is empty where the session does not record it. */
  queue: { at: number; text: string }[]
  /** When your last messages reached Claude Code. */
  sent: number[]
  jobs: Job[]
}
export type TurnEvent = { turn: Turn; t: number } & (
  | { type: 'prompt' | 'request' | 'stop' | 'cut' }
  | { type: 'block'; block: ReplyBlock; of: number }
  | { type: 'tool_start' | 'tool_end'; tool: Tool; of: string }
  | { type: 'steer'; seg: Seg; of: number }
)
export type Reader = { session: Session; feed(text: string): void; settle(): Session; reportOf(toolUseId: string): Seg | null }

export type Parsed = Omit<Session, 'turns'> & { turns: (Turn & { old: Seg[]; packet: { seg: Seg; hit: number }[] })[]; events: TurnEvent[] }

export function parse(text: string): Parsed
export function shortPath(path: string): string
export function toolName(name: string): string
export function readable(body: string, call: string, scripts: Map<string, string>): { about: string; said: string }
export function createReader(options?: { sidechain?: boolean; keepText?: number }): Reader
export function packetOf(x: Turn): { seg: Seg; hit: number }[]
export function turnEvents(x: Turn, later: readonly Seg[]): TurnEvent[]
export function lastTime(x: Turn): number
