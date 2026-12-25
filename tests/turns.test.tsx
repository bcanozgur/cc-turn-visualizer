import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { createReader, parse, readable } from '../hooks/parser.js'
import { readLines, sortOut } from '../hooks/held'
import Scene, { concernOf, figure, gather, lastLines, layout, reachOf, roundUp } from '../hooks/scene'
import { controlsOf, DESKTOP, footOf, TERMINAL } from '../hooks/size'
import { callSoFar, compactSteps, dur, num, short, stepsAt, viewOf } from '../hooks/view'
import { buildDemo } from '../src/demo.mjs'
import type { Row, SceneProps, Step } from '../types'

const demo: string = buildDemo()
const lines = demo.trim().split('\n')

const read = (text: string, options = {}) => {
  const reader = createReader(options)
  reader.feed(text)
  reader.settle()
  return reader
}

describe('parser', () => {
  const s = parse(demo)

  test('the blocks of a request add up to its usage', () => {
    expect(s.turns.length).toBe(8)
    for (const x of s.turns) expect(x.packet.reduce((n, p) => n + p.seg.tokens, 0)).toBe(x.total)
  })

  test('every turn sees the whole previous request again', () => {
    for (let i = 1; i < s.turns.length; i++) {
      const [before, now] = [s.turns[i - 1], s.turns[i]].map(x => (x ? x.packet.map(p => p.seg.id) : []))
      expect(now?.slice(0, before?.length)).toEqual(before)
    }
  })

  test('a mid-turn message goes out with the tool result', () => {
    expect(s.turns[4]?.fresh.map(x => x.kind)).toEqual(['reply', 'tool_result', 'steer'])
    const order = s.events.filter(e => e.turn.n === 4).map(e => e.type)
    expect(order).toEqual(['request', 'block', 'stop', 'tool_start', 'steer', 'tool_end'])
  })

  test('once the cache expires only the shared prefix comes from it', () => {
    const x = s.turns[7]
    expect(x?.cold?.reason).toBe('ttl')
    expect(x?.packet.filter(p => p.hit === 1).map(p => p.seg.kind)).toEqual(['system'])
  })

  test('reading line by line equals reading in one go', () => {
    const reader = createReader()
    for (const line of lines) {
      reader.feed(line + '\n')
      reader.settle()
    }
    expect(reader.session.turns.map(x => [x.total, x.prompt])).toEqual(s.turns.map(x => [x.total, x.prompt]))
  })
})

describe('what a tool result says', () => {
  const scripts = new Map<string, string>()
  const say = (body: string, call = '') => readable(body, call, scripts)

  test('a script that was started, and what Poll brings back of it', () => {
    expect(say('(dispatched #117)', 'Render the README')).toEqual({ about: 'started script #117', said: 'It runs on its own as script #117. What it prints comes back through Poll.' })
    const event = (inner: string, more = 'kind="repl-eval" eval="117" status="settled"') => '<system>authentic event nonces: x1</system>\n<event nonce="x1" ' + more + '>\n' + inner + '\n</event>'
    expect(say(event('<log>a &lt; b</log>\n<result/>'))).toEqual({ about: 'output of script #117', said: 'Script #117 “Render the README” printed: a < b' })
    expect(say(event('<result/>')).said).toBe('Script #117 “Render the README” finished and printed nothing.')
    expect(say(event('<error>boom</error>')).about).toBe('script #117 failed')
    expect(say(event('1 eval pending: #117 running for 24s.', 'kind="repl-status" pending="1"'))).toEqual({ about: 'still running', said: 'Script #117 “Render the README” is still running. Nothing new yet.' })
  })

  test('shorthand is spelled out, plain text stays as it is', () => {
    expect(say('(no pending events)').about).toBe('nothing new')
    expect(say('(Bash completed with no output)').about).toBe('no output')
    expect(say('Command running in background with ID: b1. Output is being written to: /tmp/x').about).toBe('runs in the background')
    expect(say('<persisted-output>\nOutput too large (34.5KB). Full output saved to: /a/b/c.txt\n\nPreview (first 2KB):\nline 1').said).toBe('Too long to send whole (34.5KB), so Claude gets its start: line 1')
    expect(say('The file /Users/me/shop/src/auth.ts has been updated successfully.')).toEqual({ about: '', said: 'The file src/auth.ts has been updated successfully.' })
  })
})

