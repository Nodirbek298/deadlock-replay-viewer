# Deadlock Replay Viewer

A 3D viewer for Deadlock `.dem` replay files that runs entirely in the browser. Drop a replay on the page and watch the match from any angle. Nothing is uploaded.

> **Unofficial fan project, not affiliated with Valve.** Deadlock is a trademark of Valve Corporation.

## Features

- Drag and drop a `.dem` file, or pick one with the file dialog
- A shoulder camera that follows recorded camera angles, eye height and zoom when available, with weapon aim as a fallback
- The real map with its own textures, sun shadows and ambient occlusion, under a dusk sky. The bundled winter map uses a height map to shelter interiors from falling snow and estimate where snow collects outdoors. Snowfall in the hero camera follows replay time.
- Guardians, Walkers, Base Guardians, Shrines, Patrons and the Mid Boss use the bundled models with recorded positions, turning and health. The viewer distinguishes a transforming Patron from a destroyed one and places an approximate exposed core at the recorded location.
- Zipline ownership follows both endpoints of each cable. The hero camera highlights the followed team's cables, dims enemy cables and hides unclaimed spans. The orbit camera and minimap show all three. For confirmed rides, the hero reaches for the cable during the recorded approach. The grip uses the recorded attachment offset. Pocket’s frog, Ivy’s tail and Mirage’s floating hand use their own attachment poses. The viewer aligns McGinnis’s pack, Billy’s jaw and the bent legs of Shiv and Celeste using contact points on the bundled models.
- Animated hero models with team-colored rings on the ground, overhead names and health, and silhouettes through walls. In the hero camera, labels follow the head. Covered players show a portrait and distant players show a health bar. Hover over or focus either to see the full label. Zooming in restores life-size proportions. Movement, aim, firing, casts and deaths follow the replay timeline. Missing clips use approximations
- Lane troopers follow their recorded paths. Their gun direction follows the recorded shot, with the tracer starting at the animated muzzle. A two-handed melee swing uses the recorded attack sound as its contact tick. These poses are approximations. Each attack belongs to a single recorded lifetime. A confirmed death triggers a short fall and fade, with a downward check against the map for airborne units. Dormant troopers leave the scene at the inactive tick. They can reappear when the game reuses their entity.
- Shot tracers, curved projectile trails and impact rings. Trails restart at recorded jumps across the map. Muzzle flashes follow animated weapon attachments where available and use the recorded firing position otherwise. Paradox’s Time Wall uses the recorded placement, dimensions, orientation and active lifetime. A ring shows how much time remains. This visual does not infer bullet stops or change shot timing.
- Impact marks, live beams and floating damage totals. The hero camera shows the followed hero’s damage, critical hits and recorded health changes on recently hit troopers, objectives, neutral creeps, sentries and Sinner’s Sacrifice.
- Airborne souls, ground drops, pickups and denies. The hero camera totals nearby payments to the followed hero over one second and keeps denies separate.
- Audio from a local recording or synthesized effects. The synthesized mix pans incoming hits and fully blocked damage to the recorded source when the direction is clear. It includes directional gunfire, trooper swings, hits, casts, soul strikes, payouts, denies, grenade pulses, rolls, air dashes and parries. A fully blocked hit plays a quieter cue when the replay names the listener in a matching shield sound event.
- Fights found from where heroes take damage, circled on the map and minimap and marked on the timeline
- Team portraits, health, souls, respawn timers and a kill feed with recorded assists, finishing attacks, first blood and payouts. The followed hero's panel shows ammunition, reloads, ability cooldowns, upgrades and refunds. The HUD uses item, hero, ability and damage artwork from the local game export. The scoreboard prefers vertical portraits and falls back to the small portrait when needed.
- Free orbit camera with hero follow. At close range, the viewer cuts away foreground scenery around the followed hero. The opening widens toward the camera and follows airborne heroes down to the landing surface.
- Timeline with play/pause, scrubbing, 0.25× to 8× speed, tick stepping, section loops, and markers for fights, kills, effects, shop transactions and objective changes
- Minimap with hero icons, zipline routes, active lane troopers and standing objectives. The expanded map adds nearby groups of neutral creeps, Sinner’s Sacrifice and sentries for their recorded lifetimes. Hover over a standing objective to inspect its current health or phase.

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
| Click a timeline marker | Jump to three seconds before the event. When paused, effects and shop transactions jump directly to their start tick. |
| Event arrows | Seek to the next or previous matching event. Kill & Death follows the selected hero. Effects covers links, timed effects and active areas involving that hero. Shop shows their purchases and sales. All events includes every hero. |

