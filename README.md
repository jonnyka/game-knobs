# game-knobs

Sliders for the numbers and colours that are already in your browser game's code. Drag one and the running game changes. Press Save and the new value is written into your source file.

![Dragging jump, speed and colour sliders while the game runs](docs/demo.gif)

```
npm install -g game-knobs
cd my-game
knobs
```

To try it without installing, run `npx game-knobs` in your game's folder.

Your game opens with a panel on the right. There is nothing to add to the code. game-knobs reads the source, finds every number, colour and on/off value, and lists them under the names you gave them.

It works with

- Vite projects, version 2 and up (three.js, Phaser, PixiJS, React and so on)
- plain HTML and JavaScript, with modules, import maps or classic script tags
- games that are one single HTML file

It needs Node 22 or newer.

## With a coding agent

Asking an agent for "a bit faster" takes many rounds. With game-knobs the agent picks the values and you set them.

```
knobs find . jump                    search by name, comment, value or game.js:120
knobs board . "Jump feel" 'tuning.js#JUMP:400..1400=jump strength' GRAVITY
knobs wait .                         ends at your next save and prints what changed
```

`skill/SKILL.md` explains this to the agent. For Claude Code, copy it to `.claude/skills/knobs/SKILL.md` in your game.

## Panel

| Control | Job |
|---|---|
| Search | Finds any value by name, comment, value or `file.js:line`. |
| Board menu | Shows a prepared set of values. The pin on a row adds that value to the open board. |
| Scale all | Moves every number on the board by the same share. |
| Hold for old | Shows the values from the source while held. |
| Reload | Reloads the game and keeps the unsaved values. |
| Save | Writes to the source files. Undo puts the last save back. |

F10 hides and shows the panel. Save never commits to git. It refuses a value that changed on disk since the panel read it, and "Keep mine" overrides that.

## When a change shows

| Panel says | Meaning |
|---|---|
| nothing | The new value is in the game. |
| The game has not read this | It shows the next time the game reads it, for example at the next spawn or level. |
| Shows after a reload | The game copies it once while loading. |

- Numbers inside functions need one reload after the first change, or a place on a board. They are live after that.
- If the panel says nothing and nothing moves, press Reload. Some code copies a value once when it builds a thing, and game-knobs cannot see that.
- If the game throws an error within 3 seconds of a change, the panel offers to put the value back.

## Limits

- Next.js, SvelteKit, webpack, Unity, Godot and other engines do not work.
- Number lists longer than 12, minified files and library files are skipped.
- Each game gets its own port from 4510 up. Browser saves belong to the port, so the game does not see saves from your usual dev server.
- Code edits do not reload the game. The panel says the code changed and offers Reload.
- `--lan` opens the game to your home network, for testing on a phone. Anyone on that network can change and save values while it runs.
- The server stops by itself after 3 hours without an open page.

## More commands

```
knobs ls                 running servers
knobs stop .             stop one, or --all
knobs saved .            the last saves, with file and line
knobs projects ~/games   a folder of games, so "knobs pong" works anywhere
knobs --help             everything
```

Boards, unsaved values and the save log live in `~/.cache/knobs/`. Set `KNOBS_HOME` to move them. Nothing is sent anywhere.

## Working on game-knobs

| File | Job |
|---|---|
| `bin.mjs` | Command line. |
| `lib/scan.mjs` | Finds values in a source file and gives each an id such as `src/view.ts#SHAKE.hit`. |
| `lib/transform.mjs` | Makes the served code settable. Files on disk stay as they are. |
| `lib/plugin.mjs` | Vite plugin and the hub between panels and game pages. |
| `lib/static.mjs` | File server for games without Vite. |
| `lib/save.mjs` | Writes values back and keeps the author's number format. |
| `lib/index.mjs` | Search over all values. |
| `lib/store.mjs` | Finds the game, keeps per-game files. |
| `web/` | The panel and the script inside the game page. |

```
npm test                                    scanner, saving, lookup and all kinds of games, no browser
npm run e2e                                 the panel in a headless browser (npx playwright install chromium)
KNOBS_MODULES=<node_modules> npm run e2e    the same with another Vite version
node e2e/boot.mjs <shots dir> <game>...     your own games start without page errors
node e2e/reach.mjs <game>[?query]...        how many values a game reads again
```

MIT license.
