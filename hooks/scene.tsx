import type { ClientModule, ClientSurface, RenderElement } from 'claude-code'

import type { Added, Context, Light, Row, SceneProps, Slots, Source, Step } from '../types'
import { DESKTOP, FAINT, footOf, hasLimit, PACE, TERMINAL } from './size'
import type { Metrics } from './size'

// The scene: Claude's box on top (what it reads, what it writes), your machine's below it, then
// what runs in the background and the messages that wait. Claude's box keeps its size whatever it
// holds. The others fold to their title once they have been empty for a while, and grow only when
// something needs the room. A block is one line and is followed by its key, so it glides from
// where it was to where it is now.

/** The boxes that fold, from the top. */
type Box = 'machine' | 'background' | 'queue'
const BOXES: readonly Box[] = ['machine', 'background', 'queue']
type Zone = 'input' | 'output' | Box
type Spot = Row & { y: number; zone: Zone }
/** Rows each box that folds has open now; 0 is just the title. */
export type Open = Record<Box, number>
/** What each of them holds; null leaves the box out. */
type Held = Record<Box, Row[] | null>
type Drawn = { rows: Spot[]; title: number; inTop: number; outTop: number; claude: [number, number]; note: number; foot: number; height: number } & Record<Box, [number, number]>

// Motion runs on time, not on frames: a late frame lands further along, never slower
const FRAME = { terminal: 50, desktop: 32, soft: 80 } // ms; soft: a color that fades, a number that counts
// Every frame makes the desktop app go through the whole pane, so none is drawn unless something is due to
// look different. The light a block at work breathes with is a picture that moves by itself, laid under
// the scene by the pane: see lights
const TELL = { first: 1000, then: 10_000 } // ms between two looks at the clock, for rows that count: past a minute in tens of seconds
const SPIN_STEP = { busy: 500, alone: 1000 } // the terminal's spinner, while Claude works and once it is done
const SWEEP = { ms: 1500, every: 2400 } // the light on the context bar while Claude compacts
// How long a step stays while live: just enough to follow it. A replay takes PACE, time to read it
const LIVE: Record<Step['type'], number> = { prompt: 900, request: 1600, block: 320, stop: 300, tool_start: 1000, tool_end: 800, steer: 1000, cut: 300, compact: 1400, fold: 2200, compacted: 1600 }
const CALM = 800 // the least a step stays in the calm view
const CATCH_UP = 0.5 // of that, once the scene trails a live conversation by several steps
const LAND = 600 // ms a block that has arrived takes to cool down
const DRAIN = 1700 // ms the context bar takes to empty when a compaction folds the conversation

// Validated on light and dark for the bar's order: setup, Claude, tool results, you (CVD and contrast)
const HUE: Record<Source, string> = { setup: '#8a78ea', claude: '#e76624', tool: '#00a888', you: '#338ced' }
const GRAY = '#8a8a86' // what is no source of its own: the past, a fold, the chart
const DARK = '#161616'
const ACCENT = HUE.claude // the one color of the calm view's rows: it marks what is at work
const hueOf = (k: Row['kind']): string => (k === 'past' || k === 'more' ? GRAY : HUE[k])

const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')
const short = (n: number): string => {
  const [v, unit] = n >= 999_500 ? [n / 1e6, 'M'] : n >= 9_950 ? [n / 1e3, 'k'] : [n, '']
  return unit ? (v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')) + unit : num(v)
}
// The last lines of a text still streaming, broken at words as a terminal would: the line being
// written grows, and a full one moves up whole. Nothing slides sideways, so it can be read
export function lastLines(text: string, room: number, count: number): string[] {
  const lines: string[] = []
  for (const part of text.split(/\n+/)) {
    let line = ''
    for (const word of part.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > room) { lines.push(line); line = '' }
      line += (line ? ' ' : '') + word
    }
    if (line) lines.push(line)
  }
  return lines.slice(-count)
}
const clock = (ms: number): string => (ms < 60_000 ? Math.max(0, Math.floor(ms / 1000)) + 's' : Math.floor(ms / 60_000) + 'm ' + (Math.floor(ms / TELL.then) % 6) + '0s')

// What waits as the scene stands at a step. Live, that is what waits now, and what has left the
// queue already but is still to be seen leaving
function waitingAt(props: SceneProps, step: Step): Row[] {
  if (props.fromStart) return step.queue
  const sent = new Set(step.input.map(r => r.k))
  const rows = new Map(step.queue.map(r => [r.k, r]))
  for (const s of props.steps.slice(props.steps.indexOf(step))) if (s.turn === step.turn) for (const r of s.queue) rows.set(r.k, r)
  for (const r of props.queue) rows.set(r.k, r)
  return [...rows.values()].filter(r => !sent.has(r.k)).sort((a, b) => (a.since ?? 0) - (b.since ?? 0) || a.k.localeCompare(b.k))
}

// The newest rows that fit; what does not becomes one "+n" line, but never your own message nor
// the summary a compaction left
function fit(rows: Row[], slots: number, k: string): Row[] {
  if (rows.length <= slots) return [...rows]
  const own = rows.filter(r => r.kind === 'you').slice(-1)
  const mine = slots > 2 ? [...rows.filter(r => r.k.startsWith('sum')), ...own] : own
  const rest = rows.filter(r => !mine.includes(r))
  const room = Math.max(0, slots - mine.length - 1)
  const hidden = rest.length - room
  return [{ k, kind: 'more', label: '+' + hidden + ' more', detail: '', right: '' }, ...(room ? rest.slice(-room) : []), ...mine]
}

export function layout(step: Step, held: Held, open: Open, slots: Slots, m: Metrics, footHeight: number, inRows = 1 + slots.input): Drawn {
  const rows: Spot[] = []
  const pitch = m.row + m.gap
  const put = (list: Row[], y: number, zone: Zone) => list.forEach((r, i) => rows.push({ ...r, zone, y: y + i * pitch }))
  const title = m.edge
  const inTop = title + m.cap
  let y = inTop + m.cap
  // Every part builds up from the bottom: the first is lowest, the newest right under the title, so
  // what happens now is always in the same place. The past is the ground the rest stands on. The
  // first turn has none, and its blocks take that line too
  const input = fit(step.input, slots.input + (step.past ? 0 : 1), 'more.in').reverse()
  put([...input, ...(step.past ? [step.past] : [])], y, 'input')
  y += inRows * pitch + m.split
  const outTop = y
  y += m.cap
  put(fit(step.output, slots.output, 'more.out').reverse(), y, 'output')
  y += slots.output * pitch + m.edge
  const claude: [number, number] = [0, y]
  const boxes: Record<Box, [number, number]> = { machine: [y, 0], background: [y, 0], queue: [y, 0] }
  for (const box of BOXES) {
    const list = held[box]
    boxes[box] = [y, 0]
    if (!list) continue
    const top = y + m.between
    y = top + m.edge + m.cap
    // What still runs stands above what is done
    const ordered = [...list.filter(r => !r.isLive), ...list.filter(r => r.isLive)]
    put(fit(ordered, slots[box], 'more.' + box).reverse(), y, box)
    y += open[box] ? open[box] * pitch + m.edge : 1 - m.cap + m.edge
    boxes[box] = [top, y - top]
  }
  const note = y + m.between
  const foot = note + m.note + m.after
  return { rows, title, inTop, outTop, claude, ...boxes, note, foot, height: foot + footHeight }
}

// The calm view: a box says in a row or two what it holds. One row stands for all of a kind, under
// the key of the newest, and only its text changes while a turn runs
const calmSlots = (s: Slots): Slots => ({ input: Math.max(3, s.input), output: 1, machine: 2, background: 1, queue: 1 })
const MANY: Record<string, string> = { 'Tool result': 'Tool results', Notification: 'Notifications', 'Your message': 'Your messages', 'System reminder': 'System reminders' }
const listOf = (words: string[]): string => [...new Set(words.filter(Boolean))].join(', ')
export function gather(rows: readonly Row[], box: Zone): Row[] {
  const kindOf = (r: Row) => (box === 'background' ? 'jobs' : /^b\d/.test(r.k) ? 'reply' : r.isLive && box === 'machine' ? 'running' : r.label)
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const kind = kindOf(r)
    const group = [...(groups.get(kind) ?? []), r]
    groups.delete(kind) // the newest kind goes last, as the newest row does
    groups.set(kind, group)
  }
  return [...groups].map(([kind, group]): Row => {
    const last = group[group.length - 1] as Row
    if (group.length === 1 || (kind === 'reply' && last.isLive)) return last
    const n = group.length
    const since = group.reduce((t, r) => Math.min(t, r.since ?? Infinity), Infinity)
    const sum = group.reduce((t, r) => t + (r.tokens ?? NaN), 0)
    const row = { ...last, right: sum >= 0 ? (group.some(r => r.right.startsWith('~')) ? '~' : '') + short(sum) : '', ...(since < Infinity ? { since } : {}) }
    const calls = group.filter(r => r.label === 'Tool use').map(r => r.detail.split(' ')[0] ?? '')
    const told = group.filter(r => r.label !== 'Thinking')
    if (kind === 'reply' && told.length === 1) return told[0] as Row
    if (kind === 'reply') return { ...row, label: box === 'input' ? 'Last reply' : 'Reply', detail: listOf([...group.filter(r => r.label !== 'Tool use').map(r => r.label.toLowerCase()), calls.length > 1 ? calls.length + ' tool calls: ' + listOf(calls) : calls.length ? 'tool use: ' + calls[0] : '']) }
    if (kind === 'running') return { ...row, label: 'Running ' + n + ' tools', detail: listOf(group.map(r => r.label.replace(/^Running /, ''))) }
    if (kind === 'jobs') return { ...row, label: n + ' jobs', detail: listOf(group.map(r => r.detail || r.label)) }
    if (kind === 'Tool result') return { ...row, label: 'Tool results', detail: n + ' from ' + listOf(group.map(r => r.detail.split(',')[0] ?? '')) }
    return { ...row, label: MANY[kind] ?? kind, detail: n + (last.detail ? ', last: ' + last.detail : '') }
  })
}
function calmed(step: Step): Step {
  const lists = { input: gather(step.input, 'input'), output: gather(step.output, 'output'), machine: gather(step.machine, 'machine') }
  // What came out of a block now comes out of the row that stands for it
  const stands = new Map((['input', 'output'] as const).flatMap(box => {
    const reply = lists[box].find(r => /^b\d/.test(r.k))
    return reply ? step[box].filter(r => /^b\d/.test(r.k)).map(r => [r.k, reply.k] as const) : []
  }))
  const link = (r: Row): Row => (r.from && stands.has(r.from) ? { ...r, from: stands.get(r.from) as string } : r)
  return { ...step, input: lists.input.map(link), output: lists.output.map(link), machine: lists.machine.map(link) }
}