const compacted = (() => {
  const last = JSON.parse(lines[lines.length - 1] as string).timestamp as string
  const at = Date.parse(last) + 60_000
  const row = (o: object, ms = 0) => JSON.stringify({ sessionId: 'demo', uuid: 'u' + ms, timestamp: new Date(at + ms).toISOString(), ...o }) + '\n'
  const reply = lines.map(l => JSON.parse(l)).filter(d => d.type === 'assistant').pop()
  const after = [
    row({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual', preTokens: 60_000, postTokens: 9_000, durationMs: 42_000, preservedMessages: { uuids: [reply.uuid] } } }),
    row({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued.\n<system-reminder>x</system-reminder>\nSummary:\n## 1. **Fix** the auth tests' } }, 1),
    row({ type: 'user', message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-args>keep the config</command-args>' } }, 2),
    row({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' } }, 3),
    row({ type: 'attachment', attachment: { type: 'skill_listing' }, rendered: [{ content: 'skills '.repeat(200) }] }, 4),
  ].join('')
  return { at, row, after }
})()

describe('compaction', () => {
  const { at, row, after } = compacted
  const view = (s: ReturnType<typeof read>['session'], compacting: { at: number; isAuto: boolean; focus: string } | null = null) => viewOf(s, { conv: 'main', title: '', turn: null, agents: [], window: 200_000, compacting })

  test('while it runs, the whole conversation goes into one summary', () => {
    const s = read(demo).session
    const step = view(s, { at, isAuto: false, focus: 'keep the config' }).steps.pop()!
    expect([step.key, step.title]).toEqual(['8:compact:0', 'Compacting the conversation'])
    expect(step.input.map(r => r.label)).toEqual(['Your messages', 'Claude’s replies', 'Tool results', 'Request'])
    expect(step.output.map(r => [r.label, r.isLive, r.since])).toEqual([['Summary', true, at]])
    expect(view(s).steps.pop()?.key).toBe('8:stop')
  })

  test('the finished one takes over the step that was running, and shows what is left', () => {
    const s = read(demo + after).session
    const v = view(s, { at: at - 42_000, isAuto: false, focus: '' })
    expect(v.steps.slice(-3).map(x => x.key)).toEqual(['8:compact:0', '8:fold:0', '8:compacted:0'])
    const end = v.steps.pop()!
    expect(end.machine.map(r => [r.label, r.kind])).toEqual([['Project context', 'setup'], ['Last replies', 'claude'], ['Summary', 'claude']])
    // The summary keeps its key on the way from Claude to your machine
    expect(end.machine[2]?.k).toBe(v.steps[v.steps.length - 1]?.output[0]?.k)
    expect(v.previews[end.focus]).toBe('1. Fix the auth tests')
    expect(end.context!.used < 60_000).toBe(true)
    expect(end.context!.parts.reduce((n, p) => n + p.tokens, 0)).toBe(end.context!.used)
    expect(compactSteps(s, 7)[0]?.input.slice(-1)[0]?.detail).toBe('summarize, with your focus')
  })

  test('the next turn starts from the summary, and the command is no message of yours', () => {
    const next = after + row({ type: 'user', message: { role: 'user', content: 'go on' } }, 9000) + row({ type: 'api-request', id: 'req-new', shapeHash: 'shape', params: { model: 'm' } }, 9001)
    const s = read(demo + next).session
    const sent = stepsAt(s, 8).find(x => x.type === 'request')!
    expect(sent.input.map(r => r.label)).toEqual(['Tools + system prompt', 'Project context', 'Summary', 'Last replies', 'Your message'])
    expect(sent.hint).toBe('The summary goes in place of the old conversation.')
    expect(stepsAt(s, 8)[0]?.output).toEqual([])
    expect(view(s).added.pop()?.isFresh).toBe(true)
  })
})

describe('background', () => {
  const t0 = Date.parse(JSON.parse(lines[lines.length - 1] as string).timestamp as string)
  const row = (o: object, ms: number) => JSON.stringify({ sessionId: 'demo', timestamp: new Date(t0 + ms).toISOString(), ...o }) + '\n'
  const launch = (id: string, ms: number, more = {}) => row({ type: 'user', toolUseResult: { backgroundTaskId: id }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-' + id, content: '' }] }, ...more }, ms)
  const notice = (id: string, status: string, ms: number) => row({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>' + id + '</task-id>' + (status && '<status>' + status + '</status>') + '<summary>Build done</summary></task-notification>' }, ms)
  const seen = (text: string, since = 0) => viewOf(read(demo + text).session, { conv: 'main', title: '', turn: null, agents: [], window: 0, since }).background

  test('work shows from its start to its notice, which comes out of it', () => {
    expect(seen('')).toBe(null)
    expect(seen(launch('b1', 1000))?.map(r => [r.k, r.label, r.since, r.from])).toEqual([['bgb1', 'Command', t0 + 1000, 'rcall-b1']])
    expect(seen(launch('b1', 1000) + notice('b1', '', 2000))?.length).toBe(1) // a monitor's word, not its end
    expect(seen(launch('b1', 1000) + notice('b1', 'completed', 2000))).toEqual([])
    // What an earlier run of Claude Code started died with it
    expect(seen(launch('b1', 1000), t0 + 5000)).toEqual([])
  })

  test('work that a script stops is gone, though no notice ever comes', () => {
    const stop = row({ type: 'assistant', isVirtual: true, message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'tool_use', id: 'repl_1', name: 'TaskStop', input: { task_id: 'b1' } }] } }, 2000)
      + row({ type: 'user', isVirtual: true, toolUseResult: { message: 'Successfully stopped task: b1', task_id: 'b1', task_type: 'local_bash' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'repl_1', content: '' }] } }, 2000)
    expect(seen(launch('b1', 1000, { isVirtual: true }) + stop)).toEqual([])
  })

  test('work a script started and saw end is written down late, and never shows', () => {
    expect(seen(notice('b2', 'completed', 1000) + launch('b2', 2000, { isVirtual: true }))).toBe(null)
  })
})

describe('steps', () => {
  const s = read(demo).session
  const at = (n: number, type: Step['type']) => stepsAt(s, n - 1).find(x => x.type === type)!
  const labels = (rows: Step['input']) => rows.map(r => r.label)

  test('a tool call comes down to your machine and goes back up as a result', () => {
    const [run, done, sent] = [at(4, 'tool_start'), at(4, 'tool_end'), at(5, 'request')]
    expect(labels(run.machine)).toEqual(['Running Bash'])
    expect(run.machine[0]?.from).toBe(run.output[0]?.k)
    expect(labels(done.machine)).toEqual(['Tool result'])
    expect([sent.machine, sent.queue]).toEqual([[], []])
    const keys = [...done.output, ...done.machine, ...done.queue].map(r => r.k)
    expect(sent.input.map(r => r.k)).toEqual(keys)
  })

  test('your message waits in the queue, then travels with the next request', () => {
    expect(labels(at(4, 'tool_start').queue)).toEqual([])
    expect(labels(at(4, 'steer').queue)).toEqual(['Your message'])
    expect(at(5, 'request').hint).toBe('The message you added goes along.')
  })

  test('a new prompt first shows on your machine, over the finished turn', () => {
    const step = at(8, 'prompt')
    expect(labels(step.machine)).toEqual(['Your message'])
    expect(labels(step.output)).toEqual(['Text'])
    expect(at(8, 'request').past?.detail).toBe('partly processed again')
  })

  test('an open request shows the reply as it streams in', () => {
    const cut = lines.findIndex(l => l.includes('"requestRef"'))
    const open = read(lines.slice(0, cut).join('\n')).session
    expect(stepsAt(open, 0).slice(-1)[0]?.output.map(r => r.label)).toEqual(['Claude is responding'])
    const text = 'word '.repeat(40) + 'the end'
    const live = stepsAt(open, 0, [{ type: 'thinking', text: '', at: 1 }, { type: 'text', text, at: 2 }]).slice(-1)[0]!
    expect([live.title, labels(live.output), live.output[1]?.isLive]).toEqual(['Claude is writing', ['Thinking', 'Text'], true])
    // The row keeps its first words; the end of the text shows in the note below
    expect(live.output[1]?.detail.startsWith('“word word')).toBe(true)
    const view = viewOf(open, { conv: 'main', title: '', turn: null, agents: [], window: 0, live: [{ type: 'text', text, at: 2 }] })
    expect(view.previews['b1.0']?.endsWith('the end')).toBe(true)
  })

  test('a finished subagent hands its reply to the main conversation', () => {
    const agent = read(lines.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })).join('\n'), { sidechain: true }).session
    expect(stepsAt(agent, 0)[0]?.title).toBe('The main conversation set a task')
    expect(stepsAt(agent, 6).slice(-1)[0]?.hint).toBe('This reply goes back to the main conversation.')
  })

  test('a tool call being written says what it is about, never its raw JSON', () => {
    expect(callSoFar('{"command": "npm test -- \\"auth\\" && ec')).toBe('npm test -- "auth" && ec')
    expect(callSoFar('{"code": "const a = 1\\nconst b')).toBe('')
    expect(callSoFar('{"code": "const a = 1", "description": "Check the a')).toBe('Check the a')
    expect(callSoFar('{"file_path": "/Users/me/shop/src/auth.ts"')).toBe('src/auth.ts')
    const cut = lines.findIndex(l => l.includes('"requestRef"'))
    const open = read(lines.slice(0, cut).join('\n')).session
    const view = viewOf(open, { conv: 'main', title: '', turn: null, agents: [], window: 0, live: [{ type: 'tool_use', name: 'REPL', id: 't', text: '{"code": "const a = 1', at: 1 }] })
    expect(view.steps.slice(-1)[0]?.output[0]?.detail).toBe('REPL')
    expect(view.previews['b1.0']).toBe('Still writing the call: 21 characters so far.')
  })

  test('streaming text grows line by line', () => {
    const text = 'one two three four five six seven eight nine ten'
    let above = ''
    for (let n = 1; n <= text.length; n++) {
      const [first, second] = lastLines(text.slice(0, n), 14, 2)
      // While the lower line grows the upper one stands still
      if (second && second.length > 5 && above) expect(first).toBe(above)
      above = second ? (first ?? '') : ''
    }
    expect(lastLines(text, 14, 2)).toEqual(['seven eight', 'nine ten'])
  })

  test('the boxes depend on what is open, never on what they hold', () => {
    const size = DESKTOP
    const frames = s.turns.flatMap((_, i) => stepsAt(s, i)).map(x => layout(x, { machine: x.machine, background: x.background, queue: x.queue }, { machine: 3, background: 3, queue: 2 }, { input: 4, output: 3, machine: 3, background: 3, queue: 2 }, size, 2))
    for (const f of frames) {
      expect([f.claude, f.machine, f.queue, f.height]).toEqual([frames[0]!.claude, frames[0]!.machine, frames[0]!.queue, frames[0]!.height])
      for (const r of f.rows) expect(r.y < f.queue[0] + f.queue[1]).toBe(true)
    }
  })

  test('every part builds up from the bottom, with what still runs on top', () => {
    const slots = { input: 5, output: 5, machine: 5, background: 5, queue: 5 }
    const open = { machine: 5, background: 5, queue: 5 }
    for (const x of s.turns.flatMap((_, i) => stepsAt(s, i))) {
      const { rows } = layout(x, { machine: x.machine, background: x.background, queue: x.queue }, open, slots, TERMINAL, 2)
      const keys = (zone: string) => rows.filter(r => r.zone === zone).sort((a, b) => b.y - a.y).map(r => r.k)
      if (x.input.length <= 5) expect(keys('input')).toEqual([...(x.past ? [x.past.k] : []), ...x.input.map(r => r.k)])
      if (x.output.length <= 5) expect(keys('output')).toEqual(x.output.map(r => r.k))
      expect(keys('machine')).toEqual([...x.machine.filter(r => !r.isLive), ...x.machine.filter(r => r.isLive)].map(r => r.k))
    }
  })

  test('what the moment is about stands out, with what it came out of', () => {
    const steps = s.turns.flatMap((_, i) => stepsAt(s, i))
    const about = (x: Step) => concernOf(x, { machine: x.machine, background: x.background, queue: x.queue })
    const running = steps.find(x => x.type === 'tool_start') as Step
    const tool = running.machine.find(r => r.isLive)
    // The tool that runs and the call that asked for it, but not what Claude read before
    expect([tool?.k, tool?.from].every(k => !!k && about(running)?.has(k))).toBe(true)
    expect(running.input.some(r => about(running)?.has(r.k))).toBe(false)
    // While Claude reads, that is what counts
    const reading = steps.find(x => x.type === 'request' && x.input.length > 1) as Step
    expect(reading.input.every(r => about(reading)?.has(r.k))).toBe(true)
    // A turn that is over is no moment of its own
    expect(about(steps[steps.length - 1] as Step)).toBe(null)
    // A script that goes on keeps the result that announced it
    const job = { k: 'bg#7', kind: 'tool', label: 'Script #7', detail: '', right: '', from: 'rt1' } as const
    const result = { k: 'rt1', kind: 'tool', label: 'Tool result', detail: '', right: '', from: 'b1.0' } as const
    const x: Step = { ...running, output: [{ k: 'b1.0', kind: 'claude', label: 'Tool use', detail: '', right: '' }, { k: 'b1.1', kind: 'claude', label: 'Thinking', detail: '', right: '' }], machine: [result, { ...result, k: 'rt2', from: 'b1.9', isLive: true }], background: [job] }
    expect(['rt1', 'b1.0', 'b1.1', 'rt2', 'bg#7'].map(k => about(x)?.has(k))).toEqual([true, true, false, true, true])
  })

  test('an empty box folds to its title', () => {
    const size = TERMINAL
    const slots = { input: 4, output: 3, machine: 3, background: 3, queue: 2 }
    const step = at(8, 'stop')
    const heights = [{ machine: 0, background: 0, queue: 0 }, { machine: 2, background: 0, queue: 1 }].map(open => { const d = layout(step, { machine: [], background: null, queue: [] }, open, slots, size, 2); return [d.claude[1], d.machine[1], d.background[1], d.queue[1]] })
    // A session with no background work has no box for it
    expect(heights).toEqual([[13, 3, 0, 3], [13, 5, 0, 4]])
  })

  test('a message shows as waiting from the moment it is sent', () => {
    const now = Date.now()
    const row = (o: object) => JSON.stringify({ type: 'queue-operation', sessionId: 'demo', ...o }) + '\n'
    const cut = lines.findIndex(l => l.includes('queued_command'))
    const reader = read(lines.slice(0, cut).join('\n') + '\n')
    const seen = () => viewOf(reader.session, { conv: 'main', title: '', turn: null, agents: [], window: 0 })
    reader.feed(row({ operation: 'enqueue', timestamp: new Date(now).toISOString(), content: 'also run the linter' }))
    reader.feed(row({ operation: 'enqueue', timestamp: new Date(now + 5).toISOString() }))
    expect(seen().queue.map(r => [r.label, r.detail, r.since])).toEqual([['Your message', '“also run the linter”', now], ['Your message', '', now + 5]])
    expect(seen().previews['q' + (now + 5)]).toBe('This session records the text only when the message goes out.')
    reader.feed(row({ operation: 'remove', content: 'also run the linter', reason: 'absorbed_mid_turn' }))
    expect(seen().queue.map(r => r.since)).toEqual([now + 5])
    reader.feed(row({ operation: 'dequeue' }))
    expect(seen().queue).toEqual([])
  })

  test('live follows the last steps, a picked turn plays from its start', () => {
    const a = { conv: 'main', title: '', agents: [], window: 200_000 }
    const live = viewOf(s, { ...a, turn: null })
    expect([live.steps[0]?.key, live.steps.slice(-1)[0]?.key, live.fromStart]).toEqual(['7:request', '8:stop', false])
    expect(live.context?.parts.reduce((n, p) => n + p.tokens, 0)).toBe(live.context?.used)
    const third = viewOf(s, { ...a, turn: 3 })
    expect([third.turn, third.fromStart, ...third.steps.slice(0, 2).map(x => x.turn + ':' + x.type)]).toEqual([3, true, '2:tool_end', '3:request'])
  })

  test('figures', () => {
    expect([num(1234567), num(950), short(9999), short(15144), short(490342), short(999999), short(2530000)]).toEqual(['1,234,567', '950', '10k', '15.1k', '490k', '1M', '2.5M'])
    expect([dur(400), dur(7700), dur(72 * 60_000)]).toEqual(['400 ms', '7.7s', '72 min'])
  })
})

const PATH = '/p/demo.jsonl'
const pane = {
  plugin: 'cc-turn-visualizer',
  component: 'Pane',
  requestId: 'turns',
  props: { title: 'Turns', isFocused: false, bodyColumns: 64, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

// A main transcript on disk, and a subagent's where asked
// status: what the session is doing as the mod first asks; 'idle' for one just opened
function world(on: On, files: Record<string, string>, agents: { id: string; status: string }[] = [], surfaces: string[] = ['desktop'], status = 'busy') {
  const at = { path: PATH }
  const env: Record<string, string> = {}
  const clock = mock.clock(on)
  const kept = new Map<string, unknown>([['isCalm', false]]) // the dynamic view, unless a test says otherwise; what the mod keeps from one session to the next
  on('store.get', (_, e) => ({ value: kept.get(e.key) }) as never)
  on('store.set', (_, e) => { kept.set(e.key, e.value); return { value: undefined } as never })
  const reads: string[] = []
  let isPaneOpen = false
  on('command.register', () => ({ value: { command: 'turns' } }))
  on('ui.open', () => { isPaneOpen = true; return { value: { isPlaced: true } } })
  on('ui.close', () => { isPaneOpen = false; return { value: undefined } })
  on('ui.panes', () => ({ value: isPaneOpen ? [{ id: 'turns', title: 'Turns' }] : [] }) as never)
  on('ui.log', (_, e) => { throw new Error(JSON.stringify(e)) })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.surfaces', () => ({ value: surfaces }) as never)
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.info', () => ({ value: { transcriptPath: at.path, platform: 'macos', state: { status } } }) as never)
  on('env.get', (_, e) => ({ value: env[e.name] }) as never)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }) as never)
  on('agent.list', () => ({ value: agents }) as never)
  // Windows puts a drive before a path and turns its slashes round
  const pathOf = (e: { path: string }) => e.path.replace(/^[a-z]:/i, '').replaceAll('\\', '/')
  on('fs.exists', (_, e) => ({ value: Object.keys(files).some(f => f === pathOf(e) || f.startsWith(pathOf(e) + '/')) }))
  let stats = 0
  on('fs.stat', (_, e) => ({ value: ++stats &&  { kind: 'file', size: new TextEncoder().encode(files[pathOf(e)]).length, mtimeMs: 1 } }) as never)
  on('fs.list', (_, e) => ({
    value: Object.keys(files).filter(f => f.startsWith(pathOf(e) + '/')).map(f => ({ name: f.slice(pathOf(e).length + 1), kind: 'file', size: new TextEncoder().encode(files[f]).length, mtimeMs: 1, isLink: false })),
  }) as never)
  on('fs.read', (_, e) => {
    reads.push(pathOf(e) + '@' + (e.offset ?? 0))
    const bytes = new TextEncoder().encode(files[pathOf(e)])
    return { value: new TextDecoder().decode(bytes.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? bytes.length))) }
  })
  return { clock, reads, files, kept, at, env, stats: () => stats, isShown: () => isPaneOpen }
}

const start = { cwd: '/p', surface: 'desktop', isInteractive: true } as const

test('the pane plays on both surfaces and reads only what is new', async ($, on) => {
  const cut = lines.findIndex(l => l.includes('queued_command'))
  const w = world(on, { [PATH]: lines.slice(0, cut).join('\n') + '\n' })
  await $.session.start(start)
  await w.clock.settle()

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    await ui.resize({ columns: 57, rows: 60, in: 'scene' })
    expect(await ui.find({ type: 'Text', text: surface === 'desktop' ? 'Bash finished' : /You added a message|Bash finished/, in: 'scene' })).toBeDefined()

    w.files[PATH] = lines.slice(0, surface === 'desktop' ? cut + 1 : lines.length).join('\n') + '\n'
    await w.clock.advance(1000)
    for (let i = 0; i < 40; i++) await ui.advance(1000)
    expect(await ui.find({ type: 'Text', text: surface === 'desktop' ? /Bash finished|You added a message/ : 'Done', in: 'scene' })).toBeDefined()
    await ui.unmount()
  }
  expect(new Set(w.reads).size).toBe(w.reads.length)
})

