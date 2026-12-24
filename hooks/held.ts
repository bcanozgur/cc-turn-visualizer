import type { EngineInterface } from 'claude-code'

// The desktop app keeps a message you send during a reply to itself until Claude's current block is
// in, and tells no mod about it. Its own log says when one was sent, how long it is and when it was
// handed over, never what it says. This reads those lines, on the Mac only, and nothing else of it

/** A message on its way to Claude Code. canWait: sent during a reply. flushed: when the app let go of it. */
export type Sent = { at: number; length: number; images: number; canWait: boolean; flushed: number }

const LINE = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) \[\w+\] (?:LocalSessions\.sendMessage: sessionId=(local_[\w-]+), messageLength=(\d+), imageCount=(\d+).*priority=(\S+)|\[LocalSessionManager\] flushed held steers \(\d+ steer\(s\)\) for (local_[\w-]+)|LocalSessions\.cancelQueuedMessage: sessionId=(local_[\w-]+), uuid=([\w-]+))/
const TAKEN_BACK = /\] cancelQueuedMessage ([\w-]+) → cancelled/
const TAIL = 512 * 1024 // how far back the first read goes
const CHUNK = 4 * 1024 * 1024

/** Adds what new lines of the log say about one session's messages to those known. */
export function readLines(known: readonly Sent[], text: string, host: string): Sent[] {
  let sent = [...known]
  let asked = ''
  for (const line of text.split('\n')) {
    // Taking one back is asked first and answered next; it can come too late
    if (asked && TAKEN_BACK.exec(line)?.[1] === asked) sent = sent.filter((x, i) => i !== sent.findLastIndex(y => y.canWait && !y.flushed))
    const m = LINE.exec(line)
    if (!m || (m[7] ?? m[11] ?? m[12]) !== host) continue
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number]
    const at = new Date(y, mo - 1, d, h, mi, s).getTime() // the log keeps local time, in whole seconds
    if (m[7]) sent.push({ at, length: Number(m[8]), images: Number(m[9]), canWait: m[10] === 'next', flushed: 0 })
    else if (m[12]) asked = m[13] ?? ''
    else sent = sent.map(x => (x.canWait && !x.flushed ? { ...x, flushed: at } : x))
  }
  return sent.slice(-50)
}

/** Tells the messages that reached Claude Code, by the moment they did, from those still held. */
export function sortOut(sent: readonly Sent[], arrived: readonly number[]): { held: Sent[]; came: Map<number, Sent> } {
  const came = new Map<number, Sent>()
  const held: Sent[] = []
  // From the newest back, as a message taken back before it went out leaves no other trace
  let j = sent.length - 1
  for (let i = arrived.length - 1; i >= 0 && j >= 0; i--) {
    const at = arrived[i] as number
    for (; j >= 0 && (sent[j] as Sent).at > at; j--) if (!came.size) held.unshift(sent[j] as Sent)
    // It comes within a moment of being sent, or of being let go. What fits no message is none of these
    const x = sent[j]
    const isPrompt = !!x && at - x.at < 5000
    const isLetGo = !!x?.canWait && (!x.flushed || Math.abs(at - x.flushed) < 5000)
    if (x && (isPrompt || isLetGo)) came.set(at, sent[j--] as Sent)
  }
  if (!arrived.length) held.push(...sent)
  return { held: held.filter(x => x.canWait), came }
}

let host = ''
let path: string | null | undefined // null: no such log here, as in a terminal
let offset = -1
let carry = ''
let sent: Sent[] = []

// Reads what the log gained; null where there is no such log, as in a terminal
export async function readSent($: EngineInterface): Promise<Sent[] | null> {
  if (path === undefined) {
    host = (await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')) ?? ''
    const file = (await $.env.get('HOME')) + '/Library/Logs/Claude/main.log'
    path = host && (await $.fs.exists(file)) ? file : null
  }
  if (path === null) return null
  const { size } = await $.fs.stat(path)
  if (offset < 0 || size < offset) { // the first read, or the app began a new file
    offset = offset < 0 ? Math.max(0, size - TAIL) : 0
    carry = ''
  }
  while (offset < size) {
    const length = Math.min(CHUNK, size - offset)
    const text = carry + (await $.fs.read(path, { offset, length }))
    offset += length
    const cut = text.lastIndexOf('\n') + 1
    sent = readLines(sent, text.slice(0, cut), host)
    carry = text.slice(cut)
  }
  return sent
}