// What the moment is about: the work at hand, and by its links what that came out of. The rest
// fades. null: all of it matters
export function concernOf(step: Step, held: Held): Set<string> | null {
  if (step.type === 'compact' || step.type === 'fold' || step.type === 'compacted' || step.isOver) return null
  const writing = step.output.filter(r => r.isLive)
  const running = step.machine.filter(r => r.isLive)
  const isReading = step.type === 'request' || writing.some(r => r.k === 'wait')
  const about = [
    ...(isReading ? [...step.input, ...(step.past ? [step.past] : [])] : []),
    ...(writing.length || running.length || step.machine.length ? writing : step.output),
    ...(running.length ? running : step.machine), // done, they are what goes out next
    ...(held.background ?? []),
    ...(held.queue ?? []),
  ]
  const from = new Map([...step.input, ...step.output, ...step.machine].map(r => [r.k, r.from]))
  const out = new Set(about.map(r => r.k))
  for (const r of about) for (let k = r.from; k && !out.has(k); k = from.get(k)) out.add(k)
  return out
}

// How long a block travels: long enough for the eye to follow it from one box to the other
const flightOf = (from: number, to: number): number => 480 + Math.min(16, Math.abs(to - from)) * 42
const STAGGER = 130 // between blocks that leave together

// One value on its way from a to b
type Tween = { a: number; b: number; at: number; ms: number; isTurned: boolean; isFlight: boolean }
type Leaving = Row & { y: number; to: number; at: number; ms: number }
/** Where the boxes stand now, top and height, where Claude's output begins and where the last box ends. */
type Stand = Record<Box, [number, number]> & { outTop: number; end: number }
/** A block as it is drawn now. isDue: off to another place, or about to be; isMoving: in the air. */
type Placed = Row & { y: number; isDue: boolean; isMoving: boolean }
type Machine = {
  props: SceneProps
  conv: string
  at: string
  now: number
  clock: number
  next: number // when the next step may start
  until: number // when something ends that no motion stands for
  tweens: Map<string, Tween>
  leaving: Leaving[]
  zones: Map<string, Zone>
  trips: Map<string, boolean> // the blocks between Claude's box and yours; true on the way up
  unborn: Set<string> // new rows whose place is still taken by a block that is leaving it
  open: Open
  emptyAt: Record<Box, number> // when each was last seen in use
  shown: Drawn | null
  step: Step | null
  skippedTo: string // the step it last went to by leaving out others
  moment: Step | null // the step it stands at, kept should it drop off the list
  over: string
  cols: number
  isCalm: boolean
  drawnAt: number // when it was last drawn
  lit: string | null // the lights the pane was last told of
  ms: number // how long the timer now running takes, 0 when none does
  spent: number // how much of that was counted already, as new props came in
  stop: (() => void) | undefined
  inAt: number // when all of them were last in use
  inRows: number // lines the calm view keeps for what Claude reads
  chartAt: number // where the chart starts now
  scale: number // what the chart's upper line stands for
  note: string // the block the note is about
  noteAt: number // when it last turned to another
}
type State = { m: Machine; v: number; wake: () => void }

const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)
const slow = (t: number): number => 1 - (1 - t) ** 2
const isUnderWay = (t: Tween | undefined, now: number): boolean => !!t && t.ms > 0 && now > t.at && now < t.at + t.ms
const valueOf = (t: Tween, now: number): number => t.a + (t.b - t.a) * (t.isTurned ? slow : ease)(Math.max(0, Math.min(1, (now - t.at) / (t.ms || 1))))

// Heads for b from wherever the value is now: a new step turns a flight, it never cuts or pauses it
function aim(m: Machine, k: string, b: number, from: number | undefined, wait: number, ms: number, isFlight = false): void {
  const t = m.tweens.get(k)
  if (t && t.b === b) return
  const now = t ? valueOf(t, m.now) : (from ?? b)
  const a = ms ? now : b
  const isTurned = isUnderWay(t, m.now)
  // A flight that still waits its turn keeps it
  const isWaiting = !!t && t.isFlight && m.now <= t.at
  const next = {
    a, b, isTurned,
    at: isWaiting ? Math.max(t.at, m.now + wait) : m.now + (isTurned ? 0 : wait),
    ms: a === b ? 0 : isWaiting ? Math.max(ms, t.ms) : ms,
    isFlight: isFlight || (!!t?.isFlight && m.now < t.at + t.ms),
  }
  m.tweens.set(k, next)
}

// Blocks that set off together go one by one, in the order given, and each waits until it runs into
// none of those ahead of it. under: the ones already in the air. at: ms from now
type Way = { k: string; from: number; to: number; at: number; ms: number; isTurned?: boolean }
export function departures(ways: readonly Way[], under: readonly Way[], row: number): Map<string, number> {
  const y = (w: Way, t: number) => mix(w.from, w.to, (w.isTurned ? slow : ease)(Math.max(0, Math.min(1, (t - w.at) / w.ms))))
  const meet = (a: Way, b: Way): boolean => {
    for (let t = Math.max(a.at, b.at); t < Math.min(a.at + a.ms, b.at + b.ms); t += 20) if (Math.abs(y(a, t) - y(b, t)) < row) return true
    return false
  }
  const ahead = [...under]
  const out = new Map<string, number>()
  for (const w of ways) {
    let at = w.at
    while (at < w.at + 1400 && ahead.some(o => meet({ ...w, at }, o))) at += 40
    if (at >= w.at + 1400) at = w.at // no way around it
    ahead.push({ ...w, at })
    out.set(w.k, at)
  }
  return out
}

const indexOf = (m: Machine): number => m.props.steps.findIndex(s => s.key === m.at)

// The step after i. Far behind the live conversation it leaves out whole rounds rather than rush
// through them. One it has begun it shows to its end, down to the machine and back up to Claude
function nextOf(m: Machine, at: number): number {
  const { steps, fromStart, isCalm } = m.props
  // The step it stood at is gone: go on with the first one of that turn, or of the next there is
  const same = at < 0 && m.at !== '' ? steps.findIndex(s => s.turn >= parseInt(m.at)) : -1
  const i = at >= 0 ? at : same >= 0 ? same - 1 : m.at === '' ? -1 : steps.length - 2
  const behind = steps.length - 1 - i
  // The calm view shows where things stand, and leaves out what came and went in the meantime
  if ((m.at === '' || isCalm) && !fromStart) return steps.length - 1
  if (fromStart || behind <= 8) return i + 1
  const here = steps[i]
  // Not twice in a row: where it has just skipped to, it shows a round first
  if (!here || here.type === 'request') return here && here.key === m.skippedTo ? i + 1 : Math.max(i + 1, steps.findLastIndex(s => s.type === 'request'))
  // A round with a great many tools is cut short all the same
  const end = steps.findLastIndex(s => s.turn === here.turn)
  return end - i > 12 ? end - 3 : i + 1
}

// A block that crosses from one box to another gets there and stays a moment before the next step may
// take it away: turned halfway, nobody could tell where it went
function isSettled(m: Machine, to: Step | undefined): boolean {
  for (const k of m.trips.keys()) {
    const t = m.tweens.get(k)
    const zone = m.zones.get(k)
    if (!t || !zone || m.now >= t.at + t.ms + LAND) continue
    if (zone === 'background' || zone === 'queue') { if (m.now < t.at + t.ms) return false }
    else if (!to?.[zone].some(r => r.k === k)) return false
  }
  return true
}

function follow(m: Machine, to: number): void {
  const { steps, fromStart, isCalm } = m.props
  const step = steps[to]
  if (!step) return
  const was = steps.findIndex(s => s.key === m.at)
  if (was >= 0 && to > was + 1) m.skippedTo = step.key
  m.at = step.key
  m.next = m.now + (fromStart ? PACE[step.type] : isCalm ? Math.max(CALM, LIVE[step.type]) : LIVE[step.type] * (steps.length - 1 - to > 3 ? CATCH_UP : 1))
}