test('blocks glide even when steps come faster than their flights', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  // Replays turns 7 to 4 in a row, each pick landing mid-flight
  const tops = new Map<string, number>()
  // The scene keeps to the computer's clock, so a machine that stalls sees a block go further in one frame
  const times: number[] = []
  let moved = 0
  for (let i = 0; i < 400; i++) {
    times.push(Date.now())
    if (i % 100 === 0) await ui.press({ key: 'prev' })
    await ui.advance(16)
    const blocks = await ui.findAll({ type: 'Box', in: 'scene' })
    // The part of a block that shows, and in it the block itself
    const now = new Map(blocks.flatMap((b, j) => (typeof b.key === 'string' && /^[brs]\d|^r/.test(b.key) ? [[b.key, Number(b.props.top) + Number(blocks[j + 1]?.props.top ?? 0)] as const] : [])))
    const most = 1.5 * Math.max(1, (Date.now() - (times[Math.max(0, i - 3)] ?? 0)) / 32)
    if (i % 100 > 4) for (const [k, top] of now) {
      const step = Math.abs(top - (tops.get(k) ?? top))
      if (step >= most) throw new Error('jumped: ' + [i, k, tops.get(k), top].join(' '))
      if (step > 0) moved++
    }
    tops.clear()
    for (const [k, top] of now) tops.set(k, top)
  }
  expect(moved > 20).toBe(true)
  await ui.unmount()
})

