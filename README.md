# Deadlock Replay Viewer

Watch Deadlock `.dem` replays in 3D, in your browser: **[open the viewer](https://nodirbek298.github.io/deadlock-replay-viewer/)** and drop a replay on the page. Nothing is uploaded.

Replays you download in game are in `<Steam>/steamapps/common/Deadlock/game/citadel/replays/`.

> Unofficial fan project, not affiliated with Valve. Deadlock is a trademark of Valve Corporation.

## Features

- Follow any hero over the shoulder as recorded, or fly around with a free camera
- The game's map, heroes and movement animations, with shots, abilities, souls and damage
- Items, cooldowns, kill feed, damage breakdown and minimap
- Timeline with event markers, loops and 0.25× to 8× speed

Demos contain no playable audio, so sound is synthesized unless you attach your own recording under Review. Melee, parry, reload and ability effects are approximations.

## Controls

| Input | Action |
| --- | --- |
| Click a portrait | Follow that hero |
| `[` / `]`, `T` | Previous / next teammate, switch team |
| `C` | Shoulder or orbit camera |
| Drag, scroll, right-drag | Orbit, zoom, pan |
| `Space`, `←` / `→`, `,` / `.` | Play or pause, seek 5 seconds, step one tick |
| `I` / `O`, `L` | Set loop start / end, clear the loop |
| `M`, `H` | Expand the map, hide the HUD |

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

`public/game/` is exported from the game. After a game update, get the CLI from the [Source2Viewer releases](https://github.com/ValveResourceFormat/ValveResourceFormat/releases), disable any mods, and run:

```sh
npm run export-assets -- --game path/to/Deadlock --cli path/to/Source2Viewer-CLI.exe
```

Add `--only map|light|heroes|moves|objectives|troopers|icons|abilities|fonts|effects` or `--hero <hero id>` to export part of it. The full export takes about an hour and needs 5 GiB of disk space and 8 GiB of memory.

## License

[MIT](LICENSE)
