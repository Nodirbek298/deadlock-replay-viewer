# Deadlock Replay Viewer

A 3D viewer for Deadlock `.dem` replay files that runs entirely in the browser. Drop a replay on the page and watch the match from any angle. Nothing is uploaded.

> **Unofficial fan project, not affiliated with Valve.** Deadlock is a trademark of Valve Corporation. This repository contains no Valve assets.

## Features

- Drag and drop a `.dem` file, or pick one with the file dialog
- The real map, untextured, if you export it from your own Deadlock install (see [Game assets](#game-assets)). Otherwise a ground grid.
- Team-colored blocks for Guardians, Walkers, Shrines, Patrons and the Mid Boss, placed from the replay itself
- Heroes as team-colored capsules with hero name, player name and health, interpolated between samples, and visible through walls
- Free orbit camera, and a follow camera on any hero
- Timeline with play/pause, scrubbing, 0.5× to 8× speed, and markers for kills and destroyed objectives
- Minimap overlay

## Controls

| Input | Action |
| --- | --- |
| Drag / scroll / right-drag | Orbit, zoom, pan |
| Click a hero label or roster row | Follow that hero (click again to release) |
| `Space` | Play / pause |
| `←` / `→` | Seek 5 seconds |
| `Esc` | Release the follow camera |
| Click a timeline marker | Jump to just before that kill or objective |
| Drop a `.glb` file | Use it as the map (kept for later visits) |

## Getting started

Requires Node.js 22.18 or newer.

```sh
npm install
npm run dev
```

Replays you download in game are saved to `<Steam>/steamapps/common/Deadlock/game/citadel/replays/`. The [deadem](https://github.com/Igor-Losev/deadem) project also hosts public sample replays.

```sh
npm run build                      # type-check and build into dist/
npm run check                      # interpolation self-check
npm run check -- path/to/match.dem # also parse a real replay and sanity-check the result
```

## How it works

```
.dem file ──▶ Web Worker ──▶ ReplayParser ──▶ Replay timeline ──▶ Three.js scene, minimap, timeline
```

- `src/replay/types.ts` defines the normalized `Replay` timeline: per-hero typed arrays of position, view angles and health at a fixed sample rate, plus kills and objectives. It also defines the `ReplayParser` interface.
- `src/replay/deadem.ts` implements `ReplayParser` with [`@deademx/deadlock`](https://www.npmjs.com/package/@deademx/deadlock), the current name of the `deadem` npm package.
- `src/replay/worker.ts` is the only file that names a backend. A Rust parser compiled to WASM ([boon](https://github.com/pnxenopoulos/boon) or [source2-demo](https://github.com/Rupas1k/source2-demo)) can replace it by implementing the same interface.
- `src/viewer/` renders a `Replay` and knows nothing about demo files. `src/viewer/map.ts` loads the exported map.

## Game assets

Valve's maps, models and icons must never be committed to this repository. `.gitignore` blocks the export directory and raw Source 2 file types.

So the map is exported from your own Deadlock install. Download `cli-windows-x64.zip` (or the build for your OS) from the [Source2Viewer releases](https://github.com/ValveResourceFormat/ValveResourceFormat/releases), unzip it, then run:

```sh
node scripts/export-assets.mjs --game "D:/SteamLibrary/steamapps/common/Deadlock" --cli path/to/Source2Viewer-CLI.exe
```

This writes `public/game/map.glb`, about 4 MiB, in a few seconds. `npm run dev` picks it up automatically. On the hosted site, drop `map.glb` onto the page once; the browser keeps it for later visits.

The map is the level's collision mesh, Draco-compressed, in the same coordinates as the replay. The textured render meshes export to more than 2 GiB, too large for a browser.

`--heroes` also exports hero models for stage 3. That part is untested.

## Deploying

`.github/workflows/deploy.yml` builds and publishes to GitHub Pages on every push to `main`. In the repository settings, set **Pages → Source** to **GitHub Actions**.

## Roadmap

1. Replay playback on a placeholder map (done)
2. Real map geometry as Draco-compressed glTF (done, untextured)
3. Hero models with velocity-driven animations
4. Ability effects and fight markers

Also planned: swapping the JavaScript parser for a Rust parser compiled to WASM.

## License

[MIT](LICENSE)