test('a block that crosses to another box gets there before it goes on, however fast the tools are', () => {
  const s = read(demo).session
  const v = viewOf(s, { conv: 'main', title: '', turn: null, agents: [], window: 200_000 })
  const all = s.turns.flatMap((_, i) => stepsAt(s, i))
  // The steps come in far faster than they play, and the oldest drop off the list
  const props = (n: number): SceneProps => ({ ...v, steps: all.slice(Math.max(0, n - 40), n), slots: { input: 4, output: 3, machine: 3, background: 3, queue: 2 }, isDesktop: true, isFramed: true, isCalm: false, speed: 1, legend: 2, controls: 0, isQuiet: true, room: 60 })
  type Flights = { at: string; now: number; zones: Map<string, string>; trips: Map<string, boolean>; tweens: Map<string, { at: number; ms: number }>; shown: { rows: Row[] } | null }
  let frame = () => {}
  const surface = { elements: { Box: 'Box', Text: 'Text' }, state: undefined as { m: Flights } | undefined, columns: 57, rows: 60, isMotionReduced: false, setState(x: { m: Flights }) { surface.state = x }, every(_: number, f: () => void) { frame = f }, onPointer() {}, post() {} }
  const draw = Scene as unknown as (p: SceneProps, on: typeof surface) => unknown
  const isUp = (zone = '') => zone === 'input' || zone === 'output'
  const flights = new Map<string, { zone: string; end: number }>()
  const cut: string[] = []
  const left: string[] = [] // rounds it began to show and did not show to their end
  let [landed, last] = [0, all[0] as Step]
  for (let i = 0; i < 2500; i++) {
    draw(props(Math.min(all.length, 3 + Math.floor(i / 8))), surface)
    const m = surface.state?.m
    if (!m) throw new Error('no state')
    const here = all.find(x => x.key === m.at) as Step
    if (here.turn !== last.turn && last.type !== 'request' && last !== all.findLast(x => x.turn === last.turn)) left.push(last.key)
    last = here
    const rows = new Set(m.shown?.rows.map(r => r.k))
    for (const [k, was] of flights) {
      if (rows.has(k) && isUp(m.zones.get(k)) === isUp(was.zone)) continue
      if (m.now < was.end) cut.push(k)
      else landed++
      flights.delete(k)
    }
    for (const k of m.trips.keys()) {
      const t = m.tweens.get(k)
      if (t && rows.has(k)) flights.set(k, { zone: m.zones.get(k) ?? '', end: t.at + t.ms })
    }
    frame()
  }
  expect(cut).toEqual([])
  expect(left).toEqual([])
  expect(landed > 2).toBe(true)
})