The demos tested contain sound events without playable samples. To hear the original mix, attach your own recording of the match. The recording replaces generated effects until you remove it or open another replay. It follows playback speed, pauses, seeks and loops. Outside its recorded interval the viewer stays silent. The audio stays on your device and follows the perspective of the recording when you switch heroes.

The viewer reads level, inventory, health regeneration and zipline boost cooldown from the replay when available. Available ability points are the difference between earned and spent points. The two tested replays have nine initial inventory slots and up to three additional team unlocks. Unrecognized unlock masks leave the count hidden. Each inventory slot uses the recorded upgrade key to select its shop image. Older items without a shop image use their assigned ability image. Hover over an item or focus it to see the name and last confirmed purchase. The Shop timeline pairs purchase notices with matching ability changes. It shows the signed soul change only when a single payment matches. A receipt can appear a few ticks before the controller updates the inventory. Equipped active items show the remaining seconds from recorded cooldowns, including time carried over when an item enters the inventory. The magazine size is estimated from the recorded clip and ammo fraction. The gauges marked SHOP show only the recorded Weapon and Spirit bonuses from shop investment. The HP tooltip includes the Vitality investment bonus. Levels, individual item effects and temporary buffs can change total power independently. Without recorded investment data the gauges show magazine capacity and health regeneration. Map Timers uses the replay's match clock for the next camp and Mid Boss spawns. Without camp data the first camp defaults to two minutes.

The opening timers use the first recorded waves of crates, healing snacks and bridge buffs. In the two tested replays, snacks appear at about 2:30. Subsequent bridge countdowns use the recorded spawner deadlines. A pickup only appears on the expanded map while it is active. When a matching effect confirms the collector, the followed hero sees a countdown for the healing snack or bridge buff. A brief Max HP notice requires a matching increase in the recorded health cap.

The segmented arc below the reticle shows stamina when the viewer can establish a capacity and refill rate from repeated readings. It disappears during uncertain intervals. The reload ring follows changes to the weapon's attack deadline, including pauses. The health bar shows damage taken in the last second. Its red section represents Shiv's pending damage and does not reduce current health until damage arrives.

The minimap shows open shops and living neutral camps. The expanded map shows the final minute of camp countdowns, a Mid Boss respawn timer and nearby deployables. Shop, buff and snack markers use text when their images are unavailable. Both hero selection and the terrain use recorded map bounds when available.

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

The viewer keeps every server tick for heroes, camera movement, troopers, projectiles and souls. Neutral units store each change in health or position. Troopers use a short speed average to avoid switching to idle when their rounded coordinates repeat for a tick. Body direction and aim are recorded separately. Each frame uses a short window of movement and the time of the last shot, cast or death, so seeking back to the same tick restores the pose. The viewer approximates the game's animation graph. The follow camera holds the last living pose until respawn. For missing falls, missing recoil or falls that end mid-launch, the viewer adapts joint rotations from a compatible rig and preserves the target model’s weapon grips. Unusual skeletons keep the simpler fallback. Matching ability clips take priority. Where clips are missing, the viewer groups abilities by name and blends arm and torso movements into the pose. Throws, strikes, guards and sustained casts use recorded windup and channel timing when available. Mirage’s Traveler uses the recorded teleport timer to sustain its casting pose and a spiral of particles until completion or cancellation. Weapon abilities keep the firing stance. Unknown abilities use the generic cast.

When dedicated clips are missing, Air Drop uses the recorded flight state for wing beats. Heavy Barrage opens the backpack hatch and uses rocket launches for recoil. Naptime keeps the balloon upright and Hotel Guest uses a sweeping bow. Ira Domini switches the gun and crossbow between their mounts and updates the muzzle. Lycan Curse and Go For The Throat use Silver’s recorded transformation state for the crouch, weapon visibility and swipe. The bundled Silver model only includes her human form. These gestures are procedural approximations.

The parser reads the run cycle from paired clip samples in version 3 animation data when both phases agree and the server tick matches. It uses velocity between reliable observations and eases back into sync. This decodes part of the movement timing. It does not identify every clip in the native graph.

The Review button on the timeline exposes the tick controls and loop range. Between recorded samples the viewer interpolates poses. The shoulder camera follows the client view, recorded distance, horizontal and vertical offsets and field of view. It uses a baseline of 100° horizontal at 4:3, 140 units back, 38 to the right and 8 up, estimated from the spectator view in match 149213230. Spring timing and transitions are approximate. A camera value can change during an ability or slide. The viewer merges the commands by priority and restores them on seek.

