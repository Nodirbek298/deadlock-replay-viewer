# Deadlock Replay Viewer

A 3D viewer for Deadlock `.dem` replay files that runs entirely in the browser. Drop a replay on the page and watch the match from any angle. Nothing is uploaded.

> **Unofficial fan project, not affiliated with Valve.** Deadlock is a trademark of Valve Corporation.

## Features

- Drag and drop a `.dem` file, or pick one with the file dialog
- A shoulder camera that follows recorded camera angles, eye height and zoom when available, with weapon aim as a fallback
- The real map with its own textures, sun shadows and ambient occlusion, under a dusk sky. The bundled winter map uses a height map to estimate where snow collects on outdoor surfaces
- The game's own models for Guardians, Walkers, Base Guardians, Shrines, Patrons and the Mid Boss, idling on team-colored rings, placed and turned from the replay itself
- Team-colored zipline cables traced from the replay nodes. For confirmed rides, the hero reaches for the cable during the recorded approach. The grip uses the recorded attachment offset. Pocket’s frog, Ivy’s tail and Mirage’s floating hand use their own attachment poses. The viewer aligns McGinnis’s pack, Billy’s jaw and the bent legs of Shiv and Celeste using contact points on the bundled models.
- Animated hero models with team-colored rings on the ground, overhead names and health, and silhouettes through walls. Zooming in restores life-size proportions. Movement, aim, firing, casts and deaths follow the replay timeline. Missing clips use approximations
- Lane troopers follow their recorded paths and play the firing animation only for shots attributed to their own entity. A confirmed death triggers a short fall and fade, with a downward check against the map for airborne units. Dormant troopers leave the scene at the inactive tick. They can reappear when the game reuses their entity.
- Shot tracers, curved projectile trails and impact rings. Trails restart at recorded jumps across the map. Muzzle flashes follow animated weapon attachments where available and use the recorded firing position otherwise.
- Impact marks, live beams and floating damage totals. The hero camera shows the followed hero’s damage, critical hits and recorded health changes on recently hit troopers, objectives, neutral creeps, sentries and Sinner’s Sacrifice.
- Airborne souls, ground drops, pickups and denies. The hero camera shows each player’s own share of a payout.
- Audio from a local recording or synthesized effects. The synthesized mix includes directional gunfire, trooper swings, hits, casts, soul strikes, payouts, denies, rolls, air dashes and parries.
- Fights found from where heroes take damage, circled on the map and minimap and marked on the timeline
- Team portraits, health, souls, respawn timers and a kill feed. The followed hero's panel shows ammunition, reloads and ability cooldowns. The HUD uses item, hero, ability and damage artwork from the local game export.
- Free orbit camera with hero follow. At close range, foreground scenery fades away around the followed hero so walls do not force a camera jump.
- Timeline with play/pause, scrubbing, 0.25× to 8× speed, tick stepping, section loops, and markers for fights, kills, effects and destroyed objectives
- Minimap with hero icons, zipline routes, active lane troopers and standing objectives. The expanded map adds nearby groups of neutral creeps, Sinner’s Sacrifice and sentries for their recorded lifetimes.

## Controls

| Input | Action |
| --- | --- |
| Drag / scroll / right-drag | Orbit, zoom, pan |
| Click a hero portrait or label | Watch over that hero's shoulder (click again to release) |
| Left / right click in shoulder view, or `]` / `[` | Watch the next or previous teammate in portrait order |
| `T` | Switch teams, keeping the same roster position where possible |
| `M` or Map View | Expand or close the minimap. Select a living hero on either map to follow them. |
| Speaker button | Enable or mute sound. It starts muted. Adjust the volume in Review. |
| Review → Attach recording | Play the audio from a local audio or video file along with the replay. You can also drop the recording onto a loaded match. |
| Review → Start here | Align the beginning of the recording with the displayed tick. Enter a negative start tick for a recording that starts before the replay. |
| Incoming Damage | Compare the current life, previous life, last 30 seconds or match so far. Show More reveals hits and damage share. |
| `C` | Switch the followed hero between the hero camera and the orbit camera |
| `Space` | Play / pause |
| `←` / `→` | Seek 5 seconds |
| `,` / `.` | Pause and move back or forward one replay tick |
| `I` / `O` | Set the start and end of a loop. Press Play to repeat a paused selection. |
| `L` | Clear the loop. Seeking outside it also clears it. |
| `H` | Hide the HUD and map overlays. Tap the view or press H to restore them. |
| `Esc` | Close Review, restore the HUD or release the followed hero |
| Click a timeline marker | Jump to three seconds before the event. When paused, an effect marker jumps to its first tick to show the effect immediately. |
| Event arrows | Seek to the next or previous matching event. Kill & Death follows the selected hero. Effects finds recorded links and debuffs involving that hero. All events includes every hero. |

The demos tested contain sound events without playable samples. To hear the original mix, attach your own recording of the match. The recording replaces generated effects until you remove it or open another replay. It follows playback speed, pauses, seeks and loops. Outside its recorded interval the viewer stays silent. The audio stays on your device and follows the perspective of the recording when you switch heroes.