test('no block covers a title, shares a place with another or leaves its box', async ($, on) => {
  const w = world(on, { [PATH]: demo + compacted.after })
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const [columns, inset, edge, row] = surface === 'desktop' ? [57, 0.9, 0.4, 1.45] : [57, 2, 1, 1]
    const ui = await $.ui.mount({ ...pane, surface })
    await ui.resize({ columns, rows: 60, in: 'scene' })
    const faults = new Set<string>()
    let seen = 0
    for (let i = 0; i < 900; i++) {
      if (i % 180 === 0 && (await ui.find({ key: 'prev' }))) await ui.press({ key: 'prev' })
      await ui.advance(33)
      const boxes = await ui.findAll({ type: 'Box', in: 'scene' })
      const frames = boxes.filter(b => b.props.borderStyle && b.props.left === 0).map(b => [Number(b.props.top), Number(b.props.top) + Number(b.props.height)] as const)
      const blocks = boxes.flatMap((b, j) => {
        if (typeof b.key !== 'string' || typeof b.props.height !== 'number') return []
        const color = String((surface === 'desktop' ? boxes[j + 1] : b)?.props.backgroundColor ?? '')
        return [{ k: b.key, y: Number(b.props.top), end: Number(b.props.top) + b.props.height, x: Number(b.props.left), width: Number(b.props.width), isMoving: /^#.{6}$/.test(color) }]
      })
      seen += blocks.filter(b => b.isMoving).length
      const [claude, ...below] = frames
      if (!claude) throw new Error('no boxes')
      frames.slice(1).forEach(([top], j) => { if (top < (frames[j]?.[1] ?? 0) - 0.01) faults.add('boxes overlap: ' + j) })
      if (frames.some(([top, end]) => end - top < 1 + 2 * edge - 0.06)) faults.add('a box too low for its title')
      for (const b of blocks) {
        if (b.x < inset || b.x + b.width > columns - inset + 0.01) faults.add('past the side: ' + b.k)
        for (const [top] of below) if (b.y < top + edge + 0.95 && b.end > top + edge + 0.05) faults.add('over a title: ' + b.k)
        // Blocks in the air pass over the ones at rest, never over one another
        if (blocks.some(o => o !== b && o.isMoving === b.isMoving && o.y < b.end - 0.1 && o.end > b.y + 0.1)) faults.add((b.isMoving ? 'two in the air: ' : 'two in one place: ') + b.k)
        if (!b.isMoving && b.end - b.y > row - 0.01 && !frames.some(([top, end]) => b.y > top && b.end <= end - edge + 0.11)) faults.add('outside: ' + b.k)
      }
    }
    expect([...faults]).toEqual([])
    expect(seen > 50).toBe(true)
    await ui.unmount()
  }
})

test('after a compaction the conversation falls into the summary, the lowest block first', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  w.files[PATH] = demo + compacted.after
  await w.clock.advance(1000)
  const [faults, left]: [Set<string>, string[]] = [new Set(), []]
  let isFolding = false
  for (let i = 0; i < 500; i++) {
    await ui.advance(16)
    isFolding ||= !!(await ui.find({ type: 'Text', text: 'Folding into the summary', in: 'scene' }))
    if (!isFolding) continue
    const boxes = await ui.findAll({ type: 'Box', in: 'scene' })
    const blocks = boxes.flatMap((b, j) => (typeof b.key === 'string' && /^c8\.0/.test(b.key) ? [{ k: b.key.slice(5), y: Number(b.props.top), end: Number(b.props.top) + Number(b.props.height), isMoving: /^#.{6}$/.test(String(boxes[j + 1]?.props.backgroundColor)) }] : []))
    for (const b of blocks) {
      if (b.isMoving && !left.includes(b.k)) left.push(b.k)
      for (const o of blocks) if (o !== b && o.y < b.end - 0.05 && o.end > b.y + 0.05) faults.add([b.k, o.k].sort().join(' over '))
    }
  }
  expect([...faults]).toEqual([])
  expect(left).toEqual(['you', 'claude', 'tool', 'ask'])
  await ui.unmount()
})

test('what runs in the background shows it, also once Claude is done', async ($, on) => {
  const end = Date.parse(JSON.parse(lines[lines.length - 1] as string).timestamp as string)
  const launch = JSON.stringify({ type: 'user', timestamp: new Date(end + 1000).toISOString(), toolUseResult: { backgroundTaskId: 'b1' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-b1', content: '' }] } }) + '\n'
  const w = world(on, { [PATH]: demo + launch })
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    await ui.resize({ columns: 57, rows: 60, in: 'scene' })
    for (let t = 0; t < 4000; t += 100) await ui.advance(100)
    expect(await ui.find({ type: 'Text', text: 'Done', in: 'scene' })).toBeDefined()
    const seen = new Set<unknown>()
    // The desktop app's light is one picture that moves by itself, right on the block at work
    if (surface === 'desktop') {
      const [light, ...more] = await ui.findAll({ type: 'Svg' })
      expect([more.length, (String(light?.props.source).match(/<rect /g) ?? []).length]).toEqual([0, 1])
      const at = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'light-0')
      const row = (await ui.findAll({ type: 'Box', in: 'scene' })).find(b => b.key === 'bgb1')
      expect(Math.abs(Number(at?.props.top) - DESKTOP.head - Number(row?.props.top)) < 0.02).toBe(true)
    } else for (let i = 0; i < 100; i++) {
      await ui.advance(100)
      const turning = await ui.findAll({ type: 'Text', text: /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/, in: 'scene' })
      expect(turning.length).toBe(1)
      seen.add(JSON.stringify(turning[0]))
    }
    if (surface === 'terminal') expect(seen.size > 4).toBe(true) // it moves
    await ui.unmount()
  }
})

test('nothing is drawn unless something is due to look different', () => {
  const s = read(demo).session
  const all = viewOf(s, { conv: 'main', title: '', turn: null, agents: [], window: 200_000 })
  const step = stepsAt(s, 1).find(x => x.machine.some(r => r.isLive)) as Step
  const runningFor = (ms: number) => ({ ...all, steps: [{ ...step, machine: step.machine.map(r => (r.isLive ? { ...r, since: Date.now() - ms } : r)) }] })
  const [young, old] = [runningFor(0), runningFor(300_000)]
  const draw = Scene as unknown as (p: SceneProps, on: object) => unknown
  // Frames drawn in a minute once the scene has come to rest, and whether its timer still runs
  const frames = (view: typeof all, isDesktop: boolean, isCalm: boolean) => {
    const props: SceneProps = { ...view, slots: { input: 4, output: 3, machine: 3, background: 3, queue: 2 }, isDesktop, isFramed: true, isCalm, speed: 1, legend: 2, controls: 0, isQuiet: true, room: 60 }
    let timer: { ms: number; left: number; run: () => void } | null = null
    let isStale = true
    const surface = {
      elements: { Box: 'Box', Text: 'Text' }, state: undefined as unknown, columns: 57, rows: 60, isMotionReduced: false,
      setState(x: unknown) { surface.state = x; isStale = true }, onPointer() {}, post() {},
      every(ms: number, run: () => void) { const mine = { ms, left: ms, run }; timer = mine; return () => { if (timer === mine) timer = null } },
    }
    let drawn = 0
    for (let t = 0; t < 90_000; t++) {
      if (isStale) { isStale = false; draw(props, surface); if (t > 30_000) drawn++ }
      const now = timer as { ms: number; left: number; run: () => void } | null
      if (now && --now.left <= 0) { now.left = now.ms; now.run() }
    }
    return [drawn, timer !== null] as const
  }
  for (const isCalm of [true, false]) {
    expect(frames(all, true, isCalm)).toEqual([0, false])
    expect(frames(all, false, isCalm)).toEqual([0, false])
    const seconds = frames(young, true, isCalm)[0]
    expect(seconds >= 55 && seconds <= 61).toBe(true)
    expect(frames(old, true, isCalm)[0] <= 12).toBe(true) // past a minute it counts in tens
    expect(frames(young, false, isCalm)[0] <= 125).toBe(true) // the spinner of the terminal
  }
})

test('a pane that gets a line more moves a title and its rows together', () => {
  type Node = { type: string; key?: string; props?: Record<string, unknown>; children?: (Node | string)[] }
  const s = read(demo).session
  const step = stepsAt(s, 1).find(x => x.type === 'request') as Step // more goes in than there are lines
  expect(step.input.length > 3).toBe(true)
  const v = { ...viewOf(s, { conv: 'main', title: '', turn: null, agents: [], window: 200_000 }), steps: [step] }
  const props = (input: number): SceneProps => ({ ...v, slots: { input, output: 2, machine: 2, background: 1, queue: 1 }, isDesktop: false, isFramed: true, isCalm: false, speed: 1, legend: 2, controls: 0, isQuiet: true, room: 0 })
  let tick = () => {}
  const surface = { elements: { Box: 'Box', Text: 'Text' }, state: undefined as unknown, columns: 57, rows: 60, isMotionReduced: false, setState: (s: unknown) => { surface.state = s }, every: (_: number, f: () => void) => { tick = f }, onPointer: () => {}, post: () => {} }
  const draw = (input: number) => Scene(props(input), surface as never) as unknown as Node
  const textOf = (n: Node | string): string => (typeof n === 'string' ? n : (n.children ?? []).map(textOf).join(''))
  const gaps = (tree: Node): number[] => {
    const [titles, rows, others]: [number[], number[], number[]] = [[], [], []]
    const walk = (n: Node | string) => {
      if (typeof n === 'string') return
      if (n.props?.position === 'absolute' && n.props.height === 1) {
        if (/^(Writes|Last wrote) \(output\)/.test(textOf(n))) titles.push(Number(n.props.top))
        else if (/^.Claude is/.test(textOf(n))) rows.push(Number(n.props.top))
        else if (/^.(Conversation|Tool|Text|Thinking|Your message|\+)/.test(textOf(n))) others.push(Number(n.props.top))
      }
      n.children?.forEach(walk)
    }
    walk(tree)
    expect(others.length > 0 && others.includes(titles[0] ?? NaN)).toBe(false)
    return rows.map(y => y - (titles[0] ?? NaN)).filter(d => d > -2)
  }
  for (let i = 0; i < 100; i++) { draw(2); tick() }
  const before = gaps(draw(2))
  expect(before.length > 0 && Math.min(...before)).toBe(1)
  for (let i = 0; i < 20; i++) { expect(gaps(draw(3))).toEqual(before); tick() }
  for (let i = 0; i < 20; i++) { expect(gaps(draw(2))).toEqual(before); tick() }
})

test('in the calm view nothing flies, and what is at work still shows it', async ($, on) => {
  const w = world(on, { [PATH]: demo + compacted.after })
  w.kept.set('isCalm', true)
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    await ui.resize({ columns: 57, rows: 60, in: 'scene' })
    let [moving, atWork] = [0, 0]
    const heights = new Set<number>()
    for (let i = 0; i < 600; i++) {
      if (i % 150 === 0 && (await ui.find({ key: 'prev' }))) await ui.press({ key: 'prev' })
      await ui.advance(50)
      const boxes = await ui.findAll({ type: 'Box', in: 'scene' })
      const [claude] = boxes.filter(b => b.props.borderStyle && b.props.left === 0)
      heights.add(Number(claude?.props.height))
      boxes.forEach((b, j) => { if (typeof b.key === 'string' && /^#.{6}$/.test(String((surface === 'desktop' ? boxes[j + 1] : b)?.props.backgroundColor ?? ''))) moving++ })
      atWork += surface === 'desktop' ? (await ui.findAll({ type: 'Svg' })).length : (await ui.findAll({ type: 'Text', text: /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/, in: 'scene' })).length
    }
    expect(moving).toBe(0)
    // Its height follows the most that went in, never each step
    expect(heights.size <= (surface === 'desktop' ? 30 : 4)).toBe(true)
    expect(atWork > 50).toBe(true)
    await ui.press({ key: 'live' })
    await ui.unmount()
  }
})

test('in the calm view borders never change, and only the row at work has a color', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  w.kept.set('isCalm', true)
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    await ui.resize({ columns: 57, rows: 60, in: 'scene' })
    await ui.press({ key: 'prev' })
    const [borders, colors] = [new Set<string>(), new Set<string>()]
    for (let i = 0; i < 300; i++) {
      await ui.advance(50)
      const boxes = await ui.findAll({ type: 'Box', in: 'scene' })
      const edges = boxes.filter(b => b.props.borderStyle)
      edges.forEach(b => borders.add(b.props.borderStyle + ' ' + b.props.borderColor))
      // The rows have keys; the context bar has none, and keeps its colors
      for (const b of boxes) if (typeof b.key === 'string') for (const [, color, alpha] of JSON.stringify(b).matchAll(/"#(.{6})(..)?"/g)) if (alpha !== '00') colors.add('#' + color)
    }
    expect([...borders]).toEqual([surface === 'desktop' ? 'round #80808055' : 'round inactive'])
    expect([...colors].filter(c => !['#8a8a86', '#808080'].includes(c))).toEqual(['#e76624'])
    await ui.press({ key: 'live' })
    await ui.unmount()
  }
})

test('the calm view is remembered for sessions opened later, not for one that is open', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  const label = async () => (await ui.find({ type: 'Button', key: 'view' }))?.props.label
  expect(await label()).toBe('Calm view')
  // Chosen in another session meanwhile; a reload of the mod asks again and must not take it over
  w.kept.set('isCalm', true)
  await $.session.start(start)
  await w.clock.settle()
  expect(await label()).toBe('Calm view')
  await ui.press({ key: 'view' })
  expect([await label(), w.kept.get('isCalm')]).toEqual(['Dynamic view', true])
  await ui.press({ key: 'view' })
  expect([await label(), w.kept.get('isCalm')]).toEqual(['Calm view', false])
  await ui.unmount()
})

test('/clear leaves the view as it is', async ($, on) => {
  const w = world(on, { [PATH]: demo, '/p/next.jsonl': demo })
  let isCleared = false
  on('state.get', (_, e, next) => (isCleared && e.key === 'isCalm' ? ({ value: { value: undefined, version: 0 } }) as never : next(e)))
  on('state.set', (_, e, next) => { if (e.key === 'isCalm') { taken.push(e.value); isCleared = false } return next(e) })
  const taken: unknown[] = []
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  const label = async () => (await ui.find({ type: 'Button', key: 'view' }))?.props.label
  expect(await label()).toBe('Calm view')
  w.kept.set('isCalm', true) // chosen in another session meanwhile
  isCleared = true // all the session kept is gone; the mod is not started again
  taken.length = 0
  w.at.path = '/p/next.jsonl'
  await w.clock.advance(4000)
  expect(JSON.stringify(taken)).toMatch(/false/)
  expect(await label()).toBe('Calm view')
  await ui.unmount()
})

test('it opens calm, and the button says what the other view does', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  w.kept.delete('isCalm')
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    const card = async (text: RegExp) => (await ui.findAll({ type: 'Box' })).filter(b => b.props.position === 'absolute' && b.props.right === 0 && text.test(JSON.stringify(b))).map(b => b.props.display ?? 'shown')
    expect((await ui.find({ type: 'Button', key: 'view' }))?.props.label).toBe('Dynamic view')
    expect(w.kept.has('isCalm')).toBe(surface === 'terminal') // not chosen yet
    expect(await card(/Blocks travel/)).toEqual(['none']) // shown under the pointer
    await ui.press({ key: 'view' })
    expect(await card(/Dynamic view is on.*Blocks travel/)).toEqual(['none']) // gone as the pointer leaves
    await w.clock.advance(2100)
    expect(await card(/Blocks/)).toEqual([]) // read by now, and the pointer still on the button brings no other
    await w.clock.advance(8100)
    expect(await card(/Blocks stay in place/)).toEqual(['none'])
    await ui.press({ key: 'view' })
    await w.clock.advance(2100)
    await w.clock.advance(8100)
    await ui.unmount()
  }
})

test('the calm view sums up what is of one kind', () => {
  const row = (k: string, label: string, detail: string, tokens = 0, more = {}): Row => ({ k, kind: 'tool', label, detail, right: '~' + tokens, tokens, ...more })
  const say = (rows: Row[]) => rows.map(r => [r.k, r.label, r.detail, r.right])
  expect(say(gather([row('b1.0', 'Thinking', ''), row('b1.1', 'Tool use', 'Read a.ts'), row('b1.2', 'Tool use', 'Bash ls'), row('r1', 'Tool result', 'Read, 20 lines', 900), row('r2', 'Tool result', 'Bash, 3 lines', 100), row('q1', 'Your message', '“go on”', 5)], 'input'))).toEqual([
    ['b1.2', 'Last reply', 'thinking, 2 tool calls: Read, Bash', '~0'], ['r2', 'Tool results', '2 from Read, Bash', '~1,000'], ['q1', 'Your message', '“go on”', '~5'],
  ])
  const [running, done] = gather([row('r1', 'Tool result', 'Read, 20 lines', 900), row('r2', 'Running Bash', 'ls', 0, { isLive: true, since: 20 }), row('r3', 'Running Grep', 'x', 0, { isLive: true, since: 10 })], 'machine').reverse()
  expect([running?.label, running?.detail, running?.since, running?.isLive, done?.label]).toEqual(['Running 2 tools', 'Bash, Grep', 10, true, 'Tool result'])
  // While Claude writes, the row is the block being written
  expect(gather([row('b1.0', 'Thinking', ''), row('b1.1', 'Text', '“So”', 0, { isLive: true })], 'output')[0]?.label).toBe('Text')
})

test('the box the turn is in has a thick border', async ($, on) => {
  const ran = lines.findIndex(l => l.includes('"type":"tool_result"'))
  const w = world(on, { [PATH]: lines.slice(0, ran).join('\n') + '\n' })
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['terminal', 'desktop'] as const) {
    const at = async (count: number) => {
      const ui = await $.ui.mount({ ...pane, surface })
      await ui.resize({ columns: 57, rows: 60, in: 'scene' })
      w.files[PATH] = lines.slice(0, count).join('\n') + '\n'
      await w.clock.advance(1000)
      for (let t = 0; t < 4000; t += 100) await ui.advance(100)
      const edges = (await ui.findAll({ type: 'Box', in: 'scene' })).filter(b => b.props.borderStyle)
      const thick = surface === 'terminal' ? edges.filter(b => b.props.borderStyle === 'bold') : edges.filter(b => b.props.left !== 0)
      await ui.unmount()
      return [...new Set(thick.map(b => b.props.borderColor))]
    }
    // Asked for a tool that has not finished: your machine. A request with no reply yet: Claude
    expect(await at(ran)).toEqual(['#00a888'])
    expect(await at(lines.findIndex((l, i) => i > ran && l.includes('"type":"api-request"')) + 1)).toEqual(['#e76624'])
  }
})

test('the machine box opens for a tool, stays between tools and folds when all is done', async ($, on) => {
  const upTo = (n: number) => lines.slice(0, n).join('\n') + '\n'
  const ran = lines.findIndex(l => l.includes('"hookEvent":"PostToolUse"'))
  const w = world(on, { [PATH]: upTo(ran) })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'terminal' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  const play = async (ms: number) => { for (let t = 0; t < ms; t += 200) await ui.advance(200) }
  const tall = async () => {
    const boxes = (await ui.findAll({ type: 'Box', in: 'scene' })).filter(b => b.props.borderStyle)
    return boxes.slice(0, -1).map(b => Math.round(Number(b.props.height))) // the last one frames the note
  }
  await play(1000)
  expect((await tall()).slice(1)).toEqual([4, 3])
  // The next request leaves it empty, but only for a moment
  const next = lines.findIndex((l, i) => i > ran && l.includes('"type":"api-request"'))
  w.files[PATH] = upTo(next + 1)
  await w.clock.advance(1000)
  await play(3000)
  expect((await tall()).slice(1)).toEqual([4, 3])
  w.files[PATH] = demo
  await w.clock.advance(1000)
  await play(12000)
  expect((await tall()).slice(1)).toEqual([3, 3])
  await ui.unmount()
})

test('a block says what it holds under the pointer', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  expect(await ui.find({ type: 'Text', text: /Claude keeps no memory/, in: 'scene' })).toBeUndefined()
  // The past stands at the bottom of what Claude read
  const past = (await ui.findAll({ type: 'Box', in: 'scene' })).find(b => b.key === 'past')
  await ui.pointer({ type: 'move', x: 10, y: Math.floor(Number(past?.props.top) + DESKTOP.head + 0.7), in: 'scene' })
  expect(await ui.find({ type: 'Text', text: /Claude keeps no memory/, in: 'scene' })).toBeDefined()
  await ui.pointer({ type: 'leave', x: 10, y: 6, in: 'scene' })
  expect(await ui.find({ type: 'Text', text: /Claude keeps no memory/, in: 'scene' })).toBeUndefined()
  await ui.unmount()
})

