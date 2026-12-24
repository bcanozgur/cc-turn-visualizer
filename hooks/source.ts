import type { EngineInterface } from 'claude-code'

import type { Pick, View } from '../types'
import { readSent } from './held'
import type { Sent } from './held'
import { createReader } from './parser.js'
import type { Reader } from './parser.js'
import { agentRow, EMPTY, reportOf, viewOf, WAITING } from './view'
import type { AgentSource, Compacting, LiveBlock } from './view'

const CHUNK = 4 * 1024 * 1024
const KEEP_TEXT = 600 // the pane shows a line or two of a block; keeps long sessions small in memory
const AGENTS = 6

// A growing .jsonl file: each read takes only the bytes added since the last one
type Tail = { path: string; sidechain: boolean; offset: number; carry: string; reader: Reader }
const tailOf = (path: string, sidechain: boolean): Tail => ({ path, sidechain, offset: 0, carry: '', reader: createReader({ sidechain, keepText: KEEP_TEXT }) })

async function advance($: EngineInterface, tail: Tail, size: number): Promise<void> {
  if (size < tail.offset) Object.assign(tail, tailOf(tail.path, tail.sidechain)) // the file was written anew
  if (size === tail.offset) return
  while (tail.offset < size) {
    const length = Math.min(CHUNK, size - tail.offset)
    const text = tail.carry + (await $.fs.read(tail.path, { offset: tail.offset, length }))
    tail.offset += length
    const cut = text.lastIndexOf('\n') + 1
    tail.reader.feed(text.slice(0, cut))
    tail.carry = text.slice(cut)
  }
  tail.reader.settle()
}

type Meta = { description?: string; agentType?: string; toolUseId?: string }
type AgentTail = Tail & { id: string; meta: Meta }

// The files being read. A subagent's is let go, with all that was read of it, once it is done and its
// page is closed: the list needs one line of it, and opening the page reads it again
let main: Tail | null = null
const agents = new Map<string, AgentTail>()
const lines = new Map<string, { size: number; row: AgentSource }>()
let looked = { dir: '', at: -1, selected: '' as string | null, busy: 0 }
const SETTLE = 5000 // ms the last rows of a subagent may take to land

async function readAgents($: EngineInterface, dir: string, selected: string | null): Promise<AgentSource[]> {
  if (!(await $.fs.exists(dir))) return []
  const known = new Map((await $.agent.list().catch(() => [])).map(a => [a.id, a]))
  const isAtWork = (id: string) => { const s = known.get(id)?.status; return s === 'running' || s === 'pending' || s === 'waiting' }
  // Nothing runs, none was added and the same page is open: what was found still stands
  const { mtimeMs } = await $.fs.stat(dir)
  const busy = [...known.keys()].some(isAtWork) ? Date.now() : looked.busy
  const isSame = looked.dir === dir && looked.at === mtimeMs && looked.selected === selected
  looked = { dir, at: mtimeMs, selected, busy }
  if (isSame && Date.now() - busy > SETTLE) return found

  const files = (await $.fs.list(dir)).filter(f => f.kind === 'file' && /^agent-.+\.jsonl$/.test(f.name)).sort((a, b) => b.mtimeMs - a.mtimeMs)
  const idOf = (name: string) => name.slice('agent-'.length, -'.jsonl'.length)
  const shown = files.filter((f, i) => i < AGENTS || idOf(f.name) === selected)
  const out: AgentSource[] = []
  for (const f of shown) {
    const id = idOf(f.name)
    const info = known.get(id)
    const state = { isRunning: isAtWork(id), isOver: !!info && !isAtWork(id) }
    const isOpen = state.isRunning || id === selected
    const line = lines.get(id)
    if (!isOpen && line?.size === f.size) {
      agents.delete(id)
      out.push({ ...line.row, ...state })
      continue
    }
    const path = dir + '/' + f.name
    let a = agents.get(id)
    const isNew = !a
    if (!a) agents.set(id, (a = { ...tailOf(path, true), id, meta: {} }))
    if (isNew || (state.isRunning && !a.meta.toolUseId)) {
      const raw = await $.fs.read(path.replace(/\.jsonl$/, '.meta.json')).catch(() => '{}')
      try { a.meta = JSON.parse(raw) as Meta } catch { /* half written: the next read gets it */ }
    }
    await advance($, a, f.size)
    const last = a.reader.session.turns[a.reader.session.turns.length - 1]
    const row: AgentSource = {
      id,
      reader: null,
      used: last ? last.total + last.out : 0,
      name: a.meta.description ?? info?.description ?? '',
      type: a.meta.agentType ?? info?.type ?? 'subagent',
      ...state,
      toolUseId: a.meta.toolUseId ?? '',
      window: info?.contextWindowSize ?? 0,
    }
    lines.set(id, { size: f.size, row })
    if (!isOpen) agents.delete(id)
    out.push(isOpen ? { ...row, reader: a.reader } : row)
  }
  const ids = new Set(out.map(a => a.id))
  for (const id of agents.keys()) if (!ids.has(id)) agents.delete(id)
  for (const id of lines.keys()) if (!ids.has(id)) lines.delete(id)
  return out
}
/** What is held in memory now: the conversations read, by the subagent's id. */
export const held = (): string[] => [...agents.keys()]