// Where the boxes stand now. Only their heights are in motion: each starts where the one above
// ends, and every row keeps its place within its box, so nothing can drift apart
function standing(m: Machine, drawn: Drawn, size: Metrics): Stand {
  const out: Stand = { machine: [0, 0], background: [0, 0], queue: [0, 0], outTop: drawn.outTop, end: drawn.claude[1] }
  for (const box of BOXES) {
    const t = m.tweens.get('n.' + box)
    const room = t ? valueOf(t, m.now) : roomOf(drawn, box, size)
    const gap = Math.min(size.between, room)
    out[box] = [out.end + gap, room - gap]
    out.end += room
  }
  return out
}
const roomOf = (drawn: Drawn, box: Box, size: Metrics): number => (drawn[box][1] ? drawn[box][1] + size.between : 0)
// The output counts from its own title: a pane that gets a line more moves both at once
const topIn = (at: Stand | Drawn, zone: Zone): number => (zone === 'input' ? 0 : zone === 'output' ? at.outTop : at[zone][0])

function begin(m: Machine) {
  const first = m.props.fromStart ? m.props.steps[0] : m.props.steps[m.props.steps.length - 1]
  m.conv = m.props.conv
  m.at = first?.key ?? ''
  m.tweens.clear()
  m.zones.clear()
  m.trips.clear()
  m.unborn.clear()
  m.scale = 0
  m.inRows = 0
  m.leaving = []
  m.open = { machine: 0, background: 0, queue: 0 }
  m.shown = null
  m.step = null
  m.moment = null
  m.next = m.now + (first && m.props.fromStart ? 500 : 0)
}

const isLive = (s: Step | undefined): boolean => !!s && [...s.output, ...s.machine].some(r => r.isLive)

// Opens a box for what it has to hold, never less than it already has; folds it once it has been
// empty for long enough that this is no gap between two tools
const LINGER = { machine: 8000, done: 1500, background: 6000, queue: 1200 }
function unfold(m: Machine, step: Step, held: Held, slots: Slots, isCalm: boolean): void {
  for (const box of BOXES) {
    const count = Math.min(held[box]?.length ?? 0, slots[box])
    const need = count && isCalm ? slots[box] : count // the calm view opens a box once, for all it may hold
    if (need) {
      m.emptyAt[box] = m.now
      if (need > m.open[box]) m.open = { ...m.open, [box]: need }
    } else if (m.open[box] && m.now - m.emptyAt[box] >= lingerOf(box, step, isCalm)) m.open = { ...m.open, [box]: 0 }
  }
}
// In the calm view an open box stays that way while the turn goes on
const lingerOf = (box: Box, step: Step, isCalm: boolean): number => (isCalm && !step.isOver && step.type !== 'stop' ? 60_000 : box !== 'queue' && step.type === 'stop' ? LINGER.done : LINGER[box])

// Moves the scene's clock on to now. least: what has passed at any rate, where the computer's clock tells less
function pass(m: Machine, least: number): void {
  const real = Date.now()
  const passed = Math.max(least, Math.min(TELL.then, real - m.clock))
  m.clock = real
  m.spent += passed
  // A replay's speed is that of its clock: steps, flights and glows all keep to it
  m.now += passed * (m.props.fromStart ? m.props.speed : 1)
}

// What only fades or counts, and moves nothing
const isSoft = (k: string): boolean => /^(n\.(c|over|sleep|edge|read|wrote|bar)\b|[lf]\.)/.test(k)

/** How long until the scene has something new to show (ms of its clock). Infinity: not before it gets new props. */
export function dueIn(m: Machine, isStill: boolean): number {
  const { steps, isDesktop, fromStart } = m.props
  const frame = isDesktop ? FRAME.desktop : FRAME.terminal
  const soft = isDesktop ? FRAME.soft : FRAME.terminal
  let at = Infinity
  // Something under way between two moments, until it has been drawn at its end
  const span = (from: number, to: number, every: number) => { if (to > from && to > m.drawnAt) at = Math.min(at, Math.max(from, m.drawnAt) + every) }
  for (const [k, t] of m.tweens) span(t.at, t.at + t.ms, isSoft(k) ? soft : frame)
  for (const r of m.leaving) span(r.at, r.at + r.ms, frame)
  for (const k of m.trips.keys()) { const t = m.tweens.get(k); if (t) span(t.at + t.ms, t.at + t.ms + LAND, soft) }
  if (m.until > m.drawnAt) at = Math.min(at, m.drawnAt + soft)
  const i = indexOf(m)
  const step = steps[i]
  if (steps.length - 1 > i) at = Math.min(at, Math.max(m.next, m.drawnAt + (m.next > m.drawnAt ? 0 : soft)))
  if (step) for (const box of BOXES) if (m.open[box]) at = Math.min(at, Math.max(m.drawnAt + soft, m.emptyAt[box] + lingerOf(box, step, m.isCalm)))
  if (m.isCalm && m.inRows > 3) at = Math.min(at, Math.max(m.drawnAt + soft, m.inAt + SPARE + 1))
  // Everything that waits or runs counts its time; what runs turns its spinner too, on the terminal
  const drawn = Date.now() - (m.now - m.drawnAt)
  const count = (rows: readonly Row[] | null | undefined) => {
    for (const r of rows ?? []) if (r.since && !fromStart) at = Math.min(at, m.drawnAt + (drawn - r.since < 60_000 ? TELL.first : TELL.then - ((drawn - r.since) % TELL.then)))
  }
  const isBusy = isLive(step)
  const jobs = fromStart ? step?.background : m.props.background
  if (step?.type === 'compact' && !isStill && !m.isCalm) at = Math.min(at, m.drawnAt + soft)
  else if (!isDesktop && !isStill && (isBusy || jobs?.length)) at = Math.min(at, m.drawnAt + (isBusy ? SPIN_STEP.busy : SPIN_STEP.alone))
  for (const rows of [step?.output, step?.machine, jobs, m.props.queue]) count(rows)
  return Math.max(0, at - m.now)
}

// Moves the clock on, and to the next step once it is time; true when there is something to draw
export function tick(m: Machine, isStill: boolean): boolean {
  const { steps } = m.props
  pass(m, m.ms - m.spent)
  m.spent = 0
  const i = indexOf(m)
  if (steps.length - 1 > i && (i < 0 || m.now >= m.next)) {
    const to = nextOf(m, i)
    if (isSettled(m, steps[to])) {
      follow(m, to)
      return true
    }
  }
  return dueIn(m, isStill) < 2
}

