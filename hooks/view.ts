import type { Added, AgentRow, Context, Report, Row, Source, Step, View } from '../types'
import { lastTime, shortPath, toolName, turnEvents } from './parser.js'
import { sortOut } from './held'
import type { Sent } from './held'
import type { Compaction, Job, Reader, ReplyBlock, Seg, Session, Tool, Turn, TurnEvent } from './parser.js'

export const EMPTY: View = { conv: 'main', title: '', steps: [], queue: [], seesHeld: false, background: null, previews: {}, fromStart: false, context: null, added: [], agents: [], report: null, turn: 0, turns: 0, notice: 'Reading this session…' }
export const WAITING = 'Send a message and watch it travel to Claude and back.'
const LIVE_STEPS = 12
const RECENT = 12_000 // ms: rounds that went by this lately are still being shown
const TURNS = 60
const MOST = 5 // rows kept per group; the scene folds further to its slots

/** A block of the response still streaming, ahead of the transcript. */
export type LiveBlock = { type: 'thinking' | 'text' | 'tool_use'; name?: string; id?: string; text: string; at: number }
/** A compaction under way: the transcript holds nothing of it until it is done. */
export type Compacting = { at: number; isAuto: boolean; focus: string }

export const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')
export const short = (n: number): string => {
  const [v, unit] = n >= 999_500 ? [n / 1e6, 'M'] : n >= 9_950 ? [n / 1e3, 'k'] : [n, '']
  return unit ? (v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')) + unit : num(v)
}
export const dur = (ms: number): string => (ms < 1000 ? Math.max(0, Math.round(ms)) + ' ms' : ms < 59_950 ? (ms / 1000).toFixed(1) + 's' : ms < 72e5 ? Math.round(ms / 6e4) + ' min' : (ms / 36e5).toFixed(1) + 'h')
const clip = (s: string, n: number): string => {
  const line = s.replace(/<\/?system-reminder>/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > n ? line.slice(0, n - 1) + '…' : line
}
// What a tool call still being written is about, from the arguments that have arrived so far.
// The raw JSON says nothing to a reader, and its end changes with every character
const TELLING = ['command', 'file_path', 'pattern', 'query', 'url', 'description', 'skill']
export function callSoFar(json: string): string {
  for (const key of TELLING) {
    const found = new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)').exec(json)?.[1]
    if (!found) continue
    const text = found.replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1')
    return clip(key === 'file_path' ? shortPath(text) : text, 80)
  }
  return ''
}
// Long streams are cut at a point that stays put, so the lines above the last do not reflow
const PAGE = 2000
const steady = (s: string): string => (s.length <= 2 * PAGE ? s : s.slice((Math.floor(s.length / PAGE) - 1) * PAGE))
// Markdown reads as marks once it is on one line
const unmark = (s: string): string => s.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*|`/g, '').replace(/(^|\s)#{1,6}(?=\s)/g, '$1')
const quote = (s: string): string => (s.trim() ? '“' + clip(unmark(s), 80) + '”' : '')
const sizeOf = (s: Seg): string => (s.est ? '~' : '') + short(s.tokens)

const sourceOf = (s: Seg): Source => (s.kind === 'kept' ? (s.who ?? 'claude') : s.kind === 'reply' || s.kind === 'summary' ? 'claude' : s.kind === 'prompt' || s.kind === 'steer' ? 'you' : s.kind === 'tool_result' || s.kind === 'notification' ? 'tool' : 'setup')
// A queued message keeps the key it waited under, by the moment it was sent
const keyOfSeg = (s: Seg): string => (s.kind === 'summary' && s.of ? 'sum' + s.of : s.toolUseId ? 'r' + s.toolUseId : s.queuedAt ? 'q' + s.queuedAt : 's' + s.id)
const keyOfBlock = (n: number, i: number): string => 'b' + n + '.' + i

// What Claude Code calls the things it adds, in a reader's words
const NOTES: Record<string, string> = {
  instructions: 'CLAUDE.md', session_context: 'your account', environment: 'environment', model: 'model name', date: 'the date', skill_listing: 'skills', invoked_skills: 'skills used earlier',
  agent_listing_delta: 'subagent types', mcp_instructions_delta: 'MCP instructions', repl_mcp_servers: 'MCP servers', deferred_tools_delta: 'more tools', auto_mode: 'auto mode rules', auto_mode_exit: 'auto mode off',
  total_tokens_reminder: 'token budget', todo_reminder: 'task list', task_reminder: 'task list', compact_file_reference: 'recent file paths', file: 'a file', edited_text_file: 'a changed file', command: 'a slash command', 'command output': 'command output', meta: 'a note', interrupted: 'that you stopped it',
}
const noteNames = (s: Seg): string[] => [...new Set((s.parts ?? []).filter(p => p.chars > 0).map(p => NOTES[p.name] ?? (/^[A-Z]\w+(:|$)/.test(p.name) ? 'hook output' : p.name.replace(/_/g, ' '))))]

function segRow(s: Seg, tools: readonly Tool[]): Row {
  const base = { k: keyOfSeg(s), kind: sourceOf(s), detail: '', right: sizeOf(s), tokens: s.tokens }
  switch (s.kind) {
    case 'system':
      return { ...base, label: 'Tools + system prompt' }
    case 'context':
      return { ...base, label: 'Project context', detail: 'CLAUDE.md, skills, environment' }
    case 'reminder':
      return { ...base, label: 'System reminder', detail: clip(noteNames(s).join(', '), 80) }
    case 'summary':
      return { ...base, label: 'Summary', detail: 'stands in for the old conversation' }
    case 'kept':
      return { ...base, label: s.label, detail: 'kept word for word' }
    case 'notification':
      return { ...base, label: 'Notification', detail: clip(s.said ?? '', 80) }
    case 'tool_result': {
      const tool = tools.find(t => t.id === s.toolUseId)
      return { ...base, label: 'Tool result', detail: (tool ? [tool.name] : []).concat(tool?.isError ? 'failed' : s.about || []).join(', ') }
    }
    default:
      return { ...base, label: s.label === 'Task' ? 'Task' : 'Your message', detail: quote(s.said ?? s.text) }
  }
}

const blockRow = (n: number, b: ReplyBlock, i: number): Row => ({
  k: keyOfBlock(n, i),
  kind: 'claude',
  label: b.type === 'tool_use' ? 'Tool use' : b.type === 'text' ? 'Text' : 'Thinking',
  detail: b.type === 'tool_use' ? clip((b.name ?? '') + ' ' + b.summary, 80) : quote(b.summary),
  right: '',
})
const replyRows = (x: Turn, seen = x.blocks.length): Row[] => x.blocks.slice(0, seen).map((b, i) => blockRow(x.n, b, i)).slice(-MOST - 3)

function pastRow(x: Turn): Row | null {
  if (!x.from) return null
  const past = x.chain.slice(0, x.from).reduce((n, s) => n + s.tokens, 0)
  const how = !x.cold ? 'from cache' : x.read < past * 0.5 ? 'processed again' : 'partly processed again'
  return { k: 'past', kind: 'past', label: 'Conversation so far', detail: how, right: short(x.isOpen ? past : Math.max(0, x.total - x.fresh.reduce((n, s) => n + s.tokens, 0))) }
}

const newRows = (x: Turn, prev: Turn | null): Row[] => {
  const others = x.fresh.filter(s => s.kind !== 'reply')
  const isMine = (s: Seg) => sourceOf(s) === 'you'
  return [
    ...(prev && x.fresh.some(s => s.kind === 'reply') ? replyRows(prev) : []),
    ...others.filter(s => !isMine(s)).map(s => segRow(s, prev?.tools ?? [])),
    ...others.filter(isMine).map(s => segRow(s, [])),
  ]
}

const keyOf = (e: TurnEvent): string => e.turn.n + ':' + e.type + ('of' in e ? ':' + e.of : '')
const laterOf = (s: Session, i: number): readonly Seg[] => s.turns[i + 1]?.fresh ?? s.pending

const JOBS: Record<Job['kind'], string> = { command: 'Command', agent: 'Subagent', monitor: 'Monitor', script: 'Script' }
// Drawn as they leave the tool result that announced them
const jobRow = (j: Job): Row => ({ k: 'bg' + j.id, kind: 'tool', label: JOBS[j.kind] + (j.kind === 'script' ? ' ' + j.id : ''), detail: clip(j.name, 80), right: '', since: j.start, from: 'r' + j.toolUseId })
// What an earlier run of Claude Code started ended with it, so from the start of this one it is gone
const jobsAt = (s: Session, t: number, since = 0): Row[] => s.jobs.filter(j => j.start <= t && (!j.end || j.end > t) && (t < since || j.start >= since)).map(jobRow)

// Turn i, closed where the run it belongs to ended with the turn still under way. since: when the
// run we watch began
function endedAt(s: Session, i: number, since: number): Turn | undefined {
  const x = s.turns[i]
  const isUnderWay = !!x && i === s.turns.length - 1 && !x.cut && (x.isOpen || goesOn(x))
  if (!isUnderWay || x.t >= since) return x
  return { ...x, cut: { t: lastTime(x), by: x.tools.some(isHandback) ? 'done' : 'end', text: '' } }
}
// It asked for a tool, so another turn follows, whatever reason its reply gave for stopping
const goesOn = (x: Turn): boolean => x.stop === 'tool_use' || x.tools.length > 0
// A subagent may end on a call that hands its report over, in place of a last reply
const isHandback = (t: Tool): boolean => !!t.end && /handback/i.test(t.name)

// Every moment of turn i. live: the blocks streaming in, while its response is open.
export function stepsAt(s: Session, i: number, live: readonly LiveBlock[] = [], since = 0): Step[] {
  const turn = endedAt(s, i, since)
  if (!turn) return []
  const prev = s.turns[i - 1] ?? null
  const isAgent = (s.turns[0]?.fresh ?? []).some(f => f.label === 'Task')
  const streamed = turn.isOpen && !turn.cut ? live.slice(turn.blocks.length) : []
  const x: Turn = !streamed.length ? turn : { ...turn, blocks: [...turn.blocks, ...streamed.map(b => ({ type: b.type, t: b.at, name: b.name && toolName(b.name), id: b.id, text: b.text, summary: b.type === 'tool_use' ? callSoFar(b.text) : b.text }))] }
  const later = laterOf(s, i)
  const events = turnEvents(x, later)
  const at = new Map(events.map((e, j) => [keyOf(e), j]))
  const when = (key: string): number => at.get(x.n + ':' + key) ?? Infinity
  const input = newRows(x, prev)
  const sent = { past: pastRow(x), input, read: x.total, isEstimate: x.isOpen }
  // After a compaction nothing of the turn before is left to show
  const before = prev && !prev.compacts.length
    ? { past: pastRow(prev), input: newRows(prev, s.turns[i - 2] ?? null), output: replyRows(prev), queue: [], read: prev.total, wrote: prev.out, isEstimate: false }
    : { past: null, input: [], output: [], queue: [], read: 0, wrote: 0, isEstimate: false }

  return events.map((e, j): Step => {
    const base = { key: keyOf(e), type: e.type, turn: x.n, ...describe(e, x, input.length, isAgent), focus: focusOf(e, x), background: jobsAt(s, e.t, since) }
    if (e.type === 'prompt') return { ...base, ...before, isOver: true, machine: standing(x.fresh).map(f => ({ ...segRow(f, []), from: 'you' })) }
    const seen = x.blocks.filter((_, k) => j >= when('block:' + k)).length
    const output = replyRows(x, seen)
    const isLast = j === events.length - 1
    const isCut = j >= when('cut')
    if (x.isOpen && isLast && streamed.length) {
      const row = output[output.length - 1]
      const block = streamed[streamed.length - 1]
      if (row && block) {
        row.isLive = true
        row.since = block.at
      }
    } else if (!isCut && j < when('stop') && (seen === 0 || (x.isOpen && isLast))) {
      output.push({ k: 'wait', kind: 'claude', label: 'Claude is responding', detail: '', right: '', isLive: true, since: x.t })
    }
    const jobs = x.tools
      .filter(t => j >= when('tool_start:' + t.id))
      .map((t): Row => {
        const from = keyOfBlock(x.n, x.blocks.findIndex(b => b.id === t.id))
        // Opening the session again writes an end to the calls it finds open
        if (isCut && (!t.end || (x.cut?.by === 'end' && t.end >= since))) return { k: 'r' + t.id, kind: 'tool', label: t.name, detail: clip(t.summary, 80), right: 'stopped', from }
        if (j < when('tool_end:' + t.id)) return { k: 'r' + t.id, kind: 'tool', label: 'Running ' + t.name, detail: clip(t.summary, 80), right: '', isLive: true, since: t.start, from }
        const row = t.result ? segRow(t.result, x.tools) : { k: 'r' + t.id, kind: 'tool' as const, label: 'Tool result', detail: t.name, right: '' }
        return { ...row, detail: row.detail + ', took ' + dur((t.end ?? t.start) - t.start), from }
      })
    const queue = later.filter(f => f.kind === 'steer' && j >= when('steer:' + f.id)).map((f): Row => ({ ...segRow(f, []), right: 'waiting', from: 'you' }))
    return { ...base, ...sent, output, wrote: isCut || j >= when('stop') ? x.out : 0, machine: isCut && x.cut?.by === 'done' ? [] : jobs, queue, ...(isCut || (e.type === 'stop' && !goesOn(x)) ? { isOver: true as const, isIdle: true as const } : {}) }
  })
}

// The summary last of what Claude Code adds, so that a short box still shows it
const standing = (segs: readonly Seg[]): Seg[] => {
  const rank = (f: Seg) => (f.kind === 'kept' ? 1 : f.kind === 'summary' ? 2 : sourceOf(f) === 'you' ? 3 : 0)
  return segs.filter(f => f.kind !== 'reply').sort((a, b) => rank(a) - rank(b))
}

const all = (n: number): string => (n > 1 ? 'all ' + num(n) : '')

// A compaction after turn i, in three moments: Claude reads all of it once more and writes a
// summary, the conversation folds into that, and on your machine it takes the old one's place.
export function compactSteps(s: Session, i: number, running: Compacting | null = null, since = 0): Step[] {
  const x = s.turns[i]
  if (!x) return []
  const whole = contextOf(x, 0, 0, false)
  const tokens = (k: Source) => whole.parts.find(p => p.source === k)?.tokens ?? 0
  const chain = [...x.chain.slice(0, x.from + x.fresh.length), ...(x.reply ? [x.reply] : []), ...x.tools.flatMap(t => (t.result ? [t.result] : []))]
  const later = standing(laterOf(s, i)).filter(f => f.kind === 'summary' || f.kind === 'kept' || f.kind === 'context')
  const list: (Compaction | null)[] = isRunning(x, running) ? [...x.compacts, null] : x.compacts
  return list.flatMap((c, k): Step[] => {
    const id = x.n + '.' + k
    const isAuto = c ? c.trigger === 'auto' : !!running?.isAuto
    const focus = c ? c.focus : (running?.focus ?? '')
    const before = c?.before || whole.used
    const part = (kind: Source, label: string): Row[] => {
      const n = chain.filter(f => sourceOf(f) === kind).length
      return n ? [{ k: 'c' + id + '.' + kind, kind, label, detail: all(n), right: short(tokens(kind)) }] : []
    }
    // A second compaction in a row has only the first one's summary to read
    const parts = k ? [{ k: 'c' + id + '.claude', kind: 'claude' as const, label: 'Last summary', detail: '', right: '' }] : [...part('you', 'Your messages'), ...part('claude', 'Claude’s replies'), ...part('tool', 'Tool results')]
    const ask: Row = { k: 'c' + id + '.ask', kind: 'setup', label: 'Request', detail: focus ? 'summarize, with your focus' : 'summarize all of this', right: '' }
    const step = { turn: x.n, past: null, machine: [], queue: [], background: jobsAt(s, c?.at ?? running?.at ?? 0, since), isEstimate: !c?.before, focus: 'sum' + id }
    const writing: Row = { k: 'sum' + id, kind: 'claude', label: 'Summary', detail: 'Claude is writing it', right: c?.took ? 'took ' + dur(c.took) : '', isLive: true, ...(c ? {} : { since: running?.at ?? 0 }) }
    const first: Step = {
      ...step, key: x.n + ':compact:' + k, type: 'compact', title: 'Compacting the conversation', hint: isAuto ? 'The window is nearly full. Claude sums it all up.' : 'Claude reads all of it once more and sums it up.',
      input: [...parts, ask], output: [writing], read: before, wrote: 0, context: { ...whole, used: before },
    }
    if (!c) return [first]
    const summary = later.find(f => f.kind === 'summary' && f.of === id)
    const own = k === x.compacts.length - 1 ? later : []
    const context = contextAfter(x, c, own)
    const size = summary ? summary.tokens : 0
    const right = size ? '~' + short(size) : ''
    return [
      first,
      { ...step, key: x.n + ':fold:' + k, type: 'fold', title: 'Folding into the summary', hint: 'Old messages and tool results leave the context.', input: [], output: [{ ...writing, detail: 'stands in for all of it', right, isLive: undefined }], read: before, wrote: size, context },
      { ...step, key: x.n + ':compacted:' + k, type: 'compacted', ...(isAuto ? {} : { isIdle: true as const }), title: 'Compacted', hint: short(before) + ' is now ~' + short(context.used) + ' tokens' + (c.took ? ', in ' + dur(c.took) : '') + '. ' + (isAuto ? 'Claude carries on.' : 'Your turn.'), input: [], output: [], machine: own.map(f => (f.kind === 'context' ? { ...segRow(f, []), detail: 'read again from disk' } : segRow(f, []))), read: 0, wrote: 0, context },
    ]
  })
}
const isRunning = (x: Turn, c: Compacting | null): boolean => !!c && (!x.isOpen || !!x.cut) && !x.compacts.some(d => d.at >= c.at)

// What is left: tools and system prompt as they were, the summary, and what is loaded again
function contextAfter(x: Turn, c: Compaction, later: readonly Seg[]): Context {
  const sum = (segs: readonly Seg[]) => segs.reduce((n, f) => n + f.tokens, 0)
  const system = x.chain[0]?.kind === 'system' ? x.chain[0].tokens : 0
  const rest = c.after || sum(later)
  const of = (k: Source) => sum(later.filter(f => f.kind !== 'context' && sourceOf(f) === k))
  const tokens: Record<Source, number> = { setup: 0, claude: of('claude'), tool: of('tool'), you: of('you') }
  tokens.setup = system + Math.max(0, rest - tokens.claude - tokens.tool - tokens.you)
  return { used: system + rest, window: 0, compactAt: 0, parts: (Object.keys(NAMES) as Source[]).map(k => ({ source: k, name: NAMES[k], tokens: tokens[k] })) }
}

function focusOf(e: TurnEvent, x: Turn): string {
  if (e.type === 'block') return keyOfBlock(x.n, e.of)
  if (e.type === 'tool_start' || e.type === 'tool_end') return 'r' + e.tool.id
  if (e.type === 'steer') return keyOfSeg(e.seg)
  const own = x.fresh.find(s => s.kind === 'prompt') ?? x.fresh.find(s => s.kind === 'steer')
  if ((e.type !== 'stop' && e.type !== 'cut') || !x.blocks.length) return own ? keyOfSeg(own) : x.from ? 'past' : keyOfSeg(x.fresh.find(s => s.kind === 'summary') ?? (x.fresh[x.fresh.length - 1] as Seg))
  const text = x.blocks.map(b => b.type).lastIndexOf('text')
  return keyOfBlock(x.n, text < 0 ? x.blocks.length - 1 : text)
}

function describe(e: TurnEvent, x: Turn, added: number, isAgent: boolean): { title: string; hint: string } {
  switch (e.type) {
    case 'prompt': {
      const own = x.fresh.find(s => s.kind === 'prompt')
      if (!own) return { title: 'Something came in', hint: 'Claude Code passes it on to Claude.' }
      return own.label === 'Task' ? { title: 'The main conversation set a task', hint: 'This subagent starts with an empty context.' } : { title: 'You sent a message', hint: 'It joins the end of the conversation.' }
    }
    case 'request': {
      const title = 'Sending to Claude'
      if (x.compact) return { title, hint: 'The summary goes in place of the old conversation.' }
      if (!x.from) return { title, hint: 'First turn: tools and project context go along.' }
      if (x.cold?.reason === 'ttl') return { title, hint: dur(x.cold.idle) + ' break: cache expired, everything is processed again.' }
      if (x.cold?.reason === 'model') return { title, hint: 'New model, empty cache: everything is processed again.' }
      if (x.fresh.some(s => s.kind === 'steer')) return { title, hint: 'The message you added goes along.' }
      const results = x.fresh.filter(s => s.kind === 'tool_result').length
      if (results) return { title, hint: (results === 1 ? 'The tool result goes' : num(results) + ' tool results go') + ' up, with the whole conversation.' }
      return { title, hint: 'The whole conversation, plus ' + added + ' new block' + (added === 1 ? '' : 's') + '.' }
    }
    case 'block':
      if (e.block.type === 'tool_use') return { title: 'Claude asks for ' + (e.block.name ?? 'a tool'), hint: 'It only asks. Claude Code runs it for you.' }
      return { title: e.block.type === 'text' ? 'Claude is writing' : 'Claude is thinking', hint: 'Each reply comes back as blocks.' }
    case 'stop':
      return goesOn(x) ? { title: 'Reply received', hint: 'It asked for a tool, so another turn follows.' } : { title: 'Done', hint: isAgent ? 'This reply goes back to the main conversation.' : 'No more tools to run. Your turn.' }
    case 'cut': {
      if (x.cut?.by === 'error') return { title: 'The request failed', hint: clip(x.cut.text, 160) || 'Nothing is running. Your turn.' }
      if (x.cut?.by === 'done') return { title: 'Done', hint: 'Its report went back to the main conversation.' }
      if (x.cut?.by === 'you') return { title: 'You stopped Claude', hint: 'Nothing is running. Your turn.' }
      return { title: 'Cut short', hint: isAgent ? 'This subagent ended before its reply was in.' : 'Claude Code closed before this turn was over. Your turn.' }
    }
    case 'tool_start':
      return { title: 'Running ' + e.tool.name, hint: 'On your machine. Claude waits for the result.' }
    case 'tool_end':
      return { title: e.tool.name + (e.tool.isError ? ' failed' : ' finished'), hint: 'The result goes to Claude on the next turn.' }
    case 'steer':
      return { title: 'You added a message', hint: 'Queued. It goes out with the next request.' }
  }
}

// What waits for Claude at this moment, the messages the desktop app still holds included. Nothing
// waits on an idle session: what is left there belongs to a run that was cut short
function waiting(s: Session, running: Compacting | null, since: number, sent: readonly Sent[] | null): Row[] {
  const now = Date.now()
  const last = endedAt(s, s.turns.length - 1, since)
  const isIdle = !!last && !isRunning(last, running) && (!!last.cut || (!last.isOpen && !goesOn(last)))
  const { held, came } = sortOut(sent ?? [], s.sent)
  const out = held
    .filter(x => x.at >= since && now - x.at < (isIdle ? 5000 : 900_000) && (!x.flushed || now - x.flushed < 3000))
    .map((x): Row => ({ k: 'h' + x.at, kind: 'you', label: 'Your message', detail: 'held by the app, ' + sizeOfSent(x), right: '', since: x.at, from: 'you' }))
  if (isIdle && now - lastTime(last) > 15_000) return out
  const queued = s.queue
    .filter(q => q.at >= since && !q.text.startsWith('<event'))
    .map((q): Row => {
      const isNotice = q.text.startsWith('<')
      const x = came.get(q.at)
      // It takes over from the row that showed it held, clock and all
      return { k: 'q' + q.at, kind: isNotice ? 'tool' : 'you', label: isNotice ? 'Notification' : 'Your message', detail: isNotice ? clip(summaryOf(q.text), 80) : q.text ? quote(q.text) : x ? sizeOfSent(x) : '', right: '', since: x?.at ?? q.at, from: isNotice ? 'bg' + (/<task-id>([^<]+)</.exec(q.text)?.[1] ?? '') : x ? 'h' + x.at : 'you' }
    })
  return [...queued, ...out]
}
const sizeOfSent = (x: Sent): string => num(x.length) + ' characters' + (x.images ? x.images > 1 ? ' and ' + x.images + ' images' : ' and an image' : '')
const summaryOf = (text: string): string => /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1] ?? (text.replace(/<\/?[a-z][^<>]*>/g, ' ').trim() || 'from background work')

// What is inside each block the steps show, in a few words
function previewsOf(s: Session, from: number, to: number, live: readonly LiveBlock[], running: Compacting | null, sent: readonly Sent[]): Record<string, string> {
  const out: Record<string, string> = { ...Object.fromEntries(sent.map(x => ['h' + x.at, 'The desktop app keeps it until the block Claude is on is in, then hands it over. It tells how long it is, not what it says.'])), wait: 'The request is in. The first block is on its way.' }
  const calls = new Map(s.turns.slice(Math.max(0, from - 1), to + 1).flatMap(x => x.tools.map((t): [string, string] => [t.id, t.name === 'Poll' ? '' : t.summary])))
  const seg = (f: Seg) => {
    const asked = f.toolUseId ? calls.get(f.toolUseId) : ''
    const text = f.kind === 'system' ? (f.toolNames?.length ?? 0) + ' tools: ' + (f.toolNames ?? []).map(toolName).join(', ') : f.parts ? noteNames(f).join(', ') : f.kind === 'summary' || f.kind === 'kept' ? unmark(f.said ?? f.text) : (asked ? clip(asked, 70) + ' → ' : '') + (f.said ?? f.text)
    // Claude Code wraps much of what it adds in tags, which say nothing to a reader
    out[keyOfSeg(f)] = clip(sourceOf(f) === 'you' ? text : text.replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/g, ' '), 240) || 'Empty.'
  }
  for (const x of s.turns.slice(Math.max(0, from), to + 1)) {
    const blocks = [...x.blocks, ...(x.isOpen ? live.slice(x.blocks.length) : [])]
    blocks.forEach((b, i) => {
      const k = keyOfBlock(x.n, i)
      const isStreaming = i >= x.blocks.length
      if (b.type === 'tool_use') {
        const about = isStreaming ? callSoFar(b.text) : (b as ReplyBlock).summary
        out[k] = isStreaming ? (about ? about + '\n' : '') + (b.text ? 'Still writing the call: ' + num(b.text.length) + ' characters so far.' : 'Claude is writing this call.') : b.name === 'Poll' ? 'Claude waits here until something it started reports back.' : clip(about, 240) || 'Called with no arguments.'
      } else if (!b.text) out[k] = isStreaming ? 'Thinking…' : 'Claude Code does not save the text of this thinking.'
      else out[k] = isStreaming ? steady(b.text) : clip(unmark(b.text), 240)
    })
    for (const t of x.tools) out['job.r' + t.id] = clip(t.summary, 240) || 'Runs without arguments.'
    x.fresh.filter(f => f.kind !== 'reply').forEach(seg)
    const focus = x.compacts[x.compacts.length - 1]?.focus ?? running?.focus
    for (let k = 0; k <= x.compacts.length; k++) {
      const c = 'c' + x.n + '.' + k + '.'
      out[c + 'you'] = 'Everything you wrote so far. The summary keeps what you asked for.'
      out[c + 'claude'] = k ? 'The summary the compaction before this one wrote.' : 'What Claude wrote, and every tool it asked for.'
      out[c + 'tool'] = 'The files Claude read and what commands printed.'
      out[c + 'ask'] = focus ? 'Claude Code asks for a summary, with your focus: “' + clip(focus, 160) + '”' : 'Claude Code adds one line at the end of the conversation: sum all of this up.'
      out['sum' + x.n + '.' + k] = 'It keeps your requests and the key code. Details from early on can get lost.'
    }
  }
  // A summary that is done shows its own words
  for (const x of s.turns.slice(Math.max(0, from), to + 1)) x.fresh.filter(f => f.kind === 'summary').forEach(seg)
  s.pending.filter(f => f.kind !== 'reply').forEach(seg)
  for (const q of s.queue) out['q' + q.at] = !q.text ? 'This session records the text only when the message goes out.' : clip(q.text.startsWith('<') ? summaryOf(q.text) : q.text, 240)
  for (const j of s.jobs.slice(-40)) {
    const about = j.name ? clip(j.name, 90) + '\n' : ''
    out['bg' + j.id] = about + (j.kind === 'script' ? 'Claude picks up what it prints through Poll.' : j.kind === 'agent' ? 'It works in a context of its own. Only its report comes back.' : j.kind === 'monitor' ? 'It watches, and tells Claude of every event.' : 'It runs on while Claude works. A notice tells Claude when it ends.')
  }
  const last = s.turns[to - 1]
  if (last) {
    const past = last.chain.slice(0, last.from)
    const count = (k: Source) => past.filter(f => sourceOf(f) === k).length
    const some = (n: number, one: string, more: string) => (n ? [num(n) + ' ' + (n === 1 ? one : more)] : [])
    const held = [...some(count('you'), 'message from you', 'messages from you'), ...some(count('claude'), 'reply', 'replies'), ...some(count('tool'), 'tool result', 'tool results')]
    out.past = held.join(', ') + '. Claude keeps no memory between turns, so all of it is read again.'
  }
  return out
}

// In the order the bar draws them: neighbors stay apart for color-blind readers too
const NAMES: Record<Source, string> = { setup: 'Setup', claude: 'Claude', tool: 'Tool results', you: 'You' }

function contextOf(x: Turn, window: number, compactAt: number, isAgent: boolean): Context {
  const segs = x.chain.slice(0, x.from + x.fresh.length)
  if (x.reply && !x.isOpen) segs.push({ ...x.reply, tokens: x.out })
  const sums: Record<Source, number> = { setup: 0, you: 0, claude: 0, tool: 0 }
  for (const s of segs) sums[sourceOf(s)] += s.tokens
  const used = x.total + x.out
  const scale = used / (sums.setup + sums.you + sums.claude + sums.tool || 1)
  return {
    used,
    window,
    compactAt,
    parts: (Object.keys(NAMES) as Source[]).map(k => ({ source: k, name: isAgent && k === 'you' ? 'Task' : NAMES[k], tokens: Math.round(sums[k] * scale) })),
  }
}

/** reader: only while the subagent runs or its page is open; used: the tokens of its last turn. */
export type AgentSource = { id: string; reader: Reader | null; used: number; name: string; type: string; isRunning: boolean; isOver: boolean; toolUseId: string; window: number }

export function agentRow(a: AgentSource, reportOf: (id: string) => Seg | null): AgentRow {
  const report = a.isRunning ? null : reportOf(a.toolUseId)
  const size = a.used ? short(a.used) : ''
  return { id: a.id, name: clip(a.name, 60) || a.type, isRunning: a.isRunning, note: a.isRunning ? 'running, ' + size : report ? size + ' used, ' + short(report.tokens) + ' returned' : size }
}

// What there is to know of a subagent at a glance: why it is worth a look, and what it spared you
export function reportOf(a: AgentSource, seg: Seg | null): Report {
  const turns = a.reader?.session.turns ?? []
  const [first, last] = [turns[0], turns[turns.length - 1]]
  const tools = turns.reduce((n, x) => n + x.tools.length, 0)
  const task = first?.fresh.find(f => f.kind === 'prompt')
  const answer = last?.blocks.filter(b => b.type === 'text' || /handback/i.test(b.name ?? '')).pop()
  const plain = (text: string) => clip(unmark(text).replace(/\/(?:[\w.@-]+\/){2,}[\w.@-]+/g, shortPath), 240)
  const count = (n: number, one: string) => num(n) + ' ' + one + (n === 1 ? '' : 's')
  return {
    asked: plain(task?.said ?? ''),
    did: count(turns.length, 'turn') + ' and ' + count(tools, 'tool call') + (first && last ? ' in ' + dur(lastTime(last) - first.t) : '') + (a.isRunning ? ' so far' : ''),
    gave: a.isRunning || !seg || !last ? '' : short(seg.tokens) + ' of the ' + short(a.used) + ' tokens it used' + (answer ? ': ' + plain(answer.type === 'text' ? answer.text : answer.summary.replace(/^message: /, '')) : ''),
    isRunning: a.isRunning,
  }
}

const played = (s: Session, i: number, live: readonly LiveBlock[] = [], running: Compacting | null = null, since = 0): Step[] => [...stepsAt(s, i, live, since), ...compactSteps(s, i, running, since)]

// Where the live steps begin: two rounds back, further when they go by faster than they can be shown
function liveFrom(s: Session): number {
  const count = s.turns.length
  let from = count - 2
  while (from > 0 && count - from < 10 && lastTime(s.turns[from - 1] as Turn) > Date.now() - RECENT) from--
  return from
}

// turn: null follows live; a number plays that turn from its start
export function viewOf(s: Session, a: { conv: string; title: string; turn: number | null; agents: AgentRow[]; window: number; compactAt?: number; live?: readonly LiveBlock[]; compacting?: Compacting | null; since?: number; sent?: readonly Sent[] | null }): View {
  const count = s.turns.length
  if (!count) return { ...EMPTY, conv: a.conv, title: a.title, agents: a.agents, notice: WAITING }
  const n = Math.min(count, Math.max(1, a.turn ?? count))
  const x = s.turns[n - 1] as Turn
  const live = a.turn === null ? (a.live ?? []) : []
  const running = a.turn === null ? (a.compacting ?? null) : null
  const from = a.turn === null ? liveFrom(s) : n - 2
  const recent = from < count - 2 ? s.turns.slice(from, count - 2).flatMap((_, i) => played(s, from + i)) : []
  return {
    conv: a.conv + (a.turn === null ? '' : ':' + n),
    title: a.title,
    // A replay opens on the moment before the turn, so its request is seen setting off
    steps: a.turn === null ? [...recent, ...[...played(s, count - 2), ...played(s, count - 1, live, running, a.since)].slice(recent.length ? 0 : -LIVE_STEPS)] : [...played(s, n - 2).slice(-1), ...played(s, n - 1, [], null, a.since)],
    queue: a.turn === null ? waiting(s, running, a.since ?? 0, a.sent ?? null) : [],
    seesHeld: !!a.sent,
    // What an earlier run of Claude Code left behind ended with it
    background: s.jobs.length ? (a.turn === null ? jobsAt(s, Infinity).filter(r => (r.since ?? 0) >= (a.since ?? 0)) : []) : null,
    previews: previewsOf(s, Math.min(n - 4, from - 1), n, live, running, a.turn === null ? (a.sent ?? []).slice(-6) : []),
    fromStart: a.turn !== null,
    context: contextOf(x, a.window, a.compactAt ?? 0, a.conv !== 'main'),
    added: s.turns.slice(Math.max(0, n - TURNS), n).map((t): Added => ({ n: t.n, fresh: t.write + t.input, total: t.total, cached: Math.round((t.read / (t.total || 1)) * 100), ...(t.compact ? { isFresh: true as const } : {}) })),
    agents: a.agents,
    report: null,
    turn: n,
    turns: count,
    notice: s.exact ? '' : 'This transcript has no request records, so turns are inferred from the replies.',
  }
}