let found: AgentSource[] = []
let window = 0
let compactAt = 0
let since = 0 // when this run took up the conversation; what is older and still open is over
let sent: Sent[] | null = null
let measuredTurns = -1
let notice = WAITING

// Reads what was added to the files since the last time. Gives back a mark of all that was read: the
// same mark, the same view
export async function pull($: EngineInterface, pick: Pick, transcriptPath: string, startedAt: number): Promise<string> {
  since = startedAt
  if (!transcriptPath || !(await $.fs.exists(transcriptPath))) {
    main = null
    notice = transcriptPath ? WAITING : 'This session keeps no transcript on your machine, so there is nothing to show.'
    return notice
  }
  if (main?.path !== transcriptPath) { // /clear or /resume: another conversation
    main = tailOf(transcriptPath, false)
    agents.clear()
    lines.clear()
    found = []
    looked = { dir: '', at: -1, selected: '', busy: 0 }
    measuredTurns = -1
  }
  await advance($, main, (await $.fs.stat(transcriptPath)).size)
  found = await readAgents($, transcriptPath.replace(/\.jsonl$/, '') + '/subagents', pick.agent)
  sent = await readSent($).catch(() => null)
  // Where auto-compact runs comes with /context's own breakdown, asked once a turn
  const turns = main.reader.session.turns.length
  if (turns !== measuredTurns) await measure($, turns)
  return JSON.stringify([main.path, main.offset, since, found.map(a => [a.id, a.isRunning, a.isOver, a.used, a.reader ? agents.get(a.id)?.offset : 0]), sent, window, compactAt])
}
async function measure($: EngineInterface, turns: number): Promise<void> {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  measuredTurns = turns
  const compactWindow = context.breakdown?.rawMaxTokens ?? 0
  window = compactWindow > 0 && compactWindow < context.window ? compactWindow : context.window
  compactAt = (context.breakdown?.isAutoCompactEnabled && context.breakdown.autoCompactThreshold) || 0
}

// The view of what has been read, from memory alone. live: the blocks streaming in now, by the
// loop they belong to ('' is the main conversation)
export function compose(pick: Pick, live: ReadonlyMap<string, readonly LiveBlock[]>, compacting: Compacting | null): View {
  if (!main) return { ...EMPTY, notice }
  const reader = main.reader
  const agent = found.find(a => a.id === pick.agent)
  if (agent?.reader) return { ...viewOf(agent.reader.session, { conv: 'agent.' + agent.id, title: agent.name || agent.type, turn: pick.turn, agents: [], window: agent.window, live: live.get(agent.id), since: agent.isOver ? Infinity : since }), report: reportOf(agent, reader.reportOf(agent.toolUseId)) }
  const view = viewOf(reader.session, { conv: 'main', title: '', turn: pick.turn, agents: found.map(a => agentRow(a, id => reader.reportOf(id))), window, compactAt, live: live.get(''), compacting, since, sent })
  // Another conversation is a scene of its own, not a jump within this one
  return { ...view, conv: view.conv + '@' + main.path }
}
