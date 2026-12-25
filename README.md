# cc-turn-visualizer

**Watch every turn of Claude Code travel to Claude and back, live, beside your chat.**

[![CI](https://github.com/bcanozgur/cc-turn-visualizer/actions/workflows/ci.yml/badge.svg)](https://github.com/bcanozgur/cc-turn-visualizer/actions/workflows/ci.yml) [![Claude Code mod](https://img.shields.io/badge/Claude_Code-mod-d97757)](https://code.claude.com/docs/en/plugins/mods/overview) [![Version](https://img.shields.io/badge/version-0.14.0-2c84db)](CHANGELOG.md) [![License: MIT](https://img.shields.io/badge/license-MIT-3fa877)](LICENSE)

You type one prompt, and Claude Code may talk to Claude ten times before it answers. This [mod](https://code.claude.com/docs/en/plugins/mods/overview) shows each of those turns as it happens: what goes to Claude, what comes back, what runs on your machine in between, and what fills your context window.

<img src="docs/demo.gif" alt="A real session in the terminal: Claude fixes a bug and runs the tests while the pane beside the chat shows blocks moving between the Claude server, your machine and the queue, with a caption for each step" width="900">

*A real session in Dynamic view, slowed down a little, with captions added and one wait cut short. The tests are running when a second message is typed: it waits in the queue, then goes up to Claude with the test result on the next turn. The pane opens in a [calmer view](#calm-view-and-dynamic-view), where nothing flies.*

## Install

```text
/plugin marketplace add bcanozgur/cc-turn-visualizer
/plugin install cc-turn-visualizer@cc-turn-visualizer
```

Then restart Claude Code. The pane opens by itself; `/turns` hides it and brings it back. If you close it, it stays closed in later sessions.

Built and tested on Claude Code 2.1.358.

## What you see

### In the terminal

The pane docks beside the transcript.

<img src="docs/terminal.png" alt="The pane docked beside a Claude Code session in the terminal, with a test run on your machine and a message waiting in the queue" width="900">

### In the desktop app

The same pane sits in the side panel, in light and dark.

<img src="docs/desktop.png" alt="The pane as the desktop app lays it out, in the light and the dark theme" width="760">

*Drawn from a real session with the desktop app's layout. Left, Calm view: a tool runs while a background command keeps going. Right, Dynamic view: the conversation is being compacted.*

### Follow one turn

1. **You send a message.** It joins the end of the conversation.
2. **The Claude server reads.** Claude keeps no memory between turns, so it reads the whole conversation again. Most of it comes from cache; the new blocks fly in one by one.
3. **It writes back.** Thinking, text and tool use arrive as blocks, and text streams in as Claude writes it.
4. **Your machine works.** Claude only asks for a tool. The call drops into your machine's box, runs there with a clock, and turns into a tool result.
5. **The next turn starts.** The reply and the results go up together, and the loop goes on until Claude asks for no more tools.

In Dynamic view, the box the turn is in has a thick border: orange while Claude reads and writes, green while a tool runs. A block that changes boxes says where it is going (`↑ to Claude`, `↓ to your machine`), slides in under the title of the next box and glows as it lands.

Every part builds up from the bottom: the newest block is right under the title, and what is done moves down. In Dynamic view, three shades tell what the moment is about:

- **Deep, and slowly breathing:** at work right now.
- **In its own color:** what that work came out of, such as the "Tool use" that asked for the running tool, or the result that announced a script still going.
- **Faint:** everything else.

When the turn is over, the titles in Claude's box turn to "Last read" and "Last wrote": a record of the last turn, nothing at work. In Dynamic view its blocks fade as well. The same goes for a turn you stopped or a request that failed, and the top line says which it was. If nothing runs on its own either, no subagent and no background work, Dynamic view steps back into gray until something starts.

Open an old session with `--resume` or `/resume` and the pane shows where it stood. A turn that was cut off when Claude Code closed says so, and work that ended with that run is not shown as running.

### Watch a compaction

When you run `/compact`, or Claude Code compacts by itself, the pane shows what happens to your conversation:

<img src="docs/compact.gif" alt="A compaction in the terminal: the conversation splits into messages, replies and tool results, folds into one summary, the context bar drains from 37% to 8%, and the summary moves down to your machine" width="440">

*A real compaction, at its own speed: 147k tokens become about 33k.*

1. **Everything goes up once more**, sorted into your messages, Claude's replies and tool results, with a request to sum it all up. If you gave `/compact` a focus, that goes along.
2. **It folds into one summary**, and the context bar drains to what is left. Until then, small pieces fall from the stripe of each block down into the summary, each in the color of its block. Once it is written, the blocks follow, the lowest one first.
3. **The summary comes down to your machine.** With the last messages, which stay word for word, and the project context, which is read again from disk, it takes the place of the old conversation on the next turn.

Point at the summary to read how it begins.

### The pane, part by part

| Part | What it tells you |
| --- | --- |
| **Claude server** | What Claude reads this turn and what it writes, with the token count of each. |
| **Your machine** | The tools running now and the results that go out next. Folds to one line when idle. |
| **Background** | Shell commands, scripts, monitors and subagents that go on by themselves, each with a clock and marked like any work under way. When one ends, its notice moves to the queue. Shown once a session has had any. |
| **Queue** | Messages you sent while Claude was working, and how long they have waited. Folds when empty. |
| **What is inside** | Point at any block to read what it holds, in plain words: `(dispatched #117)` reads "It runs on its own as script #117". Otherwise it follows what is happening now, and in Dynamic view its border lights up in the color of each new block. |
| **New tokens per turn** | What each turn added, against two lines at round figures. A tall bar is a turn that read a lot, or one whose cache had expired. One far above the rest is drawn cut through (`▲` in the terminal), so it does not flatten the others; point at it for its figure. |
| **Context window** | How full it is, split into setup, Claude, tool results and you, with a mark where auto-compact runs. |

The last three keep to the foot of the pane, so they stay put while the boxes open and fold. The list of subagents and the buttons sit right below "What is inside". A terminal with fewer than 46 rows for the pane draws the lower part without its boxes.

Purple is setup, orange is Claude, green is tool results, blue is you: in the context bar, and on the blocks of Dynamic view.

### Calm view and Dynamic view

The pane opens in **Calm view**. The boxes stay as they are, and nothing flies between them:

- **Each box sums up what it holds** in a row or two: "Tool results, 3 from Read, Bash", "Running 2 tools".
- **Only what is at work has a color.** Its row is orange and slowly breathes (in the terminal it has a small spinner). Every other row is plain text.
- **Nothing else lights up or fades.** The borders stay thin and gray, whatever happens inside them.
- **Steps that come and go in a blink are left out.** The pane shows where things stand now.

<img src="docs/calm.png" alt="Calm view in the terminal: a command runs on your machine, a script and a subagent go on in the background, and each box sums up what it holds in a row or two" width="900">

Its boxes keep no empty lines: Claude's grows as soon as more goes in and closes up again after a while.

Press **Dynamic view**, at the right end of the buttons, to see the blocks travel between the boxes, step by step. Where tools come faster than the eye can follow, it leaves out whole rounds and shows the others from start to end. Point at the button to read what the other view does; right after a switch it says what the new one does. It closes as the pointer leaves.

Sessions you open later start with the view you chose last; the ones already open keep theirs.

### Subagents

Each subagent has a context of its own. The list shows how much it used and how little came back to your conversation, and **Watch** follows one live. Only the ones at work are listed; **Show finished** brings up the rest.

A finished one has **Replay**: it plays the whole run, turn by turn, under three lines that say what it was asked, what it did, and how much of what it read reached your conversation. **Speed** goes from half to four times as fast, in any replay. **← Back** returns to your conversation and lets go of all that was read for the page.

<img src="docs/subagents.png" alt="The replay of a finished subagent: what it was asked, 4 turns and 9 tool calls, and 281 of the 32.8k tokens it used given back" width="420">

## Keys

In the terminal, press `ctrl+x tab` to focus the pane. In the desktop app the same actions are buttons.

| Key | Does |
| --- | --- |
| `p` / `n` | Replay the previous or next turn from its start |
| `l` | Back to live |
| `1` to `6` | Watch or replay a subagent |
| `s` | Speed of the replay: 1×, 2×, 4×, 0.5× |
| `b` | Back from a subagent to the main conversation |
| `a` | Show or hide the finished subagents |
| `c` | Switch between Calm view and Dynamic view |

## What is exact and what is not

- **Exact:** where turns begin and end, the tokens per turn (total, cache, output), and which request a mid-turn message went out with.
- **Approximate (`~`):** how one request's tokens split between its new blocks, and any request still waiting for its reply. The split of the context window is estimated the same way.
- **Simplified:** what Claude Code adds to the first request (CLAUDE.md, skills, environment) is one "Project context" block. Steps play in order, so the pane can trail the session by a second or two.
- **Desktop app:** messages you send while Claude is replying (the ones marked "Send now") stay inside the app at first, and it tells no mod about them. On the Mac the queue shows them at once all the same, from the app's own log (see Privacy): when they were sent and how long they are. Their text shows once they go out.
- **What it costs:** the pane draws only when something changes, and nothing at all once Claude is done. In the terminal it added about 2% of one CPU core while a tool ran, 0.5% at rest and 5 to 10% during a burst of quick tools. In the desktop app, on an M-series Mac, the window went from about 10% to 13% while a tool ran. The Dynamic view costs more for as long as blocks fly.
- **Opening the desktop app:** the app starts a session's process some seconds after its window (6 to 15 when we measured), and the pane can only come with it. From there it takes about two seconds, even in a session of 100 MB.
- **Compaction:** the size right after it is Claude Code's own figure plus the tools and system prompt. The next request also reloads things like CLAUDE.md, so it can be larger.
- **Background:** a command started from inside a script shows only once that script has ended, because that is when it is written down.
- **Not there yet:** branches left by `/rewind`, and tools called from inside a REPL script.

## Privacy

Everything is read from files on your machine, and nothing is sent anywhere: Claude Code's own transcripts and, in the desktop app on the Mac, the app's log (`~/Library/Logs/Claude/main.log`). Of the log it uses only the lines that say when a message of this session was sent, handed over or taken back, and how long it is. The mod only watches: it changes no prompt, no reply and no tool call.

The transcript and the log are internal formats and can change between versions. If the log does, the queue goes back to showing held messages late.

## A page of its own

`turns.html` plays a demo session in the browser. To build one from a real session, run this in a clone:

```bash
node build.mjs --latest <project>
```

It lands in `out/`, which git ignores because the page holds the conversation.

## Develop

Load a clone without installing it, and check it:

```bash
claude --plugin-dir .
```

```bash
claude plugin validate --strict . && claude plugin test .
```

| File | Holds |
| --- | --- |
| `hooks/register.tsx` | The pane, the command and the events |
| `hooks/scene.tsx` | The animated scene, for the terminal and the desktop app |
| `hooks/view.ts` | Turns to steps, and every sentence on screen |
| `hooks/held.ts` | Messages the desktop app still holds |
| `hooks/size.ts` | The sizes the pane and its scene share |
| `hooks/source.ts` | Reads the new lines of the transcript files |
| `hooks/parser.js` | Transcript to turns, shared with `turns.html` |

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
