// Claude Code transcript (JSONL) -> turn model. The mod reads it live, turns.html in one go.
// A turn is one request to the model and its response, as the Agent SDK docs define it.

const CHARS_PER_TOKEN = 3.2 // only to split one request into blocks; totals come from usage
const UNUSED = /^\{"type":"(?:api-request-blob|api-request-route|data-flow-records|file-history-[a-z]+|atis-latch|repl-mode|last-prompt|tools-used|call-started|session-owner|agent-name|mode|permission-mode|host-row)"/

const ms = s => (s ? Date.parse(s) : NaN)
const str = v => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v))

function blockText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return str(content)
  return content.map(b => (typeof b === 'string' ? b : b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : str(b))).join('\n')
}
const renderedText = r => (Array.isArray(r) ? r.map(x => blockText(x.content)).join('\n') : '')

// The end of a path names the file; its start is the same for every file of the project
export const shortPath = p => (/^(\/|[A-Za-z]:\\)/.test(p) ? p.split(/[\\/]/).slice(-2).join('/') : p)

// mcp__server__tool names the tool last
export const toolName = n => String(n || '').replace(/^mcp__.+?__(?=[^_])/, '')

function toolSummary(input, name) {
  const i = input || {}
  const v = i.command || (i.file_path && shortPath(String(i.file_path))) || i.pattern || i.query || i.url || i.description || i.skill || i.prompt || i.code
  if (v) return String(v).slice(0, 400).replace(/\s+/g, ' ').trim()
  if (name === 'Poll') return 'waits for what is still running'
  const show = x => (Array.isArray(x) ? x.length + (x.length === 1 ? ' item' : ' items') : x && typeof x === 'object' ? '{…}' : String(x))
  return Object.entries(i).slice(0, 3).map(([k, x]) => k + ': ' + show(x)).join(', ').slice(0, 400).replace(/\s+/g, ' ')
}

// Work in the background goes by its description, where it has one
const aboutOf = (input, name) => plain(String((input && input.description) || toolSummary(input, name))).slice(0, 200)