The top portraits show each hero’s net worth in starting lane order. When the replay reports a trained ultimate, the badge shows its icon when ready and the remaining seconds on cooldown. Small screens use a dim dot for a cooldown. Hover over a portrait for the exact status. Temporary follow-up actions use the timing of the active slot. The followed hero’s panel shows unspent souls when recorded and net worth otherwise. A dimmed ability has not yet been learned. The Incoming Damage panel groups hits from the current life by attacker and source. It keeps the breakdown on death until the next respawn. Select its heading to collapse or expand it.

The followed hero's green numbers show healing popups recorded by the game. These may exceed actual health gained. Blue numbers show absorbed damage on the latest hit tick, with the remaining shield when the hit reports it. The shield reading expires with the popup. Incoming Damage tracks the absorbed total separately for the selected period. A green percentage compares the damage received from a source with the sum before reductions. Rows that include partial shield absorption or lack complete data omit this percentage.

The viewer keeps damage to non-hero targets separate from hero fights. It groups hits from the same attacker on the same target within 250 ms for heroes and objectives and 100 ms for other units. Each hit contributes to the displayed total starting on its own tick. Target bars use the health reported after the damage packet, including healing and changes to maximum health. Objective bars also update when another unit attacks them. The minimap ring shows the remaining fraction of a damaged objective’s health. The current export lacks 3D models for neutral creeps, sentries and Sinner’s Sacrifice. The hero camera shows their portraits and health near the player when the static map leaves a clear sightline. After a hit, it shows the target name and current health. Units without dedicated art use a category icon when available. Hits on slide traps show the ability icon even when the trap is destroyed immediately. Removing a friendly turret or chess piece no longer generates hit feedback. The hero camera marks incoming damage in red and fully absorbed hits in blue when the packet direction agrees with the source position. Shots and melee hits on airborne souls can register without dealing damage. Shared rewards generate a single pickup effect and separate credits for each recipient. The pickup arc follows the recorded attraction target and timing. Its endpoint uses the collector's position at payout.

Below the scoreboard, the followed hero’s active effects show the source ability, remaining time and overlapping applications. The viewer uses recorded link intervals, plus Serrated Knives and Affliction intervals confirmed by matching damage packets. Time Walls, Lightning Balls and Pulse Grenade areas appear under their caster until expiry, including after the caster dies. Hover for the caster’s name. The timer counts down to the last recorded end when the same ability overlaps. A recorded stack change takes effect on its own tick. Binding Word distinguishes a warning from confirmed immobilization. Royal Pestments shows its own remaining armor separately from ordinary shield readings.

Pulse Grenade uses recorded pulse ticks, positions and radii. The flight arc is an estimate between launch and the first pulse. A deflected launch with no reliable intermediate positions shows just the pulses. Timed effects use procedural visuals. Sticky Bomb flashes on expiry only with matching damage. Recognized periodic or deferred damage still contributes to the totals without extra direct-hit lines, directional indicators or impact clicks.

The HUD follows changes to the hero’s ability slots, including transformations and temporary triggers. It restores the icon and timer when a slot switches back or the viewer rewinds. If the alternate ability has no art, the primary icon stays visible. A game question mark identifies unavailable art. Some development heroes have text or shared portraits in the game files.

The HUD uses the replay's cooldown deadlines and resets for matching signature abilities. A numbered badge on a charged ability shows the recorded count, and its ring tracks the next refill. The timer on the ability still shows the shorter lockout between uses. When the last charge is spent, it also checks the next recharge. When no timer is recorded, the HUD estimates the cooldown from the cast time and base duration.

The parser reads sprint, slide, melee, cast windup, channeling and reload state from ability entities. The viewer distinguishes quick and charged strikes, tracks windup and lunge before release, and skips the punch when a charge is canceled. Confirmed basic melee hits trigger a brief impact at the target and a directional reaction. Garments without recorded cloth motion follow the skeleton, with weights blended across seams. Lady Geist’s dress also checks the current pose of both legs and moves the fabric away from them. This approximation can still clip around the slit during deep bends. Arm and finger motion is procedural. Supported throws use the recorded projectile release and initial direction. A brief trail connects the wrist to the first sample when both align and the path is clear. Reloads follow the recorded interval, with individual loading cycles when the ammo count and reload start time advance together. On supported weapons the viewer moves the mechanism and guides the free hand to its grip. Dash, mantle and parry starts use server time. When the replay lacks an end marker, the viewer estimates the duration. The bundled models use approximate poses for these actions. Slides use the opening leg and foot pose to set ground clearance. Loose fabric folds against the ground plane and hanging gear rotates at its attachment. Air and slide clips with mismatched endpoints ease back into the first pose. Stride, idle and zipline loops blend out discrepancies in joint angles and positions while retaining the recorded cycle length. Dashing during a slide keeps its animation clock running.

