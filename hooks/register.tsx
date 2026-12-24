import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Light, Pick, Run, Slots, Told, View } from '../types'
import { controlsOf, DESKTOP, FAINT, footOf, gapOf, hasLimit, legendOf, playTime, TERMINAL } from './size'
import { compose, pull } from './source'
import { EMPTY } from './view'
import type { Compacting, LiveBlock } from './view'

const PANE = 'turns'
const TITLE = 'Turns'
const view = atom({ plugin: 'cc-turn-visualizer', key: 'view' } as const, EMPTY, { shape: 'view-4' })
const pick = atom({ plugin: 'cc-turn-visualizer', key: 'pick' } as const, { agent: null, turn: null } as Pick, { shape: 'pick-1' })

// The list of subagents shows the ones at work; the finished ones only when asked for
const allAgents = atom({ plugin: 'cc-turn-visualizer', key: 'allAgents' } as const, false, { shape: 'all-1' })

const speed = atom({ plugin: 'cc-turn-visualizer', key: 'speed' } as const, 1, { shape: 'speed-1' })
const SPEEDS = [1, 2, 4, 0.5]

// Which view this session draws: the calm one, or the dynamic one with all in motion. null until it
// is known. It is calm until you choose; the last choice is kept for sessions opened later, one that
// is open already goes on with its own
const isCalm = atom({ plugin: 'cc-turn-visualizer', key: 'isCalm' } as const, null as boolean | null, { shape: 'calm-1' })
const VIEWS = {
  calm: { name: 'Calm view', about: 'Blocks stay in place. Each box sums up what it holds, and only what is at work moves.' },
  dynamic: { name: 'Dynamic view', about: 'Blocks travel between the boxes, step by step, as Claude and your machine work.' },
}
// The blocks at work, as the scene of the desktop app last told them. A light crosses each: a picture
// that moves by itself, so the app draws nothing else anew while it does. It goes in steps, as twenty
// frames a second cost a third of sixty
const lights = atom({ plugin: 'cc-turn-visualizer', key: 'lights' } as const, [] as Light[], { shape: 'lights-1' })
const LIGHT = { ms: 1500, busy: 3000, alone: 8000, steps: 30 } // alone: what runs once Claude is done can go on for hours
function lightOf(hue: string, every: number): string {
  const end = ((LIGHT.ms / every) * 100).toFixed(2)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="60" viewBox="0 0 1000 10" preserveAspectRatio="none"><style>@keyframes go{0%{transform:translateX(-300px)}${end}%,100%{transform:translateX(1000px)}}rect{animation:go ${every}ms steps(${LIGHT.steps}) infinite}</style><rect width="300" height="10" fill="${hue}" fill-opacity="0.5"/></svg>`
}
function isLights(x: unknown): x is Light[] {
  return Array.isArray(x) && x.every(l => typeof l?.y === 'number' && /^#[0-9a-f]{6}$/.test(l?.hue))
}

// The card on the button shows only under the pointer. Right after a switch it says what the new view
// does, and then keeps away for a while, as the pointer is often still there
const told = atom({ plugin: 'cc-turn-visualizer', key: 'told' } as const, '' as Told, { shape: 'told-2' })
const TOLD = 2000 // ms
const QUIET = 8000 // ms
let telling: { cancel(): void } | null = null
let chosen: boolean | null = null // in this session. /clear empties what a session keeps, but not this
async function takeUpView($: EngineInterface): Promise<void> {
  await update($, told, () => '')
  if ((await read($, isCalm)) !== null) return
  chosen ??= (await $.store.get('isCalm')) !== false
  const mine = chosen
  await update($, isCalm, was => was ?? mine)
}
async function changeView($: EngineInterface): Promise<void> {
  const next = !((await read($, isCalm)) ?? true)
  chosen = next
  await update($, isCalm, () => next)
  await update($, told, () => 'on')
  telling?.cancel()
  telling = $.clock.after(TOLD, () => {
    void update($, told, () => 'quiet').catch(() => undefined)
    telling = $.clock.after(QUIET, () => void update($, told, () => '').catch(() => undefined))
  })
  await $.store.set('isCalm', next)
}

// Which conversation this run of Claude Code has open, and since when. Kept with the session, not
// in the module: a reload of the mod is no new run, while a resumed session is
const run = atom({ plugin: 'cc-turn-visualizer', key: 'run' } as const, { path: '', at: 0 } as Run, { shape: 'run-1' })

// How often it looks for new rows in the transcript. Most follow something Claude does, which the mod
// hears of: then it looks closely for a moment. The rest is what arrives by itself, a message of yours
// or work in the background that ends
const LOOK = { close: 500, busy: 1000, idle: 3000 } // ms
const CLOSE = 2000 // ms
const STREAM = 400 // a reply still streaming in
const LATER = 15_000 // ms after the last new row the view may still change by itself, as what was held up goes on

let drawn = ''
let picked: Pick = { agent: null, turn: null }
let reading: Promise<void> | null = null
let showing: Promise<void> | null = null
let isStale = false
let hasQueue = false
let isBusy = false // Claude or a subagent is at work, or something in the background
let isShown = false
let ticking: { cancel(): void } | null = null
let beat = 0 // ms the timer has counted
let heard = 0 // when Claude last did something, by that count
let looked = 0
let known = { seen: '', at: 0 } // what the files last held, and when that was new
// The response each loop is receiving now, ahead of the transcript
const live = new Map<string, LiveBlock[]>()
// A compaction under way: the transcript learns of it only once it is done
let compacting: Compacting | null = null
let ending: Compacting | null = null

let path = '' // the transcript shown last

// When this run took up the conversation at path. What is older and still open there ended with
// the run before
async function runAt($: EngineInterface, path: string): Promise<number> {
  const held = await read($, run)
  if (held.at && held.path === path) return held.at
  // Asked first as the process starts, then after a /resume or a /clear. Switched on in the middle
  // of a turn, the mod must not take that turn for an old one
  const status = (await $.session.info()).state?.status
  const at = held.at && !held.path ? held.at : status === 'busy' || status === 'waiting' ? 1 : Date.now()
  await update($, run, () => ({ path, at }))
  return at
}

const isOpen = async ($: EngineInterface) => (await $.ui.panes()).some(p => p.id === PANE)

// Hands the pane its next view. Touches no file, so it keeps up with a reply that streams in
function show($: EngineInterface): Promise<void> {
  showing ??= (async () => {
    const next = compose(picked, live, compacting)
    const text = JSON.stringify(next)
    if (text === drawn) return
    await update($, view, () => next)
    drawn = text
    hasQueue = next.queue.length > 0
    isBusy = !next.steps[next.steps.length - 1]?.isIdle || !!next.background?.length || next.agents.some(a => a.isRunning)
    if (picked.isPlaying) playOn(picked, next)
  })().finally(() => { showing = null })
  return showing
}

// A finished subagent plays through by itself: once a turn has been seen, the next one follows.
// left: how much of the turn on screen is still to play, at its normal speed (ms)
let playing = { key: '', left: 0 }
function playOn(from: Pick, v: View): void {
  const key = from.agent + ':' + from.turn
  if (playing.key !== key && v.turn === from.turn) playing = { key, left: playTime(v.steps) }
}
async function goOn($: EngineInterface): Promise<void> {
  if (!picked.isPlaying || picked.turn === null || playing.key !== picked.agent + ':' + picked.turn) return
  playing.left -= LOOK.close * (await read($, speed))
  if (playing.left > 0) return
  const { turn, turns } = await read($, view)
  await choose($, turn < turns ? { agent: picked.agent, turn: turn + 1, isPlaying: true } : { agent: picked.agent, turn })
}

// Reads what is new in the files while the pane is open; calls that overlap share one read
function refresh($: EngineInterface): void {
  isStale = true
  reading ??= (async () => {
    while (isStale) {
      isStale = false
      isShown = await isOpen($)
      if (!isShown) { // a closed pane costs nothing
        ticking?.cancel()
        ticking = null
        live.clear()
        return
      }
      const { transcriptPath } = await $.session.info()
      if (transcriptPath && path && path !== transcriptPath) { // nothing picked there means anything here
        live.clear()
        compacting = null
        await update($, pick, () => ({ agent: null, turn: null }))
      }
      path = transcriptPath || path
      picked = await read($, pick)
      if ((await read($, isCalm)) === null) await takeUpView($)
      const seen = JSON.stringify([picked, compacting]) + (await pull($, picked, transcriptPath, await runAt($, transcriptPath)))
      if (seen !== known.seen) known = { seen, at: beat }
      else if (drawn && !hasQueue && beat - known.at > LATER) continue // nothing to work out anew
      await show($)
    }
  })()
    .catch(error => $.ui.log('turns: ' + String(error)))
    .finally(() => { reading = null })
}

function beginCompaction($: EngineInterface, isAuto: boolean, focus: string): Compacting {
  compacting = { at: Date.now(), isAuto, focus }
  refresh($)
  return compacting
}

// The transcript's own record takes over as it lands; one that was stopped leaves none
function endCompaction($: EngineInterface, mine: Compacting): void {
  if (ending === mine) return
  ending = mine
  refresh($)
  $.clock.after(3000, () => {
    if (compacting !== mine) return
    compacting = null
    refresh($)
  })
}

async function choose($: EngineInterface, next: Pick): Promise<void> {
  await update($, pick, () => next)
  if (picked.agent && picked.agent !== next.agent) live.delete(picked.agent)
  picked = next
  if (!next.isPlaying) playing = { key: '', left: 0 }
  refresh($)
}

async function open($: EngineInterface): Promise<void> {
  await $.ui.open({ id: PANE, title: TITLE, columns: 60 })
  drawn = ''
  refresh($)
  ticking ??= $.clock.every(LOOK.close, () => {
    beat += LOOK.close
    if (picked.isPlaying) void goOn($).catch(() => undefined)
    if (beat - looked < (beat - heard <= CLOSE || picked.isPlaying ? LOOK.close : isBusy || hasQueue ? LOOK.busy : LOOK.idle)) return
    looked = beat
    refresh($)
  })
}
// Claude did something, so there is something new to read
function hear($: EngineInterface): void {
  heard = beat
  if (isShown) refresh($)
}

// Opens where a surface can draw it. A pane the person closed stays closed in later sessions.
async function openUnasked($: EngineInterface): Promise<void> {
  if ((await $.session.surfaces()).length === 0) return
  if ((await $.store.get('isOpen')) === false || (await isOpen($))) return
  await open($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await runAt($, (await $.session.info()).transcriptPath).catch(() => undefined)
    await takeUpView($).catch(() => undefined)
    await $.command.register({ name: 'turns', description: 'Show or hide the live view of what goes to Claude and back on every turn' })
    // After a reload the pane is still open: go on reading
    if (await isOpen($)) void open($).catch(() => undefined)
    else void openUnasked($).catch(() => undefined)
    return next(e)
  })

  // The desktop app attaches after the session has started
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    void openUnasked($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'turns' }, async $ => {
    const wasOpen = await isOpen($)
    await $.store.set('isOpen', !wasOpen)
    if (wasOpen) await $.ui.close({ id: PANE })
    else await open($)
    return { text: wasOpen ? 'Turns pane closed.' : 'Turns pane opened.' }
  })

  on('command.run', { command: 'compact' }, async ($, e, next) => {
    const mine = beginCompaction($, false, e.args.trim())
    try { return await next(e) } finally { endCompaction($, mine) }
  }).catch(($, e, next) => next(e))

  // One that starts by itself runs no command, but the line above the prompt names it
  on('ui.render', { component: 'Spinner' }, ($, e, next) => {
    const isCompacting = /\bcompacting\b/i.test(e.props.message ?? e.props.word)
    if (isCompacting && !compacting) beginCompaction($, true, '')
    else if (!isCompacting && compacting?.isAuto) endCompaction($, compacting)
    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (e.origin.kind === 'person') await $.store.set('isOpen', false)
    return result
  }).catch(($, e, next) => next(e))

  // Watches the response stream in; every chunk goes on untouched
  on('turn.step', async function* ($, e, next) {
    // Only the conversation on screen is worth following; the others pass through untouched
    const loop = e.agentId ?? ''
    hear($)
    if (!isShown || loop !== (picked.agent ?? '')) return yield* next(e)
    const blocks: LiveBlock[] = []
    const places = new Map<number, LiveBlock>()
    live.set(loop, blocks)
    const stream = next(e)
    let last = 0
    for await (const chunk of stream) {
      yield chunk
      if (chunk.kind !== 'text' && chunk.kind !== 'thinking' && chunk.kind !== 'tool' && chunk.kind !== 'input') continue
      const now = Date.now()
      let block = places.get(chunk.index)
      if (!block) {
        block = { type: chunk.kind === 'text' ? 'text' : chunk.kind === 'thinking' ? 'thinking' : 'tool_use', text: '', at: now }
        places.set(chunk.index, block)
        blocks.push(block)
        last = 0
      }
      if (chunk.kind === 'tool') Object.assign(block, { name: chunk.name, id: chunk.id })
      else block.text += chunk.kind === 'input' ? chunk.json : chunk.text
      if (now - last < STREAM) continue
      last = now
      if (isShown) void show($).catch(() => undefined)
    }
    hear($)
    return await stream.result
  })

  on('ui.message', { element: 'scene' }, async ($, e, next) => {
    const told = (e.data as { lights?: unknown } | null)?.lights
    if (isLights(told)) await update($, lights, () => told)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const [v, p, isAll, rate, calm, tells] = [await read($, view), await read($, pick), await read($, allAgents), await read($, speed), (await read($, isCalm)) ?? true, await read($, told)]
    const lit = e.surface === 'desktop' ? await read($, lights) : []
    const { Box, Text, Button } = $.ui.resolve(e)
    const { title, agents, report, turn, turns, notice, ...scene } = v
    // Fixed for the pane's height, not for what it holds: the boxes never resize while a turn runs
    const rows = e.props.scroll?.bodyRows ?? 60
    const isDesktop = e.surface === 'desktop'
    const slots: Slots = !isDesktop && rows < 49 ? { input: 2, output: 2, machine: 2, background: 1, queue: 1 } : rows < (isDesktop ? 64 : 54) ? { input: 3, output: 2, machine: 2, background: 2, queue: 1 } : { input: 4, output: 3, machine: 3, background: 3, queue: 2 }
    const isFramed = rows >= 46
    const last = v.steps[v.steps.length - 1]

    const columns = e.props.bodyColumns - 1
    const size = isDesktop ? DESKTOP : TERMINAL
    const legend = legendOf(columns, isDesktop)
    const [working, finished] = [agents.filter(a => a.isRunning), agents.filter(a => !a.isRunning)]
    const listed = isAll ? [...working, ...finished] : working
    // The buttons of a replay: key, label, what they do
    type Act = { key: string; hotkey: string; label: string; onPress: () => void }
    const act = (key: string, hotkey: string, label: string, onPress: () => unknown): Act => ({ key, hotkey, label, onPress: () => void onPress() })
    const acts: Act[] = [
      ...(turn > 1 ? [act('prev', 'p', 'Previous turn', () => choose($, { agent: p.agent, turn: turn - 1 }))] : []),
      ...(p.turn !== null && turn < turns ? [act('next', 'n', 'Next turn', () => choose($, { agent: p.agent, turn: turn + 1, ...(p.isPlaying ? { isPlaying: true } : {}) }))] : []),
      ...(p.turn !== null ? [
        act('speed', 's', 'Speed ' + rate + '×', () => update($, speed, was => SPEEDS[(SPEEDS.indexOf(was) + 1) % SPEEDS.length] ?? 1)),
        act('live', 'l', report && !report.isRunning ? 'Skip to the end' : 'Back to live', () => choose($, { agent: p.agent, turn: null })),
      ] : []),
    ]
    // It names the view it leads to, and keeps to the right end of the line whatever stands before it
    const other = act('view', 'c', (calm ? VIEWS.dynamic : VIEWS.calm).name, () => changeView($))
    const gap = gapOf(isDesktop, isFramed)
    const isQuiet = !working.length && !v.background?.length && !v.queue.length
    const isAsleep = isQuiet && p.agent === null && p.turn === null && !!last?.isIdle
    const facts = !report ? [] : [['Asked', report.asked], [report.isRunning ? 'Doing' : 'Did', report.did], ['Gave back', report.gave]].filter(([, text]) => text)
    const lines = rows < 60 ? 1 : 2 // of each fact
    const canDraw = e.surface === 'terminal' || isDesktop // elsewhere there is no scene, in either view
    const hasScene = !!last && canDraw

    let body = null
    if (hasScene) {
      const { Client } = $.ui.resolve(e)
      // On the desktop app the scene cannot see how tall its region is, so it is told
      const above = (p.agent !== null ? 1.9 : 0) + (report ? facts.reduce((n, [, text]) => n + Math.min(lines, Math.ceil((text ?? '').length / (columns - 11))), 0) + 0.45 : 0) + (notice !== '' ? Math.ceil(notice.length / columns) + 0.45 : 0)
      const room = isDesktop ? Math.max(0, (e.props.scroll?.bodyRows ?? 0) - above) : 0
      const controls = controlsOf(isDesktop, isFramed, columns, { agents: agents.length ? listed.length : null, labels: acts.map(a => a.label), last: other.label })
      body = <Client key="scene" module="./scene.tsx" width="100%" flexGrow={1} props={{ ...scene, slots, isDesktop, isFramed, isCalm: calm, speed: rate, legend, controls, isQuiet: isQuiet && p.agent === null, room }} />
      if (e.surface === 'desktop') {
        const { Svg } = $.ui.resolve(e)
        const source = (hue: string) => lightOf(hue, last.isOver ? LIGHT.alone : LIGHT.busy)
        // Under the scene, so that the light passes behind the text and the pointer never meets it
        body = (
          <Box position="relative" width="100%" flexGrow={1}>
            {lit.map((l, i) => <Box key={'light-' + i} position="absolute" top={l.y} left={size.inset} width={Math.max(1, columns - 2 * size.inset)} height={size.row} overflow="hidden"><Svg source={source(l.hue)} alt="At work" height={60} /></Box>)}
            <Box position="relative" width="100%" flexGrow={1}>{body}</Box>
          </Box>
        )
      }
    } else if (last) {
      body = (
        <Box flexDirection="column">
          <Text weight="semibold">{last.title}</Text>
          <Text dimColor>{last.hint}</Text>
          {[...last.input, ...last.output, ...last.machine, ...(v.background ?? []), ...v.queue].map(r => <Text wrap="truncate-end">{r.label + (r.detail ? ': ' + r.detail : '')}</Text>)}
        </Box>
      )
    }

    // As the scene draws its boxes, and gray along with them
    const frame = isDesktop
      ? { borderStyle: 'round', borderColor: isAsleep ? '#80808030' : '#80808055', paddingX: size.inset, paddingY: size.inset, ...(isAsleep ? { backgroundColor: '#80808010' } : {}) }
      : { borderStyle: 'round', borderColor: 'inactive', paddingX: 1, ...(isAsleep ? { borderDimColor: true } : {}) }
    const list = agents.length > 0 && (
      <Box flexDirection="column" width="100%" rowGap={e.surface === 'terminal' ? 0 : 0.4} {...(hasScene && isFramed ? frame : {})}>
        <Box width="100%" columnGap={1} justifyContent="space-between" alignItems="center">
          <Box flexGrow={1} flexShrink={1} overflow="hidden" columnGap={1}>
            <Text weight={isAsleep && !isDesktop ? 'regular' : 'semibold'} {...(isAsleep ? (isDesktop ? { color: FAINT } : { dimColor: true }) : {})}>Subagents</Text>
            <Text {...(isAsleep && isDesktop ? { color: FAINT } : { dimColor: true })} wrap="truncate-end">{[working.length && working.length + ' running', finished.length && finished.length + ' finished'].filter(Boolean).join(', ')}</Text>
          </Box>
          {finished.length > 0 && <Button key="all" hotkey="a" label={isAll ? 'Hide finished' : 'Show finished'} onPress={() => void update($, allAgents, was => !was)} />}
        </Box>
        {listed.map((a, i) => (
          <Box key={'agent-' + a.id} width="100%" columnGap={1} justifyContent="space-between" alignItems="center">
            <Box flexGrow={1} flexShrink={1} width={0} overflow="hidden"><Text wrap="truncate-end">{a.name}</Text></Box>
            <Box flexShrink={0}><Text dimColor tabular>{a.note}</Text></Box>
            <Button key={'open-' + a.id} hotkey={i < 9 ? String(i + 1) : undefined} label={a.isRunning ? 'Watch' : 'Replay'} onPress={() => void choose($, a.isRunning ? { agent: a.id, turn: null } : { agent: a.id, turn: 1, isPlaying: true })} />
          </Box>
        ))}
      </Box>
    )
    const button = (a: Act) => <Button key={a.key} hotkey={a.hotkey} variant={a.key === 'live' ? 'primary' : undefined} label={a.label} onPress={a.onPress} />
    // What the button leads to; what is on now, right after a switch. Before the first message there is
    // no room above the button, and a card over it would take the click
    const isTold = tells === 'on'
    const said = calm === isTold ? VIEWS.calm : VIEWS.dynamic
    const help = tells !== 'quiet' && (
      <Box position="absolute" right={0} {...(hasScene ? { bottom: isDesktop ? 1.8 : 1 } : { top: isDesktop ? 1.8 : 1 })} width={Math.min(isDesktop ? 40 : 44, columns)} flexDirection="column" borderStyle="round" borderColor="inactive" backgroundColor="inverseText" paddingX={isDesktop ? 0.9 : 1} paddingY={isDesktop ? 0.4 : 0} display="none" hover={{ display: 'flex' }}>
        <Text weight="semibold">{said.name + (isTold ? ' is on' : '')}</Text>
        <Text dimColor wrap="wrap">{said.about}</Text>
      </Box>
    )
    const buttons = (acts.length > 0 || canDraw) && (
      <Box width="100%" columnGap={1} justifyContent="space-between" alignItems="flex-start">
        <Box flexGrow={1} flexShrink={1} width={0} columnGap={1} rowGap={0} flexWrap="wrap">{acts.map(button)}</Box>
        {canDraw && <Box key="views" flexShrink={0}>{button(other)}{help}</Box>}
      </Box>
    )
    const foot = footOf(size, legend + (hasLimit(v.context) ? 1 : 0), isFramed).height

    return (
      // As tall as the pane, and the scene takes what the rest leaves
      <Box flexDirection="column" width="100%" minHeight={e.props.scroll?.bodyRows} rowGap={1} paddingRight={1}>
        {p.agent !== null && (
          <Box width="100%" columnGap={1} alignItems="center">
            <Button key="main" hotkey="b" label="← Back" onPress={() => void choose($, { agent: null, turn: null })} />
            <Box flexShrink={1} overflow="hidden"><Text wrap="truncate-end"><Text dimColor>Subagent: </Text>{title}</Text></Box>
          </Box>
        )}
        {facts.length > 0 && (
          <Box flexDirection="column" width="100%">
            {facts.map(([name, text]) => (
              <Box width="100%" columnGap={1}>
                <Box width={10} flexShrink={0}><Text dimColor>{name}</Text></Box>
                <Box flexGrow={1} flexShrink={1} width={0} overflow="hidden">{lines > 1 ? <Text wrap="wrap" maxLines={lines}>{text}</Text> : <Text wrap="truncate-end">{text}</Text>}</Box>
              </Box>
            ))}
          </Box>
        )}
        {notice !== '' && <Text dimColor>{notice}</Text>}
        {body}
        {/* In the room the scene leaves for them, right above its foot */}
        {hasScene ? <Box position="absolute" left={0} width={columns} bottom={foot + gap} flexDirection="column" rowGap={isDesktop ? 1 : 0}>{list}{buttons}</Box> : [list, buttons]}
      </Box>
    )
  })
}
