---
name: knobs
description: Put live sliders and colour pickers on the numbers and colours in a running browser game, so the user sets the values by eye and saves them into the source. Use when the user wants to tune a size, speed, colour, light, timing or shake, asks for sliders, or when two guesses at the same value did not land.
---

`knobs` opens a browser game with a panel over its source values. The game needs no changes. It works with Vite and with plain HTML and JavaScript. `<game>` is the game's folder, such as `.`. If the command is missing, install it with `npm install -g github:jonnyka/game-knobs`.

1. Find the values with `knobs find <game> <words>`. Read the code around each hit and pick the 3 to 12 values that control what the user described.
2. Make a board. Give each value a sensible range and a plain note.
   `knobs board . "Jump feel" 'tuning.js#JUMP:400..1400=jump strength' 'tuning.js#GRAVITY:800..4000=pull to the ground'`
3. Start it with `knobs . --no-open`. It prints the address.
4. Tell the user the address, the board name and where to stand in the game. F10 hides the panel.
5. Run `knobs wait .` in the background. It ends when the user presses Save and prints `file:line name old -> new`.
6. Run the game's tests after the save.

Rules
- The user presses Save. Do not press it for them or change their values afterwards.
- "Shows after a reload" means the game copies the value once while loading. The Reload button keeps unsaved values.
- `knobs stop .` ends the server.