test('a streaming reply passes through untouched', async ($, on) => {
  const chunks = [{ kind: 'text', index: 0, text: 'Hel', ref: 1 }, { kind: 'text', index: 0, text: 'lo', ref: 2 }, { kind: 'stop', stopReason: 'end_turn', usage: null, ref: 3 }]
  const result = { turnId: 't', index: 0, answer: 'Hello', toolUses: [], stopReason: 'end_turn', usage: null }
  on('turn.step', async function* () { yield* chunks as never[]; return result as never })
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'm', messageCount: 1 })
  const seen: string[] = []
  let r = await stream.next()
  for (; !r.done; r = await stream.next()) seen.push(r.value.kind)
  expect(seen).toEqual(['text', 'text', 'stop'])
  expect(r.value).toEqual(result)
})

test('/compact shows at once and answers as it would without the pane', async ($, on) => {
  let finish = () => {}
  on('command.run', { command: 'compact' }, () => new Promise(done => { finish = () => done({ text: 'Compacted' }) }))
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  const run = $.command.run({ command: 'compact', args: 'keep the config' } as never)
  await w.clock.advance(600)
  for (let i = 0; i < 80; i++) await ui.advance(50)
  expect(await ui.find({ type: 'Text', text: 'Compacting the conversation', in: 'scene' })).toBeDefined()
  finish()
  expect((await run as { text?: string }).text).toBe('Compacted')
  // Stopped before it was done, it leaves nothing in the transcript: the pane goes back
  await w.clock.advance(4000)
  for (let i = 0; i < 80; i++) await ui.advance(50)
  expect(await ui.find({ type: 'Text', text: 'Compacting the conversation', in: 'scene' })).toBeUndefined()
  await ui.unmount()
})

test('opens once the desktop app attaches, and never reads with no surface', async ($, on) => {
  const surfaces: string[] = []
  const w = world(on, { [PATH]: demo }, [], surfaces)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  await w.clock.advance(3000)
  expect([w.isShown(), w.reads.length]).toEqual([false, 0])
  surfaces.push('desktop')
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await w.clock.settle()
  expect([w.isShown(), w.reads.length]).toEqual([true, 1])
})

test('a closed pane stays closed in the next session', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  expect(w.isShown()).toBe(true)
  await $.command.run({ command: 'turns', args: '' } as never)
  expect(w.isShown()).toBe(false)
  await $.session.start(start)
  await w.clock.settle()
  expect(w.isShown()).toBe(false)
})

test('a subagent is listed and can be watched', async ($, on) => {
  const agent = lines.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })).join('\n') + '\n'
  const meta = JSON.stringify({ description: 'Look into the auth tests', agentType: 'Explore', toolUseId: 'toolu_x', finished: true })
  const dir = '/p/demo/subagents/agent-a1'
  const w = world(on, { [PATH]: demo, [dir + '.jsonl']: agent, [dir + '.meta.json']: meta }, [{ id: 'a1', status: 'running' }])
  await $.session.start(start)
  await w.clock.settle()

  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^running, / })).toBeDefined()
  await ui.press({ key: 'open-a1' })
  await w.clock.settle()
  expect(await ui.find({ type: 'Button', key: 'main' })).toBeDefined()
  await ui.press({ key: 'main' })
  await w.clock.settle()
  expect(await ui.find({ type: 'Button', key: 'main' })).toBeUndefined()
  await ui.unmount()
})

