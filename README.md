# Deadlock Replay Viewer

Watch Deadlock `.dem` replays in 3D, in your browser: **[open the viewer](https://nodirbek298.github.io/deadlock-replay-viewer/)** and drop a replay on the page. Nothing is uploaded.

Replays you download in game are in `<Steam>/steamapps/common/Deadlock/game/citadel/replays/`.

> Unofficial fan project, not affiliated with Valve. Deadlock is a trademark of Valve Corporation.

## Features

- Follow any hero over the shoulder as recorded, or fly around with a free camera
- The game's map, heroes and movement animations, with shots, abilities, souls and damage
- Items, cooldowns, kill feed, damage breakdown and minimap
- Timeline with event markers, loops and 0.25× to 16× speed

Demos contain no playable audio, so sound is synthesized unless you attach your own recording under Review.

The viewer plays the game's particle systems. Ripples bend the scene and apply box blur when the effect specifies a radius. With [solid refraction](https://s2v.app/SchemaExplorer/deadlock/particles/CBaseRendererSource2), particle opacity controls how far the background shifts while the refracted image stays opaque. Beams light nearby surfaces along a straight line with the average opacity of their particles. Spotlights use the recorded direction and the particle system's cone angles. If either angle is omitted, the viewer uses [Deadlock's defaults](https://s2v.app/SchemaExplorer/deadlock/particles/C_OP_RenderStandardLight) of 45° for the inner cone and 60° for the outer cone.

Storm Cloud's casts and ground strikes use the recorded endpoints and [lightning settings](https://s2v.app/SchemaExplorer/deadlock/particles/C_OP_LightningSnapshotGenerator). The viewer generates the branches from a repeatable seed, so their paths stay the same on rewind but can differ from the game.

The viewer approximates Rem's light falloff. It skips blur without a specified radius.

Large replays can start while the viewer reads the rest of the file. You can seek, step or mark a loop ahead of the loaded section. The picture catches up when that part is ready. If the rest cannot be read, the timeline shrinks to the playable section and the match is labeled **Incomplete file**.

## Controls

| Input | Action |
| --- | --- |
| Click a portrait | Follow that hero |
| Hover, focus or tap an item | Inspect base stats, passive and active effects, components and the latest purchase or sale. Quick Buy shows the remaining price and queued items. |
| Scroll over an item, swipe inside its card or use ↑ / ↓ or Page Up / Page Down with the item focused | Read longer cards without seeking |
| `Esc` with an item card open | Close the card and keep following the hero |
| `[` / `]`, `T` | Previous / next teammate, switch team |
| `C`, `Esc` | Shoulder or orbit camera, whole map |
| Drag | Orbit |
| Scroll | Zoom, in either camera |
| Right-drag | Pan while no hero is followed |
| `Space`, `←` / `→`, `,` / `.` | Play or pause, seek 5 seconds, step one tick |
| `I` / `O`, `L` | Set loop start / end, clear the loop |
| `M`, `H` | Expand the map, hide the HUD |

A green line under an equipped item means the replay shows its effect on a hero. The card lists the affected heroes, recorded stacks and time remaining when available. Use counts start at the most recent purchase. The timer beside the receipt shows the separate item cooldown.

Item stats and base cooldowns come from the bundled game version. The viewer only marks effects it can identify in the replay, so an item can show a use without a target.

The bar above a charged ability shows available uses in off-white and refill progress in green. The number inside the ability shows its separate cooldown. Until the replay establishes the capacity, a badge shows the current count.

## Development

Requires Node.js 22.18 or newer.

```sh
npm install
npm run dev
npm run build
npm run check                      # add -- path/to/match.dem to check a replay too
```

`src/replay/` parses the demo in a Web Worker into a `Replay`, `src/animation/` poses the heroes, and `src/viewer/` draws the scene and HUD. [docs/ui-parity.md](docs/ui-parity.md) lists the game file behind each part of the HUD. Pushing to `main` deploys to GitHub Pages.

### Updating game assets

`public/game/` is exported from the game, along with `iconAssets.json`, `shopRules.json` and `effectColors.json` in `src/viewer/` and `unitIcons.json` in `src/replay/`. After a game update, get the CLI from the [Source2Viewer releases](https://github.com/ValveResourceFormat/ValveResourceFormat/releases), disable any mods, and run:

```sh
npm run export-assets -- --game path/to/Deadlock --cli path/to/Source2Viewer-CLI.exe
```

Add `--only map|solid|light|sight|heroes|moves|clips|ragdolls|cameras|units|icons|status|abilities|fonts|effects|particles`, `--hero <hero id>` or `--unit <name>` to export part of it. The full export takes about an hour and needs 5 GiB of disk space and 8 GiB of memory.

The icons export also writes `public/game/itemEffects.json`. It pairs the tooltip properties in `abilities.vdata` with short explanations in `scripts/itemNotes.json`. Review the explanations when item mechanics change. Values in braces use the corresponding property at export time.

### Particle effects

`src/replay/effects.ts` records every effect a demo names with its control points, `src/viewer/effectSim.ts` runs the exported particle systems on a fixed clock, `src/viewer/effectDraw.ts` turns them into one batch of quads, `src/viewer/effectLights.ts` lights the picture around them, and `src/viewer/effects.ts` decides which play where at a tick. To support more of the game's particle features:

- An operator, initializer, emitter, force or constraint: add a function under its class name to `OP`, `INIT`, `EMIT`, `FORCE` or `CONSTRAIN` in `effectSim.ts`. It gets the operator's fields and returns what to run for a particle or a step.
- A renderer: add a function under its class name to `SHAPES` in `effectDraw.ts` that writes quads. A field of an existing one is read in `compileLook`, written in `writeRow` and used in the shader.

What a system uses that is not supported yet is collected in its `unsupported` set.

## License

[MIT](LICENSE)