// Gives every block its flight to where the step puts it
function place(m: Machine, drawn: Drawn, step: Step, size: Metrics, isReduced: boolean): void {
  const isStill = isReduced || m.isCalm // no block moves; what is new is just there
  const isFirst = !m.shown
  const isNewStep = m.step?.key !== step.key
  // A pane that gets taller or lower is no motion: what is at rest is in its new place at once
  const isResized = !!m.shown && m.shown.outTop !== drawn.outTop
  const isSending = step.type === 'request'
  for (const box of BOXES) aim(m, 'n.' + box, roomOf(drawn, box, size), undefined, 0, isFirst || isReduced ? 0 : FOLD)
  const stand = standing(m, drawn, size)
  const yOf = (k: string) => { const t = m.tweens.get(k); const z = m.zones.get(k); return t && z && topIn(stand, z) + valueOf(t, m.now) }
  const keys = new Set(drawn.rows.map(r => r.k))
  const pastY = drawn.rows.find(r => r.kind === 'past')?.y
  const time = (from: number, to: number) => (isStill ? 0 : flightOf(from, to))
  // Staged: last turn's input folds into the past, then the new blocks set off one by one. Once
  // Claude has compacted, the whole conversation folds into the summary, the lowest block first.
  // All of them speed up alike, so none ever runs into the one ahead
  const isFold = step.type === 'fold'
  const to = isSending ? pastY : isFold ? drawn.rows[0]?.y : undefined
  if (isNewStep && m.shown && !isStill && to !== undefined) {
    const outTop = m.shown.outTop
    const gone = m.shown.rows.filter(r => !keys.has(r.k) && r.kind !== 'more' && r.k !== 'wait' && r.k !== 'past' && r.y < outTop).map(r => ({ ...r, y: yOf(r.k) ?? r.y })).sort((a, b) => b.y - a.y)
    const far = Math.max(...gone.map(r => Math.abs(to - r.y)))
    m.leaving = gone.map((r, i) => ({ ...r, to, at: m.now + (isFold ? i * STAGGER : 0), ms: (isFold ? 2 * FOLD : FOLD) * Math.sqrt(Math.abs(to - r.y) / (far || 1)) }))
  }
  // Rows that go below others of their box, as a tool does once it is done: seen on top as they go
  const standsAt = (r: Spot) => (m.zones.get(r.k) === r.zone ? m.tweens.get(r.k)?.b : undefined)
  const passed = new Set(isFirst ? [] : drawn.rows.filter(r => drawn.rows.some(o => {
    const [a, b] = [standsAt(r), standsAt(o)]
    return o.zone === r.zone && a !== undefined && b !== undefined && a < b && r.y > o.y
  })).map(r => r.k))
  const starts = new Map<string, number>()
  const moves = drawn.rows.map(r => {
    const known = yOf(r.k)
    const from = known ?? (isFirst || !r.from ? undefined : starts.get(r.from) ?? yOf(r.from))
    if (from !== undefined) starts.set(r.k, from)
    const old = m.zones.get(r.k)
    const zone = old ?? (from !== undefined && r.from ? m.zones.get(r.from) : undefined)
    // From one box to another is a flight; within its box a row only shifts, but for one that others pass
    const isPassed = passed.has(r.k)
    const isFlight = from !== undefined && (known === undefined || old !== r.zone || isPassed)
    // A row's place is counted from the top of its box
    const top = topIn(stand, r.zone)
    const goal = r.y - topIn(drawn, r.zone)
    const t = m.tweens.get(r.k)
    if (t && old && old !== r.zone) m.tweens.set(r.k, { ...t, a: t.a + topIn(stand, old) - top, b: t.b + topIn(stand, old) - top })
    m.zones.set(r.k, r.zone)
    const isFlying = isFlight && Math.abs(from - r.y) > 0.01 && m.tweens.get(r.k)?.b !== goal
    return { r, from, zone, isPassed, isFlight, isFlying, top, goal }
  })
  // On the way up the one that ends on top goes first, on the way down the one that ends lowest
  const waits = new Map<string, number>()
  if (!isStill && moves.some(x => x.isFlying)) {
    const [ways, under]: [Way[], Way[]] = [[], []]
    for (const { r, from, isPassed, isFlying, top } of moves) {
      const t = m.tweens.get(r.k)
      if (isFlying && from !== undefined) (isPassed || isUnderWay(t, m.now) ? under : ways).push({ k: r.k, from, to: r.y, at: 0, ms: time(from, r.y), isTurned: isUnderWay(t, m.now) })
      else if (t?.isFlight && m.now < t.at + t.ms) under.push({ k: r.k, from: top + t.a, to: top + t.b, at: t.at - m.now, ms: t.ms, isTurned: t.isTurned })
    }
    const isUp = (w: Way) => w.to < w.from
    ways.sort((a, b) => Number(isUp(b)) - Number(isUp(a)) || (isUp(a) ? a.to - b.to : b.to - a.to))
    ways.forEach((w, i) => { w.at = (isSending ? 260 : 0) + Math.min(i, 5) * STAGGER })
    for (const [k, at] of departures(ways, under, size.row)) waits.set(k, at)
  }
  for (const { r, from, zone, isFlight, isFlying, top, goal } of moves) {
    const wait = waits.get(r.k) ?? 0
    if (isFlying && zone && isBelow(zone) !== isBelow(r.zone)) m.trips.set(r.k, !isBelow(r.zone))
    if (isFlying) m.unborn.delete(r.k)
    // One that comes from nowhere shows once its place is free
    else if (from === undefined && !isFirst && !isStill) m.unborn.add(r.k)
    aim(m, r.k, goal, from === undefined ? undefined : from - top, wait, isFlight && from !== undefined ? time(from, r.y) : isStill || isResized || m.unborn.has(r.k) ? 0 : FOLD, isFlight)
  }
  for (const k of m.unborn) if (!keys.has(k)) m.unborn.delete(k)
  for (const [k] of m.trips) {
    const t = m.tweens.get(k)
    if (!keys.has(k) || !t || m.now >= t.at + t.ms + LAND) m.trips.delete(k)
  }
  const context = contextAt(m.props, step)
  const isDraining = isNewStep && step.type === 'fold'
  if (context) for (const [k, v] of [['used', context.used] as const, ...context.parts.map(p => [p.source, p.tokens] as const)]) aim(m, 'n.c.' + k, v, undefined, isDraining ? 350 : 0, isFirst || isStill ? 0 : isDraining ? DRAIN : 500)
  for (const k of [...m.zones.keys()]) if (!keys.has(k)) m.zones.delete(k)
  const bar = 'n.bar.' + m.props.added[m.props.added.length - 1]?.n
  for (const k of [...m.tweens.keys()]) if (k.startsWith('n.bar.') ? k !== bar : !k.startsWith('n.') && !keys.has(/^[xlfh]\./.test(k) ? k.slice(2) : k)) m.tweens.delete(k)
  // Numbers count up with the blocks that cause them
  const wait = isSending && !isStill ? 300 : 0
  if (m.step && m.step.turn !== step.turn) m.tweens.delete('n.wrote')
  aim(m, 'n.read', step.read, isFirst ? undefined : m.step?.read, wait, isStill ? 0 : 500)
  aim(m, 'n.wrote', step.wrote, undefined, 0, isStill ? 0 : 600)
  const turn = m.props.added[m.props.added.length - 1]?.n
  if (turn !== undefined) aim(m, 'n.bar.' + turn, 1, isFirst || isStill ? 1 : 0, wait, 500)
  m.shown = drawn
  m.step = step
}

const isBelow = (z: Zone): boolean => z !== 'input' && z !== 'output'
// The turn's context, or the one a compaction leaves at this step
const contextAt = (props: SceneProps, step: Step): Context | null => props.context && (step.context ? { ...props.context, used: step.context.used, parts: step.context.parts } : props.context)

const FOLD = 420
const FALL = 1900 // ms from the highest block down to the summary, while Claude compacts
const DRIP = 400 // between one piece and the next
const SPARE = 10_000 // ms an empty line may stand in the calm view
const SLEEP_AFTER = 1500 // before a pane with nothing to do turns gray
const AXIS = 5 // columns the chart leaves for its figures
const FLASH = 700 // how long the note's border glows when it turns to another block
const EDGE = { x: 0.088, y: 0.039 } // under a pixel in the desktop app's cells, so the lines touch, at the corners too
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const blend = (from: string, to: string, t: number): string => '#' + [1, 3, 5].map(i => hex(mix(parseInt(from.slice(i, i + 2), 16), parseInt(to.slice(i, i + 2), 16), t))).join('')
const hex = (alpha: number): string => Math.round(Math.max(0, Math.min(255, alpha))).toString(16).padStart(2, '0')
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const LEVELS = ' ▁▂▃▄▅▆▇█'