test('a finished subagent says what it did and plays through by itself', async ($, on) => {
  const agent = lines.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })).join('\n') + '\n'
  const meta = JSON.stringify({ description: 'Long done', agentType: 'Explore', toolUseId: 'toolu_x', finished: true })
  const w = world(on, { [PATH]: demo, '/p/demo/subagents/agent-a2.jsonl': agent, '/p/demo/subagents/agent-a2.meta.json': meta }, [{ id: 'a2', status: 'completed' }])
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.press({ key: 'all' })
  expect((await ui.find({ type: 'Button', key: 'open-a2' }))?.props.label).toBe('Replay')
  await ui.press({ key: 'open-a2' })
  await w.clock.settle()
  for (const text of ['Asked', 'Did', /^8 turns and \d+ tool calls in /]) expect(await ui.find({ type: 'Text', text })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'prev' })).toBeUndefined()
  // The next turn follows without a press, up to the last
  await w.clock.advance(30_000)
  await w.clock.settle()
  expect(await ui.find({ type: 'Button', key: 'prev' })).toBeDefined()
  await w.clock.advance(300_000)
  await w.clock.settle()
  expect(await ui.find({ type: 'Button', key: 'next' })).toBeUndefined()
  await ui.press({ key: 'main' })
  await w.clock.settle()
  expect(await ui.find({ type: 'Text', text: 'Asked' })).toBeUndefined()
  await ui.unmount()
})

test('a subagent costs nothing once its page is closed, nor does a closed pane', async ($, on) => {
  const agent = lines.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })).join('\n') + '\n'
  const file = '/p/demo/subagents/agent-a2.jsonl'
  const w = world(on, { [PATH]: demo, [file]: agent, '/p/demo/subagents/agent-a2.meta.json': JSON.stringify({ description: 'Long done', toolUseId: 'toolu_x' }) }, [{ id: 'a2', status: 'completed' }])
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  const readsOf = () => w.reads.filter(r => r.startsWith(file)).length
  await w.clock.advance(20_000)
  // Read once for its line in the list, then left alone
  expect(readsOf()).toBe(1)
  const all = w.reads.length
  await w.clock.advance(20_000)
  expect(w.reads.length).toBe(all)
  // Its page reads it again, and holds it only while it is open
  await ui.press({ key: 'all' })
  await ui.press({ key: 'open-a2' })
  await w.clock.advance(5000)
  expect(readsOf()).toBe(2)
  await ui.press({ key: 'main' })
  await w.clock.advance(5000)
  await ui.press({ key: 'open-a2' })
  await w.clock.advance(5000)
  expect(readsOf()).toBe(3)
  await ui.press({ key: 'main' })
  await w.clock.advance(1000)
  // With the pane closed even the look at the files stops
  await $.command.run({ command: 'turns', args: '' } as never)
  await w.clock.advance(1000)
  const stats = w.stats()
  await w.clock.advance(60_000)
  expect(w.stats()).toBe(stats)
  await ui.unmount()
})

test('the terminal has room for all it draws, with every box open', () => {
  const slotsOf = (rows: number) => (rows < 49 ? { input: 2, output: 2, machine: 2, background: 1, queue: 1 } : rows < 54 ? { input: 3, output: 2, machine: 2, background: 2, queue: 1 } : { input: 4, output: 3, machine: 3, background: 3, queue: 2 })
  const step = stepsAt(parse(demo), 7).slice(-1)[0] as Step
  for (const rows of [47, 49, 54]) {
    const slots = slotsOf(rows)
    const controls = controlsOf(false, true, 59, { agents: 0, labels: ['Previous turn'], last: 'Calm view' })
    const { height } = layout(step, { machine: [], background: [], queue: [] }, slots, slots, TERMINAL, footOf(TERMINAL, 2, true).height)
    expect(TERMINAL.head + height + controls <= rows).toBe(true)
  }
})

test('a replay goes as fast as asked', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  expect(await ui.find({ type: 'Button', key: 'speed' })).toBeUndefined()
  const label = async () => (await ui.find({ type: 'Button', key: 'speed' }))?.props.label
  // How long the replay of one turn takes, up to its last step
  const lasts = async () => {
    await ui.press({ key: 'prev' })
    for (let t = 0; t < 60_000; t += 100) {
      await ui.advance(100)
      if (await ui.find({ type: 'Text', text: /^(Done|.* finished)$/, in: 'scene' }) && t > 700) return t
    }
    return Infinity
  }
  const normal = await lasts()
  expect(await label()).toBe('Speed 1×')
  await ui.press({ key: 'speed' })
  await ui.press({ key: 'speed' })
  expect(await label()).toBe('Speed 4×')
  await ui.press({ key: 'live' })
  await ui.advance(100)
  const fast = await lasts()
  expect(fast < normal / 2).toBe(true)
  await ui.press({ key: 'speed' })
  expect(await label()).toBe('Speed 0.5×')
  await ui.unmount()
})

test('finished subagents show only when asked for', async ($, on) => {
  const agent = lines.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })).join('\n') + '\n'
  const files: Record<string, string> = { [PATH]: demo }
  for (const [id, description] of [['a1', 'Still at work'], ['a2', 'Long done']]) {
    files['/p/demo/subagents/agent-' + id + '.jsonl'] = agent
    files['/p/demo/subagents/agent-' + id + '.meta.json'] = JSON.stringify({ description, agentType: 'Explore', toolUseId: 'toolu_' + id, finished: true })
  }
  const w = world(on, files, [{ id: 'a1', status: 'running' }, { id: 'a2', status: 'completed' }])
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop', props: { ...pane.props, scroll: { offset: 0, bodyRows: 74 } } })
  const shown = async () => [!!(await ui.find({ type: 'Button', key: 'open-a1' })), !!(await ui.find({ type: 'Button', key: 'open-a2' }))]
  expect(await shown()).toEqual([true, false])
  expect(await ui.find({ type: 'Text', text: '1 running, 1 finished' })).toBeDefined()
  // The note above gives way in the same moment the list grows
  await ui.resize({ columns: 63, rows: 60, in: 'scene' })
  const noteTop = async () => Number((await ui.findAll({ type: 'Box', in: 'scene' })).find(b => b.props.borderStyle && b.props.height === DESKTOP.note)?.props.top)
  const before = await noteTop()
  await ui.press({ key: 'all' })
  expect((before - (await noteTop())).toFixed(1)).toBe('1.6')
  expect(await shown()).toEqual([true, true])
  await ui.press({ key: 'all' })
  expect(await shown()).toEqual([true, false])
  await ui.unmount()
})

test('the context bar and the chart stay at the foot of the pane', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const [size, bodyRows] = [surface === 'desktop' ? DESKTOP : TERMINAL, 70]
    const ui = await $.ui.mount({ ...pane, surface, props: { ...pane.props, scroll: { offset: 0, bodyRows } } })
    // The desktop app reports what the scene draws, not the room it has
    await ui.resize({ columns: 63, rows: surface === 'desktop' ? 44 : bodyRows, in: 'scene' })
    const foot = footOf(size, 2, true)
    const seen = new Set<string>()
    for (let i = 0; i < 300; i++) {
      if (i % 100 === 0) await ui.press({ key: 'prev' })
      await ui.advance(50)
      const boxes = await ui.findAll({ type: 'Box', in: 'scene' })
      // The context bar's box is the last thing in the pane, the chart's right above it
      const [chart, context] = boxes.filter(b => b.props.borderStyle).slice(-2).map(b => [Number(b.props.top), Number(b.props.height)] as const)
      if (!chart || !context || chart[0] + chart[1] > context[0]) throw new Error('out of order')
      seen.add((size.head + context[0] + context[1]).toFixed(2))
    }
    expect([...seen]).toEqual([bodyRows.toFixed(2)])
    // The list and the buttons end where the foot begins
    const controls = (await ui.findAll({ type: 'Box' })).find(b => b.props.position === 'absolute' && b.props.bottom !== undefined)
    expect((Number(controls?.props.bottom) - foot.height).toFixed(2)).toBe(surface === 'desktop' ? '0.45' : '0.00')
    const one = (columns: number) => controlsOf(surface === 'desktop', true, columns, { agents: null, labels: ['Previous turn', 'Next turn', 'Speed 1×', 'Skip to the end'], last: 'Calm view' }).toFixed(2)
    expect([one(90), one(40)]).toEqual(surface === 'desktop' ? ['1.90', '3.35'] : ['1.00', '3.00'])
    await ui.unmount()
  }
})

