# Changelog

## 0.14.0 · 2026-12-25

**Changed**

- **Calm view is calmer.** Only the row at work has a color; every other row is plain text. The borders stay thin and gray, and nothing fades or lights up as the turn goes on. The context bar keeps its colors.
- **A block at work breathes in its place** on the desktop app, in both views, instead of a light running through it from left to right. What still runs once Claude is done breathes more slowly.

**Docs**

- New pictures of Calm view, and a new demo that shows both views in the terminal and on the desktop app.

## 0.13.2 · 2026-12-24

First public release.

**Fixes**

- **`/clear` keeps the view you chose.** A session in Dynamic view went back to Calm view after `/clear`, because Claude Code empties what a session keeps.

**Docs**

- New recordings and pictures of the current pane, with Calm view among them.

## 0.13.1 · 2026-12-24

**Fixes**

- **The card on the view button closes as the pointer leaves.** Right after a switch it stays two seconds at most, instead of five, and no other card follows it while the pointer is still there.
- **The card no longer covers the button in a session with no message yet**, where it took the click.

## 0.13.0 · 2026-12-24

**Performance**

- **The pane draws only when something changes**, and nothing at all once Claude is done and nothing runs in the background. Replaying 18 minutes of a real session, Calm view on the desktop app drew 1,409 frames instead of 17,394.
- **The light on a block at work moves by itself** on the desktop app, under the text, with no redraw of the pane.
- **Files are read when Claude does something.** In between, the pane looks once a second while something runs and every 3 seconds at rest, instead of twice a second throughout.
- Past a minute, clocks count in tens of seconds. The terminal's spinner turns more slowly, and blocks fly at 30 frames a second instead of 60.

## 0.12.0 · 2026-12-24

**New**

- **The pane opens in Calm view.** The view with everything in motion is now called **Dynamic view**, and pointing at the button says what the other view does.

## 0.11.3 · 2026-12-24

**Fixes**

- **Blocks land before they go on.** With fast tools, a block could turn back before it reached "Your machine". Where the pane trails, it now leaves out whole rounds and shows the others from start to end.
- **One light runs through a block at work**, not several inside one another.