const Scene: ClientModule<SceneProps, State> = (props, surface: ClientSurface<State>): RenderElement => {
  const { Box, Text } = surface.elements
  let state = surface.state
  if (!state) {
    const m: Machine = { props, conv: '', at: '', now: 0, clock: Date.now(), next: 0, until: -1, drawnAt: 0, tweens: new Map(), leaving: [], zones: new Map(), trips: new Map(), unborn: new Set(), open: { machine: 0, background: 0, queue: 0 }, emptyAt: { machine: 0, background: 0, queue: 0 }, shown: null, step: null, skippedTo: '', moment: null, over: '', cols: 0, isCalm: props.isCalm, lit: null, ms: 0, spent: 0, stop: undefined, inAt: 0, inRows: 0, chartAt: 0, scale: 0, note: '', noteAt: -1e9 }
    const redraw = () => surface.setState({ m, v: (surface.state?.v ?? 0) + 1, wake })
    // Wakes when something is due, and sleeps for good while nothing is
    const wake = () => {
      const due = dueIn(m, surface.isMotionReduced) / (m.props.fromStart ? m.props.speed : 1)
      const ms = due === Infinity ? 0 : Math.ceil(Math.max(m.props.isDesktop ? FRAME.desktop : FRAME.terminal, Math.min(TELL.then, due)))
      if (ms === m.ms) return
      m.stop?.()
      m.ms = ms
      m.spent = 0
      m.stop = ms ? surface.every(ms, () => { if (tick(m, surface.isMotionReduced)) redraw(); else wake() }) : undefined
    }
    state = { m, v: 0, wake }
    surface.onPointer(e => {
      const over = e.type === 'leave' ? '' : hit(m, e.fine?.x ?? e.x + 0.5, e.fine?.y ?? e.y + 0.5)
      if (over !== m.over) { m.over = over; redraw() }
    })
    surface.setState(state)
  }
  const { m } = state
  pass(m, 0) // it may have slept until these props came
  m.props = props
  if (m.conv !== props.conv) begin(m)
  // The oldest steps drop off the list while blocks are still on their way: those get there first
  if (indexOf(m) < 0) {
    const to = nextOf(m, -1)
    if (!m.moment || isSettled(m, props.steps[to])) follow(m, to)
  }
  const i = indexOf(m)
  const moment = i < 0 && m.moment ? m.moment : props.steps[Math.max(0, i)]
  m.moment = moment ?? null
  const cols = surface.columns
  if (!moment || cols === 0) return <Text> </Text>
  const { isCalm } = props
  const step = isCalm ? calmed(moment) : moment
  const isStill = isCalm || surface.isMotionReduced

  const { isDesktop } = props
  const context = contextAt(props, step)
  const size = isDesktop ? DESKTOP : TERMINAL
  const inner = cols - 2 * size.inset
  const { legend } = props
  const foot = footOf(size, legend + (hasLimit(props.context) ? 1 : 0), props.isFramed)
  const waiting = waitingAt(props, moment)
  const queued = isCalm ? gather(waiting, 'queue') : waiting
  // Until the scene has caught up, the background is as it was at the step it shows
  const jobs = props.background && (!props.fromStart && moment === props.steps[props.steps.length - 1] ? props.background : step.background)
  const held: Held = { machine: step.machine, background: jobs && isCalm ? gather(jobs, 'background') : jobs, queue: queued }
  const slots = isCalm ? calmSlots(props.slots) : props.slots
  if (m.isCalm !== isCalm) { m.leaving = []; m.trips.clear(); m.unborn.clear(); m.open = { machine: 0, background: 0, queue: 0 } }
  unfold(m, step, held, slots, isCalm)
  // The calm view keeps no empty lines between what goes in and what comes out. It takes one more as
  // soon as it is needed, and gives it back with your next message or once it stood empty for long
  const need = Math.min(1 + slots.input, Math.max(3, step.input.length + (step.past ? 1 : 0)))
  if (isCalm) {
    if (need >= m.inRows) m.inAt = m.now
    if (m.isCalm !== isCalm || !m.inRows || need > m.inRows || m.now - m.inAt > SPARE || (step.type === 'prompt' && m.step?.key !== moment.key)) m.inRows = need
    const from = m.tweens.get('n.in')
    aim(m, 'n.in', m.inRows, m.inRows, 0, from && valueOf(from, m.now) > m.inRows && !surface.isMotionReduced ? FOLD : 0)
  }
  const lines = isCalm ? valueOf(m.tweens.get('n.in') as Tween, m.now) : 1 + slots.input
  const drawn = layout(step, held, m.open, slots, size, foot.height, isDesktop ? lines : Math.round(lines))
  if ((m.cols !== cols || m.isCalm !== isCalm) && m.shown) { // a new width, or the other view, is not a motion
    const kept = ['n.over', 'n.sleep'].flatMap(k => { const t = m.tweens.get(k); return t ? [[k, t] as const] : [] })
    m.tweens = new Map(kept)
    m.shown = null
  }
  m.cols = cols
  m.isCalm = isCalm
  place(m, drawn, step, size, surface.isMotionReduced)
  const at = (k: string, rest: number) => { const t = m.tweens.get(k); return t ? valueOf(t, m.now) : rest }
  // The terminal draws whole cells. Edges are rounded, not sizes, so two boxes never share a row
  const snap = (y: number): number => (isDesktop ? y : Math.floor(y + 0.5))
  const stand = standing(m, drawn, size)
  const edgesOf = (box: Box): [number, number] => { const [top, height] = stand[box]; return [snap(top), snap(top + height) - snap(top)] }
  const boxAt = { machine: edgesOf('machine'), background: edgesOf('background'), queue: edgesOf('queue') }

  const all: (Spot & Placed)[] = drawn.rows.map(r => {
    const t = m.tweens.get(r.k)
    const isDue = !!t?.isFlight && m.now < t.at + t.ms
    return { ...r, y: snap(t ? topIn(stand, r.zone) + valueOf(t, m.now) : r.y), isDue, isMoving: isDue && m.now >= t.at && Math.abs(valueOf(t, m.now) - t.b) > 0.02 }
  })
  const leaving: (Placed & { to: number })[] = m.leaving.filter(r => m.now - r.at < r.ms).map(r => ({ ...r, y: snap(mix(r.y, r.to, Math.max(0, (m.now - r.at) / r.ms) ** 2)), isDue: true, isMoving: m.now >= r.at }))
  // A new row waits for its place: until the box has opened that far, and what stood there is gone
  const isInside = (r: Spot & Placed): boolean => r.zone === 'input' || r.zone === 'output' || r.y + size.row <= boxAt[r.zone][0] + boxAt[r.zone][1] - size.edge + 0.1
  // One that is only just making room for itself shows once its title fits
  const isStanding = (box: Box): boolean => !!held[box] && boxAt[box][1] >= 1 + 2 * size.edge - 0.05
  const isTaken = (y: number, height: number, rows: Placed[]): boolean => rows.some(o => o.y < y + height - 0.05 && o.y + size.row > y + 0.05)
  for (const r of all) {
    if (!m.unborn.has(r.k)) continue
    const others = [...all.filter(o => o.k !== r.k && !m.unborn.has(o.k)), ...leaving.filter(o => Math.abs(o.to - r.y) > 0.1)]
    m.until = Math.max(m.until, m.now + 100)
    // Free means that nothing stands there, nor is on its way through
    const isCrossed = all.some(o => {
      const t = m.tweens.get(o.k)
      if (!t || o.k === r.k || o.isDue || m.unborn.has(o.k)) return false
      const to = topIn(stand, o.zone) + t.b
      return Math.min(o.y, to) < r.y + size.row - 0.05 && Math.max(o.y, to) + size.row > r.y + 0.05
    })
    if (!isInside(r) || isCrossed || isTaken(r.y, size.row, others)) continue
    m.unborn.delete(r.k)
    if (isDesktop) aim(m, 'x.' + r.k, 1, 0, 0, 320)
  }
  // One about to leave the block it comes out of is not seen until it does. One whose place is
  // already taken by the next is drawn as if in the air
  // Nor is one whose own box has yet to open around it
  const isShown = (r: Spot & Placed, i: number): boolean => !m.unborn.has(r.k) && !(r.isDue && !r.isMoving && r.y + size.row > stand.end - size.edge + 0.1) && !(r.isDue && !r.isMoving && !!r.from && all.some((o, j) => Math.abs(o.y - r.y) < 0.5 && (o.k === r.from || (o.from === r.from && j < i && o.isDue))))
  const rows = all.filter(isShown).map((r, _, shown) => (r.isDue && !r.isMoving && isTaken(r.y, size.row, shown.filter(o => o.k !== r.k && !o.isDue)) ? { ...r, isMoving: true } : r))
  const read = at('n.read', step.read)
  const wrote = at('n.wrote', step.wrote)

  // 1 as a block lands from another box, down to 0 as it cools. What it came out of glows with it
  const sources = new Set(rows.filter(r => r.isMoving && r.from).map(r => r.from))
  const heatOf = (k: string): number => {
    if (isCalm) return 0
    if (sources.has(k)) return 0.6
    const t = m.trips.has(k) ? m.tweens.get(k) : undefined
    return t && m.now >= t.at + t.ms ? Math.max(0, 1 - (m.now - t.at - t.ms) / LAND) : 0
  }
  // While Claude compacts, the light goes down the conversation block by block, as it is read
  const isScanning = step.type === 'compact' && !isStill
  const wave = isScanning && m.now % SWEEP.every < SWEEP.ms ? (m.now % SWEEP.every) / SWEEP.ms : -1
  const scanned = isScanning ? rows.filter(r => r.zone === 'input' && r.kind !== 'more').map(r => r.k) : []
  const scan = ((m.now / 1100) % (scanned.length + 1))
  // Whatever stands in the background box is running
  const isOn = (r: Placed & { zone?: Zone }): boolean => !!r.isLive || (r.zone === 'background' && r.kind !== 'more')
  const lightOf = (r: Placed & { zone?: Zone }): number => {
    if (r.isMoving || !scanned.length) return -1
    const i = scanned.indexOf(r.k)
    return i >= 0 ? (scan >= i && scan < i + 1 ? scan - i : -1) : -1
  }
  // A block on its way slides under the title of a box, not over it
  const titles: [number, number][] = [[drawn.outTop, drawn.outTop + size.cap], ...BOXES.filter(isStanding).map((box): [number, number] => {
    const top = boxAt[box][0]
    return [isDesktop ? top : top + size.edge, top + size.edge + size.cap]
  })]
  const windowOf = (r: Placed & { to?: number }): [number, number] => {
    let [top, end] = [r.y, r.y + size.row]
    // One that folds into another goes in at its edge
    if (r.to !== undefined) { if (r.y < r.to) end = Math.min(end, r.to); else top = Math.max(top, r.to + size.row) }
    if (r.isDue) for (const [a, b] of titles) if (top < b && end > a) { if (top < a) end = a; else top = Math.min(end, b) }
    return [top, end]
  }
  // Once nothing is under way, what Claude read and wrote last fades: a record, not work at hand
  const over = !step.isOver || isCalm ? 0 : isDesktop && !surface.isMotionReduced ? Math.min(1, at('n.over', 0)) : 1
  // The calm view leaves all that out: there nothing dims or lights up but the row at work
  aim(m, 'n.over', step.isOver && !isCalm ? 1 : 0, 0, 0, surface.isMotionReduced ? 0 : 700)
  // With nothing left to do and nothing running on its own, the whole pane steps back into gray. It
  // waits a moment, so the reply can be read as it lands, and is back at once when something starts
  const isAsleep = !isCalm && !!step.isIdle && props.isQuiet && !props.fromStart && moment === props.steps[props.steps.length - 1]
  aim(m, 'n.sleep', isAsleep ? 1 : 0, 0, isAsleep && !surface.isMotionReduced ? SLEEP_AFTER : 0, surface.isMotionReduced ? 0 : isAsleep ? 900 : 250)
  const sleep = at('n.sleep', 0)
  // How a text looks: bright, dim, or fainter still. The terminal has no third step
  const tone = (isDim: boolean, isFaint: boolean) => (isFaint && isDesktop ? { color: FAINT } : { dimColor: isDim || isFaint })
  const concern = isCalm ? null : concernOf(step, held)
  const block = (r: Spot & Placed | (Placed & { zone?: undefined })) => {
    const [top, end] = windowOf(r)
    if (end - top < (isDesktop ? 0.05 : 1)) return null
    const ink = r.isMoving ? DARK : undefined // on the way a block is solid, so it covers what it passes over
    const isOver = m.over === r.k
    const isUp = r.isDue ? m.trips.get(r.k) : undefined
    const right = isUp !== undefined ? (isUp ? '↑' : '↓') + (cols < 44 ? '' : isUp ? ' to Claude' : ' to your machine') : r.since && !props.fromStart ? clock(Date.now() - r.since) : r.right
    const heat = heatOf(r.k)
    const light = lightOf(r)
    const label = cols < 40 && r.kind === 'past' ? 'So far' : r.label
    aim(m, 'f.' + r.k, concern && !concern.has(r.k) ? 1 : 0, 0, 0, surface.isMotionReduced ? 0 : 320)
    // Out of the moment it keeps its color, only fainter; a record of the last turn is fainter still
    const aside = at('f.' + r.k, 0) * 0.75
    const rest = r.isDue || isOver ? 0 : Math.max(aside, r.zone === 'input' || r.zone === 'output' ? over : 0)
    const gray = r.isDue || isOver ? 0 : sleep
    const isFaint = gray > 0.5
    // The one at work now stands out: a deeper fill and bright text, which cool down as it ends
    const isLit = isOn(r)
    aim(m, 'l.' + r.k, isLit ? 1 : 0, 0, 0, surface.isMotionReduced ? 0 : 280)
    const work = r.isMoving ? 0 : at('l.' + r.k, 0)
    const hue = !isCalm ? hueOf(r.kind) : isLit || work > 0.01 ? ACCENT : GRAY
    const isPlain = isCalm && !isLit // no stripe, no fill, no bold
    if (!isDesktop) {
      return (
        <Box key={r.k} position="absolute" top={r.y} left={size.inset} width={inner} height={1} columnGap={1} backgroundColor={r.isMoving ? hue : isOver || isLit ? 'userMessageBackground' : undefined}>
          <Box flexShrink={0}><Text color={isFaint ? 'inactive' : hue}>{isLit && !r.isMoving ? (SPIN[Math.floor(m.now / SPIN_STEP.busy) % SPIN.length] ?? '●') : r.kind === 'more' || isPlain ? ' ' : heat > 0 || light >= 0 ? '█' : rest || isFaint ? '▏' : '▌'}</Text></Box>
          <Box flexShrink={0}><Text color={ink} weight={r.kind === 'more' || isPlain || rest || isFaint ? 'regular' : 'semibold'} dimColor={r.kind === 'more' || rest > 0 || isFaint}>{label}</Text></Box>
          <Box flexGrow={1} flexShrink={1} overflow="hidden"><Text color={ink} dimColor={!ink && !isLit} wrap="truncate-end">{r.detail}</Text></Box>
          <Box flexShrink={0}><Text color={ink} dimColor={!ink && !isLit}>{right}</Text></Box>
        </Box>
      )
    }
    // The outer Box is the part of the block that shows; a new one opens from the left
    return (
      <Box key={r.k} position="absolute" top={top} left={size.inset} width={inner * at('x.' + r.k, 1)} height={end - top} overflow="hidden">
        {r.kind === 'more' ? <Box position="absolute" top={0} left={1} width={inner - 1} height={size.row} alignItems="center"><Text {...tone(true, isFaint)}>{label}</Text></Box> : (
          <Box position="absolute" top={r.y - top} left={0} width={inner} height={size.row} overflow="hidden" alignItems="center" columnGap={0.8} paddingLeft={1.1} paddingRight={0.8} backgroundColor={r.isMoving ? hue : blend(hue, GRAY, gray) + hex(isCalm ? Math.max(isOver ? 40 : 0, 56 * work) : Math.max(isOver ? 77 : 0, mix(41 - 27 * rest, 16, gray) + heat * 130, mix(0, 112, work)))}>
            <Box position="absolute" top={0} left={0} width={mix(0.4, 0.6, work)} height="100%" backgroundColor={blend(hue, GRAY, gray) + hex(isCalm ? 255 * work : mix(255 - 165 * rest, 90, gray))} />
            {light >= 0 && <Box position="absolute" top={0} left={0} width={inner} height="100%" backgroundColor={hue + hex(mix(46, 68, work) * Math.sin(Math.PI * light))} />}
            {/* Relative, so that the light stays behind the text */}
            <Box position="relative" flexShrink={0}><Text {...(ink ? { color: ink } : tone(rest > 0.5, isFaint))} weight={isPlain ? 'regular' : 'semibold'}>{label}</Text></Box>
            <Box position="relative" flexGrow={1} flexShrink={1} width={0} overflow="hidden"><Text {...(ink ? { color: ink } : tone(work < 0.5, isFaint))} wrap="truncate-end">{r.detail}</Text></Box>
            <Box position="relative" flexShrink={0}><Text {...(ink ? { color: ink } : tone(!isLit, isFaint))} tabular>{right}</Text></Box>
          </Box>
        )}
      </Box>
    )
  }

  // While Claude compacts, the conversation keeps running down into the summary: from the stripe of
  // each block a small piece in its color falls down the line of stripes. The terminal has no room
  // in that line, so there it falls beside it
  const pour = () => {
    const sum = rows.find(r => r.zone === 'output')
    const from = rows.filter(r => r.zone === 'input' && r.kind !== 'more')
    if (!isScanning || !sum || !from.length || leaving.length || rows.some(r => r.isDue)) return null
    const title = [drawn.outTop + 0.1, drawn.outTop + 0.95] as const
    // All fall alike, the lowest first, and the next round waits until the last one is past the
    // lowest block: so none overtakes another
    const tops = from.map(r => r.y)
    const [high, low] = [Math.min(...tops), Math.max(...tops)]
    const fall = (way: number) => FALL * Math.sqrt(Math.max(0, way) / (sum.y - high || 1))
    const round = Math.max(FALL, (from.length - 0.5) * DRIP + fall(low - high))
    return from.map(r => {
      const nth = tops.filter(y => y > r.y).length
      const t = (((m.now - nth * DRIP) % round) + round) % round / fall(sum.y - r.y)
      if (!(t < 1)) return null
      const y = mix(r.y, sum.y, t * t)
      if (!isDesktop) return <Box key={'stream.' + r.k} position="absolute" top={Math.round(y)} left={1} width={1} height={1}><Text color={hueOf(r.kind)}>┃</Text></Box>
      // It passes behind the title on its way
      let [top, end] = [y + size.row * 0.25, y + size.row * 0.75]
      if (top < title[1] && end > title[0]) { if (top < title[0]) end = title[0]; else top = Math.min(end, title[1]) }
      if (end - top < 0.05) return null
      return <Box key={'stream.' + r.k} position="absolute" top={top} left={size.inset} width={0.4} height={end - top} backgroundColor={hueOf(r.kind) + hex(255 * Math.min(1, (1 - t) / 0.1))} />
    })
  }

  const line = (y: number, left: string, right: string, isStrong = true, isFaint = sleep > 0.5) => (
    <Box position="absolute" top={y} left={size.inset} width={inner} height={1} columnGap={1} justifyContent="space-between">
      <Box flexShrink={1} overflow="hidden"><Text weight={isStrong && (isDesktop || !isFaint) ? 'semibold' : 'regular'} {...tone(!isStrong, isFaint)} wrap="truncate-end">{left}</Text></Box>
      <Box flexShrink={0}><Text {...tone(true, isFaint)} tabular>{right}</Text></Box>
    </Box>
  )
  // Boxes at rest are filled with a breath of gray
  const shade = (t: number): string | undefined => (isDesktop && t > 0.01 ? '#808080' + hex(16 * t) : undefined)
  // The box the turn is in now has a thick border. The terminal has a heavy line for it; the
  // desktop app draws one width only, so there four lines part until they make a thick one
  // In the calm view every border stays thin and gray
  const frame = (box: 'claude' | Box, at: [number, number], isBusy: boolean, hue: string, isHeavy = false) => {
    const [isOn, isAtWork] = [isBusy && !isCalm, isHeavy && !isCalm]
    const color = isOn ? hue : isDesktop ? '#808080' + hex(mix(85, 48, sleep)) : 'inactive'
    if (!isDesktop) return <Box position="absolute" top={at[0]} left={0} width={cols} height={at[1]} borderStyle={isAtWork ? 'bold' : 'round'} borderColor={color} borderDimColor={sleep > 0.5 && !isOn ? true : undefined} />
    aim(m, 'n.edge.' + box, isAtWork ? 1 : 0, undefined, 0, surface.isMotionReduced ? 0 : 260)
    const wide = valueOf(m.tweens.get('n.edge.' + box) as Tween, m.now)
    // It thins out in its own color, and only then turns gray
    const isWide = wide > 0.01
    return (isWide ? [0, 1, 2, 3] : [0]).map(i => {
      const [x, y] = [i * wide * EDGE.x, i * wide * EDGE.y]
      return <Box position="absolute" top={at[0] + y} left={x} width={cols - 2 * x} height={at[1] - 2 * y} borderStyle="round" borderColor={isWide ? hue : color} backgroundColor={i === 0 && !isOn ? shade(sleep) : undefined} />
    })
  }

  const overBar = m.over.startsWith('turn.') ? props.added.find(a => 'turn.' + a.n === m.over) : undefined
  const row = drawn.rows.find(r => r.k === m.over) ?? [...step.output, ...step.machine, ...(jobs ?? []), ...queued, ...step.input, ...(step.past ? [step.past] : []), ...(isCalm ? [...moment.output, ...moment.machine, ...moment.input] : [])].find(r => r.k === step.focus)
  const noteHead = overBar ? 'Turn ' + overBar.n : row ? row.label + (row.kind === 'you' || row.kind === 'claude' ? '' : row.detail ? ': ' + row.detail : '') : ''
  const noteRight = overBar ? num(overBar.fresh) + ' new tokens' : row && !row.isLive ? (row.right && /\d/.test(row.right) ? row.right + ' tokens' : row.right) : ''
  const noteBody = overBar ? (overBar.isFresh ? 'First turn after compacting: a new start. ' : '') + 'Claude read ' + num(overBar.total) + ' tokens, ' + overBar.cached + '% of them from cache.' : row ? (props.previews[row.isLive && row.kind === 'tool' ? 'job.' + row.k : row.k] ?? '') : ''
  // Turning to another block, the note's border lights up in that block's color and cools down.
  // Text that streams into the same block does not touch it
  const noteOf = row ? row.k + row.label : ''
  if (noteOf !== m.note) {
    if (m.note && row && !overBar) m.noteAt = m.now
    m.note = noteOf
  }
  const isNoteFaint = sleep > 0.5 && !m.over // pointing at a block wakes it and the note
  const noteFrame = () => {
    const t = m.now - m.noteAt
    if (t < FLASH) m.until = Math.max(m.until, m.now + 100)
    const glow = !row || isStill ? 0 : t < 140 ? t / 140 : Math.max(0, 1 - (t - 140) / (FLASH - 140))
    const hue = row ? hueOf(row.kind) : GRAY
    const gray = m.over ? 0 : sleep
    const color = isDesktop ? blend('#808080', hue, glow) + hex(mix(mix(85, 48, gray), 215, glow)) : glow > 0.2 ? hue : 'inactive'
    return <Box position="absolute" top={noteY} left={0} width={cols} height={size.note} borderStyle="round" borderColor={color} borderDimColor={!isDesktop && ((glow > 0.2 && glow < 0.6) || (glow <= 0.2 && gray > 0.5)) ? true : undefined} backgroundColor={shade(gray)} />
  }
  const isReplying = step.type === 'request' || step.type === 'block'
  const isCompacting = step.type === 'compact' || step.type === 'fold'
  const isUploading = rows.some(r => r.isDue && m.trips.get(r.k))
  const isRunning = step.machine.some(r => r.isLive)
  // The note, the pane's own list and buttons, the chart and the context bar keep to the foot of the
  // pane in that order, so they stay put while the boxes open and fold. In a pane too low for that
  // they follow the boxes. The terminal says how tall the scene's region is; its own height
  // must not follow that, or it could not shrink again. The desktop app reports what is drawn, so
  // there the pane hands the height over
  const natural = drawn.height + snap(stand.end) - (drawn.queue[0] + drawn.queue[1]) + props.controls
  const room = Math.max(natural, (isDesktop ? props.room : surface.rows) - size.head)
  const shift = room - drawn.height
  // The list opens at once, so the note makes room for it at once
  const noteY = snap(drawn.note + shift - props.controls)
  const footY = drawn.foot + shift
  const contextY = footY + foot.context
  const chartY = footY + foot.chart
  const footBox = ([top, height]: [number, number]) => props.isFramed && <Box position="absolute" top={footY + top} left={0} width={cols} height={height} borderStyle="round" borderColor={isDesktop ? '#80808055' : 'inactive'} />
  m.chartAt = chartY
  // A line in a box with nothing in it, once the last block has left its place
  const vacant = (y: number, text: string) => !isTaken(y, 1, [...rows, ...leaving]) && line(y, text, '', false)
  // The desktop app keeps what you send during a reply to itself. Where its log does not tell, say so
  const noQueue = isDesktop && isReplying && !props.seesHeld ? (cols < 52 ? 'the app holds new messages' : 'the app holds new messages for now') : 'empty'

  const tree = (
    <Box position="relative" width="100%" height={size.head + (isDesktop ? room : natural)}>
      <Box position="absolute" top={0} left={0} width={cols} height={isDesktop ? 1.3 : 1} justifyContent="space-between" alignItems="center" columnGap={1}>
        <Box flexShrink={1} overflow="hidden"><Text weight="semibold" size="heading" wrap="truncate-end">{step.title}</Text></Box>
        <Box flexShrink={0}><Text dimColor tabular>{'Turn ' + step.turn}</Text></Box>
      </Box>
      <Box position="absolute" top={isDesktop ? 1.4 : 1} left={0} width={cols} height={1} overflow="hidden"><Text dimColor wrap="truncate-end">{step.hint}</Text></Box>
      <Box position="absolute" top={size.head} left={0} width={cols} height={room} overflow="hidden">
        {frame('claude', drawn.claude, isReplying || isCompacting, HUE.claude, isReplying || isCompacting)}
        {frame('machine', boxAt.machine, isUploading || isRunning, HUE.tool, isRunning)}
        {line(drawn.title, 'Claude server', step.type === 'request' ? (isUploading ? 'receiving' : 'reading') : step.type === 'block' ? 'writing' : isCompacting ? 'compacting' : 'idle')}
        {line(drawn.inTop, step.isOver ? 'Last read (input)' : 'Reads (input)', read ? (step.isEstimate ? '~' : '') + num(read) + ' tokens' : '', false)}
        {step.type === 'compacted' && vacant(drawn.inTop + size.cap, step.machine.length ? 'Empty. The next request starts from the summary.' : 'Empty.')}
        {step.isOver && step.past && !step.output.length && vacant(drawn.outTop + size.cap, 'Nothing came back.')}
        {line(drawn.outTop, step.isOver ? 'Last wrote (output)' : 'Writes (output)', wrote ? num(wrote) + ' tokens' : '', false)}
        {line(boxAt.machine[0] + size.edge, 'Your machine', isUploading ? 'sending ↑' : isRunning ? 'running' : step.machine.length ? 'goes out next' : 'idle')}
        {!step.machine.length && !isUploading && m.open.machine > 0 && vacant(boxAt.machine[0] + size.edge + size.cap, isReplying ? 'Waiting for Claude.' : 'Nothing running.')}
        {jobs && isStanding('background') && frame('background', boxAt.background, jobs.length > 0, HUE.tool)}
        {jobs && isStanding('background') && line(boxAt.background[0] + size.edge, 'Background', jobs.length ? jobs.length + ' running' : 'nothing running')}
        {frame('queue', boxAt.queue, queued.length > 0, HUE.you)}
        {line(boxAt.queue[0] + size.edge, 'Queue', queued.length ? queued.length + ' waiting' : noQueue)}
        {pour()}
        {rows.filter(r => !r.isMoving && isInside(r)).map(block)}
        {leaving.map(block)}
        {rows.filter(r => r.isMoving).map(block)}
        {noteFrame()}
        {line(noteY + size.edge, noteHead, noteRight, true, isNoteFaint)}
        <Box position="absolute" top={noteY + size.edge + (isDesktop ? 1.15 : 1)} left={size.inset} width={inner} height={2} flexDirection="column" overflow="hidden">
          {row?.isLive && !overBar ? lastLines(noteBody, inner, 2).map(l => <Text dimColor wrap="truncate-end">{l}</Text>) : <Text {...tone(true, isNoteFaint)} wrap="wrap" maxLines={2}>{noteBody}</Text>}
        </Box>
        {props.added.length > 0 && footBox(foot.chartBox)}
        {context && footBox(foot.contextBox)}
        {context && gauge({ ...context, used: at('n.c.used', context.used), parts: context.parts.map(p => ({ ...p, tokens: at('n.c.' + p.source, p.tokens) })) })}
        {props.added.length > 0 && chart()}
      </Box>
    </Box>
  )
  // The pane lays a breathing light under every block at work, on the desktop app. It learns where they
  // are once they rest there; one on its way has none
  const isResting = !BOXES.some(box => { const t = m.tweens.get('n.' + box); return !!t && m.now < t.at + t.ms }) && !leaving.length
  const rests = (r: Spot & Placed): boolean => { const t = m.tweens.get(r.k); return !r.isDue && isInside(r) && (!t || m.now >= t.at + t.ms) }
  const lights: Light[] = !isDesktop || surface.isMotionReduced || !isResting ? [] : rows.filter(r => isOn(r) && r.kind !== 'past' && r.kind !== 'more' && rests(r)).map(r => ({ y: Math.round((size.head + r.y) * 100) / 100, hue: isCalm ? ACCENT : hueOf(r.kind) }))
  const lit = JSON.stringify(lights)
  if (isDesktop && lit !== m.lit) { m.lit = lit; surface.post({ lights }) }
  m.drawnAt = m.now
  state.wake()
  return tree

  // The meter of cc-side-context: the whole window as one thick bar, each source in its color,
  // the free room a darker track, a mark where auto-compact runs and the rest past it faint
  function gauge(c: Context) {
    const whole = Math.max(c.window, c.used, 1)
    const isMarked = hasLimit(c)
    const legendWidth = inner / (legend === 1 ? 4 : 2)
    const below = size.bar
    return (
      <Box position="absolute" top={contextY} left={size.inset} width={inner} height={below + legend + 1}>
        <Box position="absolute" top={0} left={0} width={inner} height={1} columnGap={1} justifyContent="space-between">
          <Text wrap="truncate-end"><Text weight="semibold">{short(c.used)}</Text><Text dimColor>{c.window ? ' / ' + short(c.window) + (cols < 40 ? '' : ' context window') : ' tokens in context'}</Text></Text>
          <Text weight="semibold" tabular>{c.window ? Math.round((c.used / whole) * 100) + '%' : ''}</Text>
        </Box>
        {isDesktop ? pill(c, whole, isMarked) : [0, 1].map(i => (
          <Box position="absolute" top={1 + i} left={0} width={inner} height={1} overflow="hidden">
            {barOf(c, Math.floor(inner), wave).map(run => <Text color={run.color}>{run.glyph.repeat(run.count)}</Text>)}
          </Box>
        ))}
        {c.parts.map((p, i) => (
          <Box position="absolute" top={below + Math.floor(i / (legend === 1 ? 4 : 2))} left={(i % (legend === 1 ? 4 : 2)) * legendWidth} width={legendWidth} height={1} columnGap={0.6} overflow="hidden">
            <Text color={HUE[p.source]}>■</Text>
            <Text wrap="truncate-end">{p.name}</Text>
            <Text dimColor tabular>{short(p.tokens)}</Text>
          </Box>
        ))}
        {isMarked && (
          <Box position="absolute" top={below + legend} left={0} width={inner} height={1} columnGap={1} justifyContent="space-between">
            <Text dimColor wrap="truncate-end">{'┃ auto-compact at ' + short(c.compactAt)}</Text>
            <Text dimColor tabular>{c.used < c.compactAt ? short(c.compactAt - c.used) + ' left' : 'due now'}</Text>
          </Box>
        )}
      </Box>
    )
  }

  // Every piece is placed by its own numbers, as the blocks are: the desktop app left the bar out
  // when its pieces shared the row as flex weights
  function pill(c: Context, whole: number, isMarked: boolean) {
    const xOf = (tokens: number) => Math.max(0, Math.min(1, tokens / whole)) * inner
    const piece = (from: number, to: number, color: string) => to - from > 0.02 && <Box position="absolute" top={1.35} left={from} width={to - from} height={0.95} backgroundColor={color} />
    let sum = 0
    let x = 0
    const parts = c.parts.map(p => {
      sum += p.tokens
      const from = x
      x = Math.min(inner, Math.max(xOf(sum), from + (p.tokens >= 1000 ? 0.3 : 0)))
      return piece(from, x, HUE[p.source])
    })
    const cut = isMarked ? Math.max(x, xOf(c.compactAt)) : inner
    return [
      ...parts,
      piece(x, cut, '#80808040'),
      piece(cut, inner, '#8080801a'),
      wave >= 0 && piece(Math.max(0, mix(-0.18, 1, wave) * x), Math.min(x, (mix(-0.18, 1, wave) + 0.18) * x), '#ffffff66'),
      isMarked && <Box position="absolute" top={1.2} left={xOf(c.compactAt) - 0.15} width={0.3} height={1.25} backgroundColor="#707070" />,
    ]
  }

  // What each turn added, against two lines at round figures. A turn far above the rest would press
  // them all flat, so it is drawn cut through, or with an arrow, and its figure shows on pointing
  function chart() {
    const { bar, pitch, list } = columnsOf(props.added, inner, isDesktop)
    const wide = inner - AXIS
    const need = reachOf(list.map(a => a.fresh))
    if (!m.scale || need > m.scale || need < m.scale * 0.4) m.scale = roundUp(need)
    aim(m, 'n.scale', m.scale, undefined, 0, isStill ? 0 : 500)
    const top = at('n.scale', m.scale)
    const current = list[list.length - 1] as Added
    const shown = overBar ?? current
    const grow = at('n.bar.' + current.n, 1)
    return (
      <Box position="absolute" top={chartY} left={size.inset} width={inner} height={size.chart + size.bars}>
        {/* Beside the title, not above the figures of the lines: there it read as one of them */}
        <Box position="absolute" top={0} left={0} width={inner} height={1} columnGap={isDesktop ? 1 : 2}>
          <Box flexShrink={0}><Text weight="semibold">New tokens per turn</Text></Box>
          <Box flexShrink={1} overflow="hidden"><Text dimColor tabular wrap="truncate-end">{'+' + num(shown.fresh) + (shown === current ? ' last turn' : ' in turn ' + shown.n)}</Text></Box>
        </Box>
        {[1, 0.5].map(part => {
          const y = size.chart + (1 - part) * size.bars
          return [
            isDesktop ? <Box position="absolute" top={y} left={0} width={wide} height={0.06} backgroundColor="#80808038" />
              : <Box position="absolute" top={y} left={0} width={wide} height={1} overflow="hidden"><Text color="subtle">{'▔'.repeat(Math.max(0, Math.floor(wide)))}</Text></Box>,
            <Box position="absolute" top={y - (isDesktop ? 0.15 : 0)} left={wide} width={AXIS} height={1} justifyContent="flex-end"><Text dimColor tabular>{figure(m.scale * part)}</Text></Box>,
          ]
        })}
        {isDesktop && <Box position="absolute" top={size.chart + size.bars - 0.06} left={0} width={wide} height={0.06} backgroundColor="#80808055" />}
        {list.map((a, i) => {
          const isBeyond = a.fresh > m.scale
          const part = Math.min(1, a.fresh / top) * (a === current ? grow : 1)
          const isOn = a === shown
          if (!isDesktop) {
            const level = Math.max(1, Math.round(part * 16))
            return [0, 1].map(half => {
              const glyph = isBeyond && !half && level === 16 ? '▲' : LEVELS[Math.max(0, Math.min(8, half ? level : level - 8))] ?? ' '
              return glyph !== ' ' && <Box position="absolute" top={1 + half} left={i * pitch} width={1} height={1}><Text color={isOn ? undefined : 'inactive'}>{glyph}</Text></Box>
            })
          }
          const color = isOn ? '#8a8a86' : '#8a8a8666'
          const tall = Math.max(0.12, part * size.bars)
          const piece = (from: number, height: number) => <Box position="absolute" top={size.chart + size.bars - from - height} left={i * pitch} width={bar} height={height} backgroundColor={color} />
          return isBeyond && part === 1 ? [piece(0, tall - 0.55), piece(tall - 0.4, 0.4)] : piece(0, tall)
        })}
      </Box>
    )
  }
}

