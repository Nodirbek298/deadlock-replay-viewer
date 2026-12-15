# Deadlock Replay Viewer

A 3D viewer for Deadlock `.dem` replay files that runs entirely in the browser. Drop a replay on the page and watch the match from any angle. Nothing is uploaded.

> **Unofficial fan project, not affiliated with Valve.** Deadlock is a trademark of Valve Corporation.

## Features

- Drag and drop a `.dem` file, or pick one with the file dialog
- A hero camera that watches over any hero's shoulder, turning with where they aimed, as the player saw the match
- The real map with its own textures, sun shadows and ambient occlusion, under a golden-hour sky
- The game's own models for Guardians, Walkers, Base Guardians, Shrines, Patrons and the Mid Boss, idling on team-colored rings, placed and turned from the replay itself
- Zipline cables, team-colored, traced from the replay's zipline nodes and faintly visible through buildings
- Animated hero models on team-colored rings, with their name and health overhead, and visible through walls. They run, sprint or idle by how they move, ride ziplines, jump, slide, shoot, cast their signature abilities and fall where they die, all read from the replay
- Lane troopers, each wave marching, shooting and dying as it did in the match
- A tracer for every shot heroes and troopers fire, and ability projectiles in flight with their trails
- Hit lines and floating damage numbers for every hit one hero lands on another, and the name of each ability or item a hero uses
- Fights found from where heroes take damage, circled on the map and minimap and marked on the timeline
- A HUD in the game's style: each team's portraits with health, souls and respawn timers, a kill feed, and the followed hero's health, souls and ability cooldowns, with the game's own portraits and ability icons
- Free orbit camera, which can also follow a hero
- Timeline with play/pause, scrubbing, 0.5× to 8× speed, and markers for fights, kills and destroyed objectives
- Minimap with hero icons

## Controls

| Input | Action |
| --- | --- |
| Drag / scroll / right-drag | Orbit, zoom, pan |
| Click a hero portrait or label | Watch over that hero's shoulder (click again to release) |
| `C` | Switch the followed hero between the hero camera and the orbit camera |
| `Space` | Play / pause |
| `←` / `→` | Seek 5 seconds |
| `Esc` | Release the followed hero |
| Click a timeline marker | Jump to just before that fight, kill or objective |

## Getting started

Requires Node.js 22.18 or newer.

```sh
npm install
npm run dev
```

Replays you download in game are saved to `<Steam>/steamapps/common/Deadlock/game/citadel/replays/`. The [deadem](https://github.com/Igor-Losev/deadem) project also hosts public sample replays.

```sh
npm run build                      # type-check and build into dist/
npm run check                      # interpolation and fight detection self-checks
npm run check -- path/to/match.dem # also parse a real replay and sanity-check the result
```

## How it works

```
.dem file ──▶ Web Worker ──▶ ReplayParser ──▶ Replay timeline ──▶ Three.js scene, minimap, timeline
```

- `src/replay/types.ts` defines the normalized `Replay` timeline: per-hero typed arrays of position, view angles, health and souls at a fixed sample rate, plus kills, hits between heroes, ability casts and objectives. It also defines the `ReplayParser` interface.
- `src/replay/deadem.ts` implements `ReplayParser` with [`@deademx/deadlock`](https://www.npmjs.com/package/@deademx/deadlock), the current name of the `deadem` npm package.
- `src/replay/worker.ts` is the only file that names a backend. Another parser can replace it by implementing the same interface.
- `src/replay/fights.ts` finds fights in a `Replay`: stretches where heroes lose health with an enemy hero close by.
- `src/viewer/` renders a `Replay` and knows nothing about demo files. `src/viewer/map.ts` loads the map and `src/viewer/heroModel.ts` the hero and objective models.

## Game assets

`public/game/map.glb` is the map's visible geometry, simplified, cropped to the playable area and Draco-compressed, in the same coordinates as the replay. Each material keeps its color texture, scaled down to 1024 pixels as WebP, with its tint as a vertex color, and every vertex its normal.

`public/game/heroes/<hero id>.glb` holds each released hero: the model simplified, with its color and normal textures as 1024-pixel WebP, with its idle, eight-way run, sprint, zipline, in-air, slide and death animations on the body bones only, and its shooting and casting animations on the upper body.

`public/game/objectives/<name>.glb` holds each objective's model the same way, with its idle animation; Base Guardians, Shrines and Patrons have one per team.

`public/game/troopers/<team>.glb` holds each team's lane trooper the same way, with its idle, run and shooting animations.

`public/game/icons/` holds each hero's top-bar portrait and icon, and the icons of their signature abilities. `public/game/heroes.json` lists each hero's signature abilities and their base cooldowns.

`public/game/abilities.json` maps each ability and item's internal name to its English name, from the game's localization files.

To re-export them after a game update, download `cli-windows-x64.zip` (or the build for your OS) from the [Source2Viewer releases](https://github.com/ValveResourceFormat/ValveResourceFormat/releases), unzip it, then run:

```sh
npm run export-assets -- --game "D:/SteamLibrary/steamapps/common/Deadlock" --cli path/to/Source2Viewer-CLI.exe
```

Add `--only map`, `--only heroes`, `--only objectives`, `--only troopers`, `--only icons` or `--only abilities` to export one part, and `--hero <hero id>` to export one hero. The map takes about 15 minutes and the heroes about a minute each. The export needs about 5 GiB of free disk space and up to 8 GiB of free memory.

Disable any mods first: Source2Viewer-CLI loads `game/citadel/addons` when a mod manager has added it to `gameinfo.gi`, so modded models and textures would replace the game's own. The export stops when it finds mods there, unless you pass `--allow-mods`.

## Deploying

`.github/workflows/deploy.yml` builds and publishes to GitHub Pages on every push to `main`. In the repository settings, set **Pages → Source** to **GitHub Actions**.

## Roadmap

1. Replay playback on a placeholder map (done)
2. Real map geometry as Draco-compressed glTF (done, with material textures)
3. Hero models with velocity-driven animations (done)
4. Ability effects and fight markers (done, as hit tracers and ability names)

## License

[MIT](LICENSE)
