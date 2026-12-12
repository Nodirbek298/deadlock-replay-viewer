# Deadlock Replay Viewer

A 3D viewer for Deadlock `.dem` replay files that runs entirely in the browser. Drop a replay on the page and watch the match from any angle. Nothing is uploaded.

> **Unofficial fan project, not affiliated with Valve.** Deadlock is a trademark of Valve Corporation. This repository contains no Valve assets.

## Features

- Drag and drop a `.dem` file, or pick one with the file dialog
- Placeholder 3D map: a ground grid plus team-colored blocks for Guardians, Walkers, Shrines, Patrons and the Mid Boss, placed from the replay itself
- Heroes as team-colored capsules with hero name, player name and health, interpolated between samples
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
- `src/viewer/` renders a `Replay` and knows nothing about demo files.

## Game assets

Valve's maps, models and icons must never be committed to this repository. `.gitignore` blocks the export directory and raw Source 2 file types.

`scripts/export-assets.mjs` is a stub of the pipeline that later stages will use. It calls [Source2Viewer-CLI](https://github.com/ValveResourceFormat/ValveResourceFormat) to export the map and hero models from your own Deadlock install to glTF under `public/game/`:

```sh
node scripts/export-assets.mjs --game "C:/Program Files (x86)/Steam/steamapps/common/Deadlock" --cli path/to/Source2Viewer-CLI --dry-run
```

It has not been run against a real install yet, and the viewer does not load its output.

## Deploying

`.github/workflows/deploy.yml` builds and publishes to GitHub Pages on every push to `main`. In the repository settings, set **Pages → Source** to **GitHub Actions**.

## Roadmap

1. Replay playback on a placeholder map (done)
2. Real map geometry as Draco-compressed glTF
3. Hero models with velocity-driven animations
4. Ability effects and fight markers

Also planned: swapping the JavaScript parser for a Rust parser compiled to WASM.

## License

[MIT](LICENSE)