/** How far up the chart has to reach: to the highest turn, or, where a few tower over the rest, to the highest of those. */
export function reachOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const max = sorted[sorted.length - 1] ?? 0
  const most = sorted[Math.floor((sorted.length - 1) * 0.9)] ?? 0
  return sorted.length < 8 ? max : sorted.findLast(x => x <= most * 3) ?? max
}
/** The next round figure, one whose half is round too. */
export function roundUp(value: number): number {
  const x = Math.max(100, value)
  const unit = 10 ** Math.floor(Math.log10(x))
  return ([1, 2, 4, 6, 8, 10].find(n => n * unit >= x) ?? 10) * unit
}
/** 500, 5k, 1.5M: as short as a line's figure can be. */
export const figure = (n: number): string => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1000 ? +(n / 1000).toFixed(1) + 'k' : String(Math.round(n)))

type Run = { glyph: string; color: string; count: number }

// The bar in cells. Each part ends where its running sum rounds to, so rounding leaves no stray
// cell, and a part of 1k or more gets a cell even when it is too small for one. sweep: how far a
// light has come across the filled part, 0 to 1; below 0 there is none
export function barOf(c: Context, cells: number, sweep = -1): Run[] {
  const whole = Math.max(c.window, c.used, 1)
  const cellsOf = (tokens: number) => Math.round((tokens / whole) * cells)
  const mark = c.compactAt > 0 && c.compactAt < whole ? Math.min(cells - 1, Math.max(1, cellsOf(c.compactAt))) : cells
  const colors: string[] = []
  let sum = 0
  for (const p of c.parts) {
    sum += p.tokens
    const end = Math.min(cells, Math.max(p.tokens >= 1000 ? colors.length + 1 : colors.length, cellsOf(sum)))
    while (colors.length < end) colors.push(HUE[p.source])
  }
  const runs: Run[] = []
  const lit = sweep < 0 ? -9 : Math.floor(sweep * (colors.length + 6)) - 3
  for (let i = 0; i < cells; i++) {
    const glyph = i === mark ? '┃' : i < colors.length && Math.abs(i - lit) < 3 ? '▓' : i < colors.length || i < mark ? '█' : '░'
    const color = i === mark ? 'text' : (colors[i] ?? 'subtle')
    const last = runs[runs.length - 1]
    if (last && last.glyph === glyph && last.color === color) last.count++
    else runs.push({ glyph, color, count: 1 })
  }
  return runs
}

// The newest turns that fit side by side
function columnsOf(added: Added[], inner: number, isDesktop: boolean) {
  const bar = isDesktop ? 0.8 : 1
  const pitch = isDesktop ? 1.05 : 2
  return { bar, pitch, list: added.slice(-Math.max(1, Math.floor((inner - AXIS + pitch - bar - 0.5) / pitch))) }
}

// What lies under the pointer: a block's key, "turn.<n>" over the chart, or nothing
export function hit(m: { props: SceneProps; shown: Drawn | null; cols: number; chartAt: number }, x: number, y: number): string {
  if (!m.shown) return ''
  const size = m.props.isDesktop ? DESKTOP : TERMINAL
  const at = y - size.head
  if (at >= m.chartAt + 0.8 && at < m.chartAt + size.chart + size.bars) {
    const { pitch, list } = columnsOf(m.props.added, m.cols - 2 * size.inset, m.props.isDesktop)
    const a = list[Math.floor((x - size.inset) / pitch)]
    return a ? 'turn.' + a.n : ''
  }
  const r = m.shown.rows.find(s => at >= s.y && at < s.y + size.row + size.gap)
  return r && r.kind !== 'more' ? r.k : ''
}

export default Scene