The viewer matches projectile IDs to names in the demo's entity and combat log tables and cast events. Unknown or ambiguous IDs keep their team color. Rockets scatter sparks on impact. Lightning Ball arcs use the source and recipient positions in each confirmed pulse. Their recorded particle radius controls the glow. It does not limit the contact distance. Pickups and expired Lightning Balls disappear without a blast. Recorded mesh changes select equipment such as Rat King's ammunition, McGinnis's turret and canister, and Solomon's chess pieces. The Doorman's door and Violet's ink jar use approximate hand attachments during the recorded action. For six supported hero links, the viewer reads the two attached heroes and effect lifetime from the replay’s particle messages. These include Violet’s tether, Lady Geist’s drain, Bebop’s hook, Ivy’s tether and airlift, and Abrams’s siphon. The viewer draws its own effects. When a link lacks reliable attachment data, damage messages still drive supported beams. Bullet tracers follow a unique match on attacker, weapon, time and direction to the recorded impact. For delayed hits the viewer estimates flight time from the shot and damage ticks, with a half-second matching window. Fully absorbed bullets can confirm contact without adding to the health damage total. For shots from troopers, neutrals and sentries, the viewer checks the firing entity, range and direction against nearby damage events. It clips these paths and unmatched tracers to static cover and the recorded weapon range, using 2,000 Source units when the range is unknown.

## Game assets

`public/game/map.glb` contains the playable area in replay coordinates. The viewer uses dynamic sunlight, foot contact shadows and ambient occlusion. The export omits the game's baked lighting. When an exported texture has lost its transparency, the viewer approximates the openings in chain-link fences, window bars, grates and grass. For the bundled map, the viewer corrects missing material tints and adds procedural cobblestone relief where surface details are absent.

`public/game/heroes/<hero id>.glb` contains a skinned hero and its available animation clips. The bundled assets use textures up to 1024 pixels. The viewer preserves opaque parts when drawing through-wall silhouettes. It estimates missing vertex colors for some untextured parts from the portraits. New exports keep more geometry, material maps, secondary bone tracks and matching signature clips. The new texture limit is 2048 pixels for heroes and map color textures. Larger exports can increase download time and graphics memory use.

`public/game/moves/<hero id>.bin` is a gzipped GLB with the hero's movement clips and no meshes: runs, sprints, dashes, jumps, slides, mantles, crouching and landing. These clips also move coats, hair and props. They replace the clips of the same name in the hero's model. A hero without this file keeps the clips in its model.

`public/game/objectives/<name>.glb` holds each objective's model the same way, with its idle animation; Base Guardians, Shrines and Patrons have one per team.

`public/game/troopers/<team>.glb` holds each team's lane trooper the same way, with its idle, run and shooting animations.

`public/game/icons/` holds the exported portraits, minimap icons, item art, ability icons, damage types and unit images. When the export lacks shop, snack or bridge artwork the map uses text for those markers. The icon export writes `src/viewer/iconAssets.json` and `src/replay/unitIcons.json` so multiple internal names can refer to one image. `public/game/heroes.json` lists each hero's signature abilities and their base cooldowns. Rebuild after exporting icons.

`public/game/abilities.json` maps each ability and item's internal name to its English name, from the game's localization files.

To re-export them after a game update, download `cli-windows-x64.zip` (or the build for your OS) from the [Source2Viewer releases](https://github.com/ValveResourceFormat/ValveResourceFormat/releases), unzip it, then run:

```sh
npm run export-assets -- --game "D:/SteamLibrary/steamapps/common/Deadlock" --cli path/to/Source2Viewer-CLI.exe
```

Add `--only map`, `--only heroes`, `--only moves`, `--only objectives`, `--only troopers`, `--only icons` or `--only abilities` to export one part, and `--hero <hero id>` to export one hero. The map takes about 15 minutes and the heroes about a minute each. The export needs about 5 GiB of free disk space and up to 8 GiB of free memory.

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