const HIDDEN = /<(system|system-reminder|tools-used-before-summary)>[\s\S]*?<\/\1>/g // said to Claude alone
const TAG = /<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/g
const PATHS = /(^|[\s"'(`])\/(?:[\w.@+-]+\/){2,}([\w.@+-]+\/[\w.@+-]+)/g
const plain = s => s.replace(HIDDEN, ' ').replace(TAG, ' ').replace(/(?:\x1b|\^\[)\[[\d;]*m/g, '').replace(PATHS, '$1$2').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()

// What a tool result says to a reader, and in two or three words. Some tools answer in shorthand
// that only Claude can read: "(dispatched #12)", or events in tags. scripts: what each one is for
export function readable(body, call, scripts) {
  const text = body.slice(0, 20000)
  const started = /^\s*\(dispatched #(\d+)\)\s*$/.exec(text)
  if (started) {
    scripts.set(started[1], call)
    return { about: 'started script #' + started[1], said: 'It runs on its own as script #' + started[1] + '. What it prints comes back through Poll.' }
  }
  const script = id => 'Script #' + id + (scripts.get(id) ? ' “' + scripts.get(id).slice(0, 60) + '”' : '')
  const events = [...text.matchAll(/<event ([^>]*)>([\s\S]*?)(?:<\/event>|$)/g)].map(([, attrs, inner]) => {
    const get = k => (new RegExp('\\b' + k + '="([^"]*)"').exec(attrs) || [])[1]
    const [kind, id, words] = [get('kind') || 'event', get('eval'), plain(inner)]
    if (kind === 'repl-eval' && id) {
      if (/<error>/.test(inner)) return { about: 'script #' + id + ' failed', said: script(id) + ' failed: ' + words }
      return words ? { about: 'output of script #' + id, said: script(id) + ' printed: ' + words } : { about: 'script #' + id + ' done', said: script(id) + ' finished and printed nothing.' }
    }
    if (kind === 'repl-status') {
      const ids = [...new Set([...inner.matchAll(/#(\d+)/g)].map(m => m[1]))]
      return { isWait: true, about: 'still running', said: ids.length === 1 ? script(ids[0]) + ' is still running. Nothing new yet.' : 'Scripts are still running. Nothing new yet.' }
    }
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(inner)
    return { about: kind.replace(/[-_]/g, ' '), said: summary ? plain(summary[1]) : words }
  })
  if (events.length) {
    const told = events.some(e => !e.isWait) ? events.filter(e => !e.isWait) : events.slice(0, 1)
    return { about: told[0].about + (told.length > 1 ? ' and ' + (told.length - 1) + ' more' : ''), said: told.map(e => e.said).join('\n') }
  }
  if (/^\s*(?:Command (?:is )?(?:running|was)[^\n]*background|Async agent launched)/.test(text)) return { about: 'runs in the background', said: 'It goes on by itself in the background. A notice tells Claude when it ends.' }
  const cut = /<persisted-output>\s*Output too large \(([^)]*)\)[\s\S]*?(?:Preview[^\n]*:\n|$)/.exec(text)
  if (cut) return { about: 'too long, cut', said: 'Too long to send whole (' + cut[1] + '), so Claude gets its start: ' + plain(text.slice(cut.index + cut[0].length)) }
  const found = [...text.matchAll(/"type":"tool_reference","tool_name":"([^"]+)"/g)].map(m => toolName(m[1]))
  if (found.length) return { about: found.length + (found.length === 1 ? ' tool' : ' tools') + ' found', said: 'Claude can use these now: ' + found.join(', ') }
  const words = plain(text)
  if (/^\(no pending events\)/.test(words)) return { about: 'nothing new', said: 'Nothing came in while it waited.' }
  if (!words || /^\([\w ]*completed with no output\)$/.test(words)) return { about: 'no output', said: 'It ran and printed nothing.' }
  if (words.startsWith('[image]')) return { about: 'an image', said: ('An image. ' + words.replace(/\[image\]|\[Image: source: [^\]]*\]/g, '').trim()).trim() }
  return { about: '', said: words }
}

// On a continued message thread only the new messages are uploaded; the API adds the history.
const isThread = req => !!(req && req.thread && req.thread.type === 'continue')

// Splits the system blocks into the shared (globally cached) part and this session's own.
function shapeText(shape, req) {
  const sys = shape.system || []
  const g = (req.cacheControl || []).find(c => c.value && c.value.scope === 'global' && c.path[0] === 'system')
  const cut = g ? g.path[1] + 1 : sys.length
  const shared = sys.slice(0, cut).map(s => s.text).join('\n\n')
  return { shared, sharedChars: JSON.stringify(shape.tools || []).length + shared.length, own: sys.slice(cut).map(s => s.text).join('\n\n') }
}

export function createReader({ sidechain = false, keepText = Infinity } = {}) {
  const session = { title: '', model: '', version: '', exact: false, skipped: 0, segs: [], turns: [], prompts: [], events: [], pending: [], queue: [], sent: [], jobs: [] }
  const shapes = new Map()
  const byReq = new Map()
  const byMsg = new Map()
  const tools = new Map()
  const reports = new Map() // tool_use id -> background notification
  const scripts = new Map() // script number -> what it is for
  const recent = new Map() // the last messages by uuid: a compaction names the ones it keeps
  let kept = []
  const ended = new Set()
  const inner = new Map() // calls made inside a script: id -> its tool, and what it is about
  let chain = [] // the blocks the model sees since the last reset, in order
  let epoch = 0
  let reset = true
  let compact = null
  let cur = null
  let settled = 0

  const makeSeg = (kind, label, body, extra) => {
    const seg = Object.assign({ id: session.segs.length, kind, label, text: body.slice(0, keepText), chars: body.length, tokens: 0, est: true }, extra)
    session.segs.push(seg)
    return seg
  }
  const addSeg = (...args) => {
    const seg = makeSeg(...args)
    session.pending.push(seg)
    return seg
  }
  const extend = (seg, body) => {
    const gap = seg.chars ? '\n\n' : ''
    if (seg.text.length < keepText) seg.text = (seg.text + gap + body).slice(0, keepText)
    seg.chars += gap.length + body.length
  }
  // What Claude Code adds to the first request is one "project context" block, later ones reminders.
  const addNote = (name, body) => {
    const kind = reset ? 'context' : 'reminder'
    const seg = session.pending.find(s => s.kind === kind) || addSeg(kind, kind === 'context' ? 'Project context' : 'System reminder', '', { parts: [] })
    seg.parts.push({ name, chars: body.length })
    extend(seg, body)
  }

  function openTurn(req, t) {
    if (cur && !cur.blocks.length && !cur.usage) { // sent again before any response
      cur.retries++
      cur.cut = null
      cur.fresh = cur.fresh.concat(session.pending)
      chain.push(...session.pending)
      session.pending = []
      if (req) { byReq.set(req.id, cur); cur.t = t; cur.thread = isThread(req) }
      if (cur.prompt) { // a new prompt may have joined: settle groups it again
        const group = session.prompts[session.prompts.length - 1]
        if (cur.opens) session.prompts.pop()
        else group.turns.pop()
        cur.prompt = 0
      }
      return cur
    }
    if (reset) {
      const shape = req && shapes.get(req.shapeHash)
      const body = shape ? shapeText(shape, req) : null
      const seg = makeSeg('system', 'Tools + system prompt', body ? body.shared : '(This transcript has no request records.)', { toolNames: shape ? (shape.tools || []).map(x => x.name || x.type) : [] })
      seg.chars = body ? body.sharedChars : 0
      if (body && body.own) addNote('system prompt (this session)', body.own)
      const isContext = s => s.kind === 'context'
      session.pending = [seg, ...session.pending.filter(isContext), ...session.pending.filter(s => !isContext(s))]
      chain = []
      epoch++
    }
    const ttl = ((req && req.cacheControl) || []).map(c => c.value && c.value.ttl).filter(Boolean).pop() || null
    cur = { n: session.turns.length + 1, reqId: req ? req.id : null, t, model: req && req.params ? req.params.model : '', ttl, thread: isThread(req), reset, compact, epoch, chain, from: chain.length, fresh: session.pending, blocks: [], tools: [], hooks: [], usage: null, stop: null, cut: null, retries: 0, reply: null, compacts: [] }
    chain.push(...session.pending)
    session.turns.push(cur)
    if (req) byReq.set(req.id, cur)
    session.pending = []
    reset = false
    compact = null
    return cur
  }

  function onAttachment(d, t) {
    const a = d.attachment || {}
    const body = renderedText(d.rendered)
    if (a.type === 'queued_command') {
      const said = blockText(a.prompt)
      if (a.humanTurn || (a.origin && a.origin.kind === 'human')) addSeg('steer', 'Mid-turn message', body || said, { said, queuedAt: ms(a.timestamp) || t })
      else notify(body || said, said, t)
      return
    }
    if (a.hookEvent && cur) cur.hooks.push({ event: a.hookEvent, name: a.hookName, toolUseId: a.toolUseID })
    if (body) addNote(a.hookName || a.type, body)
  }

  function notify(body, said, t) {
    onNews(body, t)
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(body)
    const seg = addSeg('notification', 'Notification', body, { said: plain(summary ? summary[1] : said).slice(0, 600) })
    const of = /<tool-use-id>([^<]+)</.exec(body)
    if (of) reports.set(of[1], seg)
  }

  // Work that outlives the call that started it: a shell command, a subagent, a monitor, a script.
  // Its end arrives on its own, first of all in the queue
  function begin(id, kind, name, t, toolUseId) {
    if (!id) return
    // What a script starts is written down when the script ends, which can be after that work has
    if (ended.has(id) && kind !== 'script') return
    session.jobs = session.jobs.filter(j => j.id !== id) // script numbers start over with each run of Claude Code
    session.jobs.push({ id, kind, name: String(name || '').slice(0, 200), start: t, end: null, toolUseId })
  }
  function finish(id, t) {
    ended.add(id)
    const job = session.jobs.find(j => j.id === id && !j.end)
    if (job) job.end = t
  }
  function onJob(d, t, toolUseId) {
    const r = d.toolUseResult
    if (!r || typeof r !== 'object') return
    const call = tools.get(toolUseId) || inner.get(toolUseId)
    const about = call && call.about
    if (r.backgroundTaskId) begin(r.backgroundTaskId, 'command', about, t, toolUseId)
    else if (r.isAsync && r.agentId) begin(r.agentId, 'agent', r.description || about, t, toolUseId)
    else if (r.resumedAgentId) {
      const before = session.jobs.find(j => j.id === r.resumedAgentId)
      ended.delete(r.resumedAgentId)
      begin(r.resumedAgentId, 'agent', before ? before.name : about, t, toolUseId)
    } else if (r.taskId && call && call.name === 'Monitor') begin(r.taskId, 'monitor', about, t, toolUseId)
    else if (r.task_id && call && call.name === 'TaskStop') finish(r.task_id, t)
  }
  // <status> tells an end from a monitor's running commentary
  function onNews(text, t) {
    if (/<status>/.test(text)) for (const [, id] of text.matchAll(/<task-id>([^<]+)<\/task-id>/g)) finish(id, t)
    for (const [, id] of text.matchAll(/<event [^>]*?kind="repl-eval"[^>]*? eval="(\d+)"/g)) finish('#' + id, t)
  }

  function remember(d, who, body, text) {
    if (!d.uuid || !body) return
    recent.set(d.uuid, { who, chars: body.length, text: String(text).slice(0, 160).replace(/\s+/g, ' ').trim() })
    if (recent.size > 200) recent.delete(recent.keys().next().value)
  }

  // The conversation so far gives way to a summary, which the next row holds
  function onCompact(d, t) {
    const c = d.compactMetadata || {}
    session.pending = []
    reset = true
    compact = c
    kept = ((c.preservedMessages && c.preservedMessages.uuids) || []).map(id => recent.get(id)).filter(Boolean)
    if (cur) cur.compacts.push({ at: t, trigger: c.trigger || 'manual', before: c.preTokens || 0, after: c.postTokens || 0, took: c.durationMs || 0, focus: '' })
  }

  function onSummary(d, c) {
    const body = blockText(c)
    const words = plain(body)
    const start = words.indexOf('Summary:')
    addSeg('summary', 'Compaction summary', body + (d.modelOnlyText ? '\n\n' + d.modelOnlyText : ''), { said: (start < 0 ? words : words.slice(start + 8)).trim().slice(0, 600), of: cur ? cur.n + '.' + (cur.compacts.length - 1) : '' })
    for (const [who, label] of [['you', 'Last messages'], ['claude', 'Last replies'], ['tool', 'Last tool results']]) {
      const own = kept.filter(k => k.who === who)
      if (own.length) addSeg('kept', label, own.map(k => k.text).join('\n\n'), { who, said: own.map(k => '“' + k.text + '”').join(' ') }).chars = own.reduce((n, k) => n + k.chars, 0)
    }
    kept = []
  }

  // A slash command. One that Claude Code answers itself leaves its output next, and is no message
  function onCommand(body, t) {
    const name = ((/<command-name>\/?([^<]*)</.exec(body) || [])[1] || '').trim()
    const args = ((/<command-args>([\s\S]*?)<\/command-args>/.exec(body) || [])[1] || '').trim()
    if (name === 'clear') return void addNote('command', body)
    if (name === 'compact') {
      const last = cur && cur.compacts[cur.compacts.length - 1]
      if (last) last.focus = args
      return void addNote('command', body)
    }
    addSeg('prompt', 'Prompt', body, { said: ('/' + name + ' ' + args).trim(), at: t, isCommand: true })
  }

  // A turn that ends before its time: you stopped it, or the request failed
  function cut(by, text, t) {
    if (cur && (!cur.usage || !cur.stop || cur.stop === 'tool_use')) cur.cut = { t, by, text }
  }

  function onUser(d, t) {
    const c = d.message && d.message.content
    if (d.isCompactSummary) return onSummary(d, c)
    if (d.isVirtual) for (const b of Array.isArray(c) ? c : []) if (b.type === 'tool_result') onJob(d, t, b.tool_use_id)
    if (d.isVirtual || d.isVisibleInTranscriptOnly) return
    const texts = []
    for (const b of Array.isArray(c) ? c : [{ type: 'text', text: str(c) }]) {
      if (b.type !== 'tool_result') { texts.push(b); continue }
      const tool = tools.get(b.tool_use_id)
      const answer = blockText(b.content)
      const { about, said } = readable(answer, tool ? tool.summary : '', scripts)
      onJob(d, t, b.tool_use_id)
      if (about.startsWith('started script #')) begin(about.slice(15), 'script', tool && tool.summary, t, b.tool_use_id)
      else if (tool && tool.name === 'Poll') onNews(answer, t)
      const seg = addSeg('tool_result', (tool ? tool.name : 'Tool') + ' result', answer, { toolUseId: b.tool_use_id, isError: !!b.is_error, about, said: said.slice(0, 600) })
      if (tool) { tool.end = t; tool.isError = !!b.is_error; tool.result = seg }
    }
    if (!texts.length) {
      const results = session.pending.filter(s => s.kind === 'tool_result').slice(-(Array.isArray(c) ? c.length : 0))
      return remember(d, 'tool', blockText(c), results.map(s => s.said).join(' '))
    }
    const body = blockText(texts)
    const origin = d.origin && d.origin.kind
    if (/^\s*<command-(?:name|message)>/.test(body)) return onCommand(body, t)
    if (/^\s*<local-command-/.test(body)) {
      const i = session.pending.findIndex(s => s.isCommand)
      if (i >= 0) addNote('command', session.pending.splice(i, 1)[0].text)
      return void addNote('command output', body)
    }
    if (/^\[Request interrupted by user[^\]]*\]$/.test(body.trim())) {
      cut('you', '', t)
      return void addNote('interrupted', body)
    }
    remember(d, 'you', body, body)
    if (d.isMeta) addNote('meta', body)
    else if (origin && origin !== 'human') notify(body, body, t)
    else addSeg('prompt', sidechain ? 'Task' : 'Prompt', body, { said: body, at: t })
  }

  function onAssistant(d, t) {
    const m = d.message || {}
    if (d.isVirtual) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === 'tool_use') inner.set(b.id, { name: toolName(b.name), about: aboutOf(b.input, b.name) })
    if (d.isApiErrorMessage) cut('error', blockText(m.content), t)
    if (d.isVirtual || !m.id || m.model === '<synthetic>') return
    let turn = byMsg.get(m.id)
    if (!turn) {
      turn = byReq.get(d.requestRef && (typeof d.requestRef === 'string' ? d.requestRef : d.requestRef.id))
      if (!turn || turn.msgId) turn = cur && !cur.msgId ? cur : openTurn(null, t)
      turn.msgId = m.id
      turn.model = m.model || turn.model
      byMsg.set(m.id, turn)
      turn.reply = makeSeg('reply', 'Reply ' + turn.n, '', { est: false })
      session.pending.unshift(turn.reply)
    }
    const spoken = (Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'text' || b.type === 'tool_use')
    remember(d, 'claude', blockText(spoken), spoken.map(b => (b.type === 'text' ? b.text : 'asks for ' + toolName(b.name))).join(' '))
    for (const b of Array.isArray(m.content) ? m.content : []) {
      const isTool = b.type === 'tool_use'
      const text = isTool ? JSON.stringify(b.input ?? {}) : b.text || b.thinking || ''
      const name = b.name && toolName(b.name)
      turn.blocks.push({ type: b.type, t, name, input: keepText === Infinity ? b.input : undefined, text: text.slice(0, keepText), id: b.id, summary: isTool ? toolSummary(b.input, name) : text.slice(0, 400).replace(/\s+/g, ' ').trim() })
      extend(turn.reply, isTool ? 'tool_use ' + b.name + '\n' + JSON.stringify(b.input, null, 2) : b.type === 'thinking' ? 'thinking\n' + (b.thinking || '(not saved in the transcript)') : text)
      if (isTool) {
        const tool = { id: b.id, name, summary: toolSummary(b.input, name), about: aboutOf(b.input, name), start: t, end: null, result: null, isError: false }
        tools.set(b.id, tool)
        turn.tools.push(tool)
      }
    }
    if (m.usage) turn.usage = m.usage
    if (m.stop_reason) turn.stop = m.stop_reason
  }

  // What waits for Claude: your messages, and notices from background work. A desktop session
  // records that a message waits, but its text only once it leaves
  function onQueue(d, t) {
    const text = d.content || ''
    if (d.operation === 'enqueue') onNews(text, t)
    if (d.operation === 'enqueue') {
      session.queue.push({ at: t, text: text.slice(0, keepText) })
      if (!text.startsWith('<')) session.sent = [...session.sent.slice(-49), t]
    }
    else if (d.operation === 'dequeue') session.queue.shift()
    else if (d.operation === 'remove') {
      const cut = text.slice(0, keepText)
      const i = session.queue.findIndex(q => q.text === cut)
      session.queue.splice(i < 0 ? Math.max(0, session.queue.findIndex(q => !q.text)) : i, 1)
    } else session.queue = [] // taken back into the prompt
  }

  function push(d) {
    if (d.version) session.version = d.version
    if (d.isSidechain && !sidechain) return
    const t = ms(d.timestamp)
    switch (d.type) {
      case 'custom-title': session.title = d.customTitle || session.title; break
      case 'ai-title': session.title = session.title || d.aiTitle; break
      case 'queue-operation': onQueue(d, t); break
      case 'api-request-shape': shapes.set(d.shapeHash, d.shape); break
      case 'api-request': session.exact = true; openTurn(d, t); break
      case 'system':
        if (d.subtype === 'compact_boundary') onCompact(d, t)
        break
      case 'attachment': onAttachment(d, t); break
      case 'user': onUser(d, t); break
      case 'assistant': onAssistant(d, t); break
    }
  }

  // Called after new rows: shares out the tokens and groups turns under their prompt.
  function settle() {
    for (let i = settled; i < session.turns.length; i++) {
      const x = session.turns[i]
      const prev = session.turns[i - 1] || null
      sizeTurn(x, prev)
      if (x.prompt) continue
      const own = x.fresh.find(s => s.kind === 'prompt')
      x.opens = !prev || !!own || (!!prev.stop && prev.stop !== 'tool_use')
      if (x.opens) session.prompts.push({ n: session.prompts.length + 1, lead: own || x.fresh.find(s => s.kind === 'notification' || s.kind === 'summary') || null, turns: [] })
      const group = session.prompts[session.prompts.length - 1]
      group.turns.push(x.n)
      x.prompt = group.n
    }
    settled = Math.max(0, session.turns.length - 2)
    const last = session.turns[session.turns.length - 1]
    // Blocks not sent yet: estimated until the next usage arrives
    for (const s of session.pending) s.tokens = last && s === last.reply ? last.out : guess(s)
    session.model = last ? last.model : ''
    return session
  }

  return {
    session,
    push,
    settle,
    feed(text) {
      for (const line of text.split('\n')) {
        if (!line.trim() || UNUSED.test(line)) continue
        let row
        try { row = JSON.parse(line) } catch { session.skipped++; continue }
        push(row)
      }
    },
    // What a subagent handed back: a notification, or its tool result
    reportOf: id => reports.get(id) || (tools.get(id) && tools.get(id).result) || null,
  }
}

const guess = s => Math.max(1, Math.round(s.chars / CHARS_PER_TOKEN))

function spread(segs, total) {
  const sum = segs.reduce((a, s) => a + Math.max(1, s.chars), 0)
  let left = total
  segs.forEach((s, i) => {
    s.tokens = i === segs.length - 1 ? left : Math.round((total * Math.max(1, s.chars)) / sum)
    left -= s.tokens
  })
}

function sizeTurn(x, prev) {
  const base = x.reset ? null : prev
  const u = x.usage
  const reply = base ? x.fresh.find(s => s === base.reply) : null
  const rest = x.fresh.filter(s => s !== reply)
  const idle = prev ? x.t - lastTime(prev) : 0
  const isExpired = idle > (x.ttl === '1h' ? 36e5 : 3e5)
  if (reply) reply.tokens = base.out
  x.isOpen = !u
  if (!u) { // waiting for the response: estimated from the previous request
    for (const s of rest) s.tokens = guess(s)
    const fresh = x.fresh.reduce((a, s) => a + s.tokens, 0)
    const sys = x.chain[0]
    x.total = (base ? base.total : 0) + fresh
    x.read = base && !isExpired ? base.total : sys && sys.kind === 'system' ? sys.tokens : 0
    x.write = x.total - x.read
    x.input = x.out = 0
  } else {
    x.read = u.cache_read_input_tokens || 0
    x.write = u.cache_creation_input_tokens || 0
    x.input = u.input_tokens || 0
    x.out = u.output_tokens || 0
    x.total = x.read + x.write + x.input
    if (!base) {
      const sys = x.fresh.find(s => s.kind === 'system')
      const others = x.fresh.filter(s => s !== sys)
      const g = sys ? sys.chars / CHARS_PER_TOKEN : 0
      const isAnchored = sys && x.read > 0 && x.read < x.total && (!g || (g > x.read * 0.3 && g < x.read * 3))
      if (isAnchored) { sys.tokens = x.read; sys.est = false; spread(others, x.total - x.read) }
      else spread(x.fresh, x.total)
    } else {
      const room = x.total - base.total - (reply ? reply.tokens : 0)
      if (room >= rest.length && rest.length) {
        spread(rest, room)
        if (rest.length === 1) rest[0].est = false
      } else if (!rest.length && reply && x.total > base.total) reply.tokens = x.total - base.total
      else for (const s of rest) s.tokens = guess(s)
    }
  }
  x.whole = !!base && Math.abs(x.read - base.total) <= 8 // the whole previous request came from cache
  x.cold = base && x.read < base.total * 0.95 ? { idle, ttl: x.ttl, reason: base.model !== x.model ? 'model' : isExpired ? 'ttl' : 'prefix' } : null
}

// The blocks the model sees this turn, and how much of each came from cache.
// The cache is one unbroken prefix, so its edge in usage is carried over to the blocks.
export function packetOf(x) {
  const all = x.chain.slice(0, x.from + x.fresh.length)
  if (x.whole) return all.map((seg, i) => ({ seg, hit: i < x.from ? 1 : 0 }))
  const sum = all.reduce((a, s) => a + s.tokens, 0) || 1
  const edge = (x.read / (x.total || 1)) * sum
  let at = 0
  return all.map(seg => {
    const hit = seg.tokens ? (edge - at) / seg.tokens : at < edge ? 1 : 0
    at += seg.tokens
    return { seg, hit: hit > 0.97 ? 1 : hit < 0.03 ? 0 : hit }
  })
}

export function lastTime(x) {
  return Math.max(x.t || 0, ...x.blocks.map(b => b.t || 0), ...x.tools.map(k => k.end || 0))
}

// The events of one turn in order. later: the blocks of the next request, or those not sent yet.
export function turnEvents(x, later) {
  const ev = []
  if (x.opens) ev.push({ type: 'prompt', turn: x, t: x.t })
  ev.push({ type: 'request', turn: x, t: x.t })
  const phase = x.blocks.map((block, i) => ({ type: 'block', turn: x, block, of: i, t: block.t }))
  const done = Math.max(x.t, ...x.blocks.map(b => b.t))
  if (x.usage && (x.stop || !x.cut)) phase.push({ type: 'stop', turn: x, t: done })
  for (const tool of x.tools) {
    phase.push({ type: 'tool_start', turn: x, tool, of: tool.id, t: Math.max(done, tool.start) })
    if (tool.end) phase.push({ type: 'tool_end', turn: x, tool, of: tool.id, t: Math.max(done, tool.end) })
  }
  for (const seg of later) if (seg.kind === 'steer') phase.push({ type: 'steer', turn: x, seg, of: seg.id, t: Math.max(x.t, seg.queuedAt || x.t) })
  if (x.cut) phase.push({ type: 'cut', turn: x, t: Math.max(lastTime(x), x.cut.t) })
  const sorted = phase.map((e, k) => [e, k]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map(([e]) => e)
  return ev.concat(sorted)
}

// Reads a finished transcript in one go (turns.html).
export function parse(text) {
  const reader = createReader()
  reader.feed(text)
  const s = reader.settle()
  if (s.turns.length && !s.turns[s.turns.length - 1].usage) s.turns.pop()
  s.turns.forEach((x, i) => {
    x.old = x.chain.slice(0, x.from)
    x.packet = packetOf(x)
    const next = s.turns[i + 1]
    s.events.push(...turnEvents(x, next ? next.fresh : s.pending))
  })
  s.events.forEach((e, i) => { e.i = i })
  return s
}