describe('a turn that ends before its time', () => {
  const opened = lines.findIndex(l => l.includes('"type":"api-request"')) + 1
  const row = (extra: object) => JSON.stringify({ uuid: 'x1', timestamp: '2030-01-01T00:00:00.000Z', ...extra }) + '\n'
  const lastOf = (text: string, since = 0) => {
    const s = read(text).session
    return stepsAt(s, s.turns.length - 1, [], since).slice(-1)[0] as Step
  }
  const open = lines.slice(0, opened).join('\n') + '\n'

  test('waits for Claude only while the request is open', () => {
    const step = lastOf(open)
    expect([step.type, step.isOver, step.output[0]?.isLive]).toEqual(['request', undefined, true])
  })

  test('says so when you stopped it, when it failed and when its run is gone', () => {
    const stopped = lastOf(open + row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }))
    const failed = lastOf(open + row({ type: 'assistant', isApiErrorMessage: true, message: { id: 'm9', model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit' }] } }))
    const gone = lastOf(open, Infinity)
    expect([stopped, failed, gone].map(x => x.title)).toEqual(['You stopped Claude', 'The request failed', 'Cut short'])
    expect(failed.hint).toBe('You have hit your limit')
    for (const x of [stopped, failed, gone]) expect([x.type, x.isOver, [...x.output, ...x.machine].some(r => r.isLive)]).toEqual(['cut', true, false])
  })

  test('the marker of a stop is no message of yours', () => {
    const s = read(open + row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } })).session
    expect(s.pending.map(x => x.kind)).toEqual(['reminder'])
  })
})

test('a finished turn reads as the last one, and the note lights up when it turns to another block', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'terminal' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  for (let t = 0; t < 4000; t += 100) await ui.advance(100)
  expect(await ui.find({ type: 'Text', text: 'Last wrote (output)', in: 'scene' })).toBeDefined()
  const edge = async () => (await ui.findAll({ type: 'Box', in: 'scene' })).filter(b => b.props.borderStyle).slice(-1)[0]?.props.borderColor
  expect(await edge()).toBe('inactive')
  await ui.press({ key: 'prev' })
  const colors = new Set<unknown>()
  for (let t = 0; t < 12_000; t += 100) { await ui.advance(100); colors.add(await edge()) }
  expect(colors.size > 1).toBe(true)
  for (let t = 0; t < 3000; t += 100) await ui.advance(100)
  expect(await edge()).toBe('inactive')
  await ui.unmount()
})

test('the chart keeps its shape whatever a single turn adds', () => {
  const usual = [900, 1200, 700, 1500, 1100, 800, 1300, 1000, 1200, 900, 1400]
  // One giant turn leaves the scale of the others alone; without it they fill the chart
  expect(roundUp(reachOf([...usual, 430_000]))).toBe(roundUp(reachOf(usual)))
  expect(roundUp(reachOf(usual))).toBe(2000)
  // A few turns, or many big ones, are shown in full
  expect(reachOf([40_000, 500, 600])).toBe(40_000)
  expect(reachOf([...usual, 40_000, 42_000, 39_000])).toBe(42_000)
  for (const n of [0, 1, 99, 101, 999, 1001, 5400, 61_000, 999_999, 2_300_000]) {
    const top = roundUp(n)
    expect(top >= n && [top, top / 2].every(x => figure(x).length <= 5)).toBe(true)
  }
  expect([100, 500, 1000, 2500, 40_000, 500_000, 1e6, 1.5e6].map(figure)).toEqual(['100', '500', '1k', '2.5k', '40k', '500k', '1M', '1.5M'])
})

describe('messages the desktop app holds', () => {
  const at = (t: string) => new Date(2030, 0, 1, 12, 0, Number(t)).getTime()
  const send = (t: string, priority: string, length = 40, id = 'local_a1') => `2030-01-01 12:00:${t} [info] LocalSessions.sendMessage: sessionId=${id}, messageLength=${length}, imageCount=0, toolStates=0, attachmentCount=0, priority=${priority}\n`
  const flush = (t: string) => `2030-01-01 12:00:${t} [info] [LocalSessionManager] flushed held steers (2 steer(s)) for local_a1\n`

  test('one shows from the moment it is sent until it reaches Claude Code', () => {
    const log = readLines([], send('01', '(default)') + send('10', 'next') + send('12', 'next', 9, 'local_other'), 'local_a1')
    expect(log.map(x => [x.canWait, x.at])).toEqual([[false, at('01')], [true, at('10')]])
    expect(sortOut(log, [at('01') + 300]).held.map(x => x.at)).toEqual([at('10')])
    const came = sortOut(readLines(log, flush('20'), 'local_a1'), [at('01') + 300, at('20') + 450])
    expect([came.held.length, came.came.get(at('20') + 450)?.at]).toEqual([0, at('10')])
  })

  test('what arrives with no message sent stands for none', () => {
    const log = readLines([], send('10', '(default)') + send('40', 'next') + flush('50'), 'local_a1')
    const { held, came } = sortOut(log, [at('10') + 100, at('30'), at('50') + 400])
    expect([held.length, [...came].map(([a, x]) => [a, x.at])]).toEqual([0, [[at('50') + 400, at('40')], [at('10') + 100, at('10')]]])
  })

  test('one taken back is gone at once', () => {
    const back = (result: string) => `2030-01-01 12:00:13 [info] LocalSessions.cancelQueuedMessage: sessionId=local_a1, uuid=u-1\n2030-01-01 12:00:13 [info] [LocalSessionManager] cancelQueuedMessage u-1 → ${result}\n`
    const left = (result: string) => sortOut(readLines([], send('10', 'next', 1) + send('12', 'next', 2) + back(result), 'local_a1'), []).held.map(x => x.length)
    expect([left('cancelled'), left('too-late')]).toEqual([[1], [1, 2]])
  })

  test('one taken back unseen does not stand in for the next', () => {
    const log = readLines([], send('10', 'next', 1) + send('30', 'next', 2), 'local_a1')
    const { held, came } = sortOut(log, [at('30') + 200])
    expect([held.length, came.get(at('30') + 200)?.length]).toEqual([0, 2])
  })
})

test('a held message is in the queue while Claude still replies', async ($, on) => {
  const opened = lines.findIndex(l => l.includes('"type":"api-request"')) + 1
  const w = world(on, { [PATH]: lines.slice(0, opened).join('\n') + '\n' })
  Object.assign(w.env, { HOME: '/h', CLAUDE_CODE_HOST_SESSION_ID: 'local_a1' })
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-') + ' ' + [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(':')
  w.files['/h/Library/Logs/Claude/main.log'] = stamp + ' [info] LocalSessions.sendMessage: sessionId=local_a1, messageLength=129, imageCount=1, toolStates=0, attachmentCount=0, priority=next\n'
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  for (let t = 0; t < 3000; t += 100) await ui.advance(100)
  expect(await ui.find({ type: 'Text', text: 'held by the app, 129 characters and an image', in: 'scene' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '1 waiting', in: 'scene' })).toBeDefined()
  await ui.unmount()
})

test('a resumed session shows what its last run left as over, and /resume starts afresh', async ($, on) => {
  const opened = lines.findIndex(l => l.includes('"type":"api-request"')) + 1
  const w = world(on, { [PATH]: lines.slice(0, opened).join('\n') + '\n', '/p/other.jsonl': demo }, [], ['desktop'], 'idle')
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  await ui.advance(200)
  expect(await ui.find({ type: 'Text', text: 'Cut short', in: 'scene' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Claude is responding', in: 'scene' })).toBeUndefined()
  w.at.path = '/p/other.jsonl'
  await w.clock.advance(1000)
  await ui.advance(200)
  expect(await ui.find({ type: 'Text', text: 'Done', in: 'scene' })).toBeDefined()
  await ui.unmount()
})

test('the pane turns gray once nothing is left to do, and only then', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...pane, surface: 'desktop' })
  await ui.resize({ columns: 57, rows: 60, in: 'scene' })
  const isGray = async () => (await ui.find({ type: 'Text', text: 'Claude server', in: 'scene' }))?.props.color === '#8a8a86'
  await ui.advance(500)
  expect(await isGray()).toBe(false)
  for (let t = 0; t < 4000; t += 100) await ui.advance(100)
  expect(await isGray()).toBe(true)
  // A new message wakes it
  w.files[PATH] = demo + JSON.stringify({ type: 'user', uuid: 'n1', timestamp: '2030-01-01T00:00:00.000Z', message: { role: 'user', content: 'go on' } }) + '\n' + (lines.find(l => l.includes('"type":"api-request"')) ?? '').replace(/"id":"[^"]+"/, '"id":"req_new"').replace(/"timestamp":"[^"]+"/, '"timestamp":"2030-01-01T00:00:01.000Z"') + '\n'
  await w.clock.advance(1000)
  for (let t = 0; t < 1000; t += 100) await ui.advance(100)
  expect(await isGray()).toBe(false)
  await ui.unmount()
})

test('a surface with no scene still says what is happening', async ($, on) => {
  const w = world(on, { [PATH]: demo })
  await $.session.start(start)
  await w.clock.settle()
  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...pane, surface })
    expect(await ui.find({ type: 'Text', text: 'Done' })).toBeDefined()
    await ui.unmount()
  }
})
