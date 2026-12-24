# Contributing

Thanks for helping. The pane reads Claude Code's transcripts, an internal format that can change between versions, so reports from sessions it has not seen are the most useful thing you can send.

## Reporting a bug

[Open an issue](https://github.com/bcanozgur/cc-turn-visualizer/issues/new?template=bug_report.md) with:

- `claude --version`, the plugin version (`claude plugin list`), your OS, and your terminal or the desktop app;
- which view was on, Calm or Dynamic, and what Claude was doing at that moment;
- a screenshot of the pane, or a short recording if something moves wrongly.

The pane shows parts of your conversation, so look at a screenshot before you post it. Never attach a transcript or a page from `out/`: they hold the whole conversation.

## Setting up

Built and tested on Claude Code 2.1.358.

```bash
git clone https://github.com/bcanozgur/cc-turn-visualizer
cd cc-turn-visualizer
claude --plugin-dir .   # a session with your working copy loaded
```

The README says [which file holds what](README.md#develop).

## Before you open a pull request

```bash
claude plugin validate --strict .
claude plugin test .
```

Both run in CI on Linux, macOS and Windows.

- **Add a test** for a behavior you change. `tests/turns.test.tsx` drives the mod through a mocked engine (`world(on, …)`), on the terminal and the desktop app alike, so most changes need no live session.
- **Try it on both surfaces.** The terminal draws in whole cells and the desktop app in parts of one. What looks right on one can be off on the other.
- **Look at both views.** Calm view is the default and stays calm: nothing flies there. New motion belongs in Dynamic view.
- **Draw only what changes.** Every redraw makes Claude Code paint the whole pane, and that is nearly all the pane costs. `dueIn` in `hooks/scene.tsx` says when the next one is due, and a test counts the frames.
- **Only watch.** The mod changes no prompt, no reply and no tool call, and sends nothing anywhere. If a feature needs either, open an issue first.
- **Rebuild the page** with `node build.mjs` if you change `hooks/parser.js` or anything in `src/`. It writes `turns.html`.
- **Keep the README honest**, and add a line to the top of `CHANGELOG.md`.

## Where to start

The README lists what is [not there yet](README.md#what-is-exact-and-what-is-not): branches left by `/rewind`, and tools called from inside a REPL script. Reports from Linux and Windows help as well: the tests run there, but the pane itself has only been looked at on a Mac.

## License

By contributing you agree that your work is released under the [MIT License](LICENSE).