The viewer reads level, inventory, health regeneration and zipline boost cooldown from the replay when available. Each inventory slot uses the recorded upgrade key to select its shop image. Older items without a shop image use their assigned ability image. Hover over an item or focus it to see its name. Equipped active items show the remaining seconds from recorded cooldowns, including time carried over when an item enters the inventory. The magazine size is estimated from the recorded clip and ammo fraction. The two left gauges use magazine capacity and health regeneration because weapon and Spirit bonuses are unavailable. Opening Timers counts down the initial spawns seen in the reference build. Other patches and modes may use different schedules.

## Getting started

Requires Node.js 22.18 or newer.

```sh
npm install
npm run dev
```

Replays you download in game are saved to `<Steam>/steamapps/common/Deadlock/game/citadel/replays/`. The [deadem](https://github.com/Igor-Losev/deadem) project also hosts public sample replays.

```sh
npm run build                      # type-check and build into dist/
npm run check                      # clock, timeline, fights and movement on every bundled hero
npm run check -- path/to/match.dem # parse the demo and compare bone transforms after seeking
```

## How it works

```
.dem file ──▶ Web Worker ──▶ ReplayParser ──▶ Replay timeline ──▶ Three.js scene, minimap, timeline
```

- `src/replay/types.ts` defines the `ReplayParser` interface and the normalized `Replay` timeline. It includes sampled hero positions, view angles, health and souls, plus kills, hero and trooper hits, soul trajectories and payouts, ability casts and objectives.
- `src/replay/deadem.ts` implements `ReplayParser` with [`@deademx/deadlock`](https://www.npmjs.com/package/@deademx/deadlock), the current name of the `deadem` npm package.
- `src/replay/worker.ts` is the only file that names a backend. Another parser can replace it by implementing the same interface.
- `src/replay/fights.ts` finds fights in a `Replay`: stretches where heroes lose health with an enemy hero close by.
- `src/viewer/` renders a `Replay` and knows nothing about demo files. `src/viewer/map.ts` loads the map and `src/viewer/heroModel.ts` the hero and objective models.
- `src/replay/playback.ts` controls one clock for all views. `src/replay/timeline.ts` samples hero poses and finds events at a given tick.
- `src/animation/` corrects clip coordinates, blends movement and applies combat and aim to the skeleton.

The viewer samples heroes 32 times per second and troopers 16 times per second on a 64-tick replay. Body direction and aim are recorded separately. Each frame uses a short window of movement and the time of the last shot, cast or death, so seeking back to the same tick restores the pose. The viewer approximates the game's animation graph. The follow camera holds the last living pose until respawn. For missing falls, missing recoil or falls that end mid-launch, the viewer adapts joint rotations from a compatible rig and preserves the target model’s weapon grips. Unusual skeletons keep the simpler fallback. Matching ability clips take priority. Where clips are missing, the viewer groups abilities by name and blends arm and torso movements into the pose. Throws, strikes, guards and sustained casts use recorded windup and channel timing when available. Mirage’s Traveler uses the recorded teleport timer to sustain its casting pose and a spiral of particles until completion or cancellation. Weapon abilities keep the firing stance. Unknown abilities use the generic cast.

When dedicated clips are missing, Air Drop uses the recorded flight state for wing beats. Heavy Barrage opens the backpack hatch and uses rocket launches for recoil. Naptime keeps the balloon upright and Hotel Guest uses a sweeping bow. Ira Domini switches the gun and crossbow between their mounts and updates the muzzle. Lycan Curse and Go For The Throat use Silver’s recorded transformation state for the crouch, weapon visibility and swipe. The bundled Silver model only includes her human form. These gestures are procedural approximations.

The parser reads the run cycle from paired clip samples in version 3 animation data when both phases agree and the server tick matches. It uses velocity between reliable observations and eases back into sync. This decodes part of the movement timing. It does not identify every clip in the native graph.

The Review button on the timeline exposes the tick controls and loop range. Between recorded samples the viewer interpolates poses. The shoulder camera follows the client view, recorded distance, horizontal and vertical offsets and field of view. It uses a baseline of 100° horizontal at 4:3, 140 units back, 38 to the right and 8 up, estimated from the spectator view in match 149213230. Spring timing and transitions are approximate. A camera value can change during an ability or slide. The viewer merges the commands by priority and restores them on seek.

The top portraits show each hero’s net worth in starting lane order. When the replay reports a trained ultimate, the badge shows its icon when ready and the remaining seconds on cooldown. Small screens use a dim dot for a cooldown. Hover over a portrait for the exact status. Temporary follow-up actions use the timing of the active slot. The followed hero’s panel shows unspent souls when recorded and net worth otherwise. A dimmed ability has not yet been learned. The Incoming Damage panel groups hits from the current life by attacker and source. It keeps the breakdown on death until the next respawn. Select its heading to collapse or expand it.

The viewer keeps damage to non-hero targets separate from hero fights. It groups hits from the same attacker on the same target within 100 ms for non-heroes and 250 ms for heroes. Each hit contributes to the displayed total starting on its own tick. Target bars use the health reported after the damage packet, including healing and changes to maximum health. The current export lacks 3D models for neutral creeps, sentries and Sinner’s Sacrifice. The hero camera shows their portraits and health near the player when the static map leaves a clear sightline. After a hit, it shows the target name and current health. Units without dedicated art use their category icon. A shot that hits an airborne soul can register without dealing damage. Shared rewards generate a single pickup effect and separate credits for each recipient. The pickup arc is estimated from the recorded attraction target and timing.

Below the scoreboard, the followed hero’s active effects show the source ability, remaining time and overlapping applications. The viewer uses recorded link intervals, plus Serrated Knives and Affliction intervals confirmed by matching damage packets. Hover for the caster’s name. The timer counts down to the last recorded end when the same ability overlaps.

The HUD follows changes to the hero’s ability slots, including transformations and temporary triggers. It restores the icon and timer when a slot switches back or the viewer rewinds. If the alternate ability has no art, the primary icon stays visible. A game question mark identifies unavailable art. Some development heroes have text or shared portraits in the game files.

The HUD uses the replay's cooldown deadlines and resets for matching signature abilities. A numbered badge on a charged ability shows the recorded count, and its ring tracks the next refill. The timer on the ability still shows the shorter lockout between uses. When the last charge is spent, it also checks the next recharge. When no timer is recorded, the HUD estimates the cooldown from the cast time and base duration.

The parser reads sprint, slide, melee, cast windup, channeling and reload state from ability entities. The viewer distinguishes quick and charged strikes, tracks windup and lunge before release, and skips the punch when a charge is canceled. Confirmed basic melee hits trigger a brief impact at the target and a directional reaction. Garments without recorded cloth motion follow the skeleton, with weights blended across seams. Lady Geist’s dress also checks the current pose of both legs and moves the fabric away from them. This approximation can still clip around the slit during deep bends. Arm and finger motion is procedural. Reloads follow the recorded interval, with individual loading cycles when the ammo count and reload start time advance together. On supported weapons the viewer moves the mechanism and guides the free hand to its grip. Dash, mantle and parry starts use server time. When the replay lacks an end marker, the viewer estimates the duration. The bundled models use approximate poses for these actions. Slides use the opening leg and foot pose to set ground clearance. Loose fabric folds against the ground plane and hanging gear rotates at its attachment. Air and slide clips with mismatched endpoints ease back into the first pose. Stride, idle and zipline loops blend out discrepancies in joint angles and positions while retaining the recorded cycle length. Dashing during a slide keeps its animation clock running.

The viewer matches projectile IDs to names in the demo's entity and combat log tables and cast events. Unknown or ambiguous IDs keep their team color. Rockets scatter sparks on impact, lightning balls pulse and pickups disappear without a blast. Recorded mesh changes select equipment such as Rat King's ammunition, McGinnis's turret and canister, and Solomon's chess pieces. The Doorman's door and Violet's ink jar use approximate hand attachments during the recorded action. For six supported hero links, the viewer reads the two attached heroes and effect lifetime from the replay’s particle messages. These include Violet’s tether, Lady Geist’s drain, Bebop’s hook, Ivy’s tether and airlift, and Abrams’s siphon. The viewer draws its own effects. When a link lacks reliable attachment data, damage messages still drive supported beams. Bullet tracers follow a unique match on attacker, weapon, time and direction to the recorded impact. For delayed hits the viewer estimates flight time from the shot and damage ticks, with a half-second matching window. Otherwise the viewer stops the tracer at the first solid surface on the static map, up to 2,000 Source units away.

## Game assets

`public/game/map.glb` contains the playable area in replay coordinates. The viewer uses dynamic sunlight, foot contact shadows and ambient occlusion. The export omits the game's baked lighting. When an exported texture has lost its transparency, the viewer approximates the openings in chain-link fences, window bars, grates and grass. For the bundled map, the viewer corrects missing material tints and adds procedural cobblestone relief where surface details are absent.

`public/game/heroes/<hero id>.glb` contains a skinned hero and its available animation clips. The bundled assets use textures up to 1024 pixels. The viewer preserves opaque parts when drawing through-wall silhouettes. It estimates missing vertex colors for some untextured parts from the portraits. New exports keep more geometry, material maps, secondary bone tracks and matching signature clips. The new texture limit is 2048 pixels for heroes and map color textures. Larger exports can increase download time and graphics memory use.

`public/game/objectives/<name>.glb` holds each objective's model the same way, with its idle animation; Base Guardians, Shrines and Patrons have one per team.

`public/game/troopers/<team>.glb` holds each team's lane trooper the same way, with its idle, run and shooting animations.

`public/game/icons/` holds the exported portraits, minimap icons, item art, ability icons, damage types and unit images. The icon export writes `src/viewer/iconAssets.json` and `src/replay/unitIcons.json` so multiple internal names can refer to one image. `public/game/heroes.json` lists each hero's signature abilities and their base cooldowns. Rebuild after exporting icons.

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
4. Ability effects and fight markers (partial coverage of casts, projectiles and hit effects)

## License

[MIT](LICENSE)
