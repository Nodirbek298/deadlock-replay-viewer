# Where the replay HUD comes from

The HUD follows Deadlock's own Panorama files, in `panorama/layout` and `panorama/styles` of `pak01_dir.vpk`. Sizes are in Panorama pixels, on a screen 1080 pixels high. In the CSS one such pixel is `var(--p)`. "Frame" means the value was measured on a frame of the game's replay at 1600×900, because the style sheet scales or moves the panel at run time.

Colours used throughout, from `citadel_base_styles.css`: Amber `#D4860B`, Sapphire `#4D75C3`, off-white `#FFEFD7`, off-black `#10130D`, soul green `#99FFD6`. The viewer bundles Valve Oracle, Valve Pulp and Radiance from `panorama/fonts`. The level uses Retail Text Demo or Noto Sans where available, with Radiance as the bundled fallback.

The game blends its HUD in linear light and a browser does not, so a faint light shape looks fainter here at the same opacity. Where that shows, the opacity is raised to match the frames.

## Top of the screen

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Team tint | `hud_spectate_bar` `.SpectateTopBar` | 240 high, 8 border | Followed team at `#30` alpha, fading out; mixed into the picture in linear light | Top, full width |
| Top bar | `citadel_hud_top_bar` | 1260 wide (frame) | None | Top centre, 8 down |
| Hero portrait | `hero_badge` `CitadelHeroBadge` | 88 wide, round image 80% | Team | Six on each side |
| Followed portrait | `citadel_hud_top_bar` `.HeroContentsCoinBackground` | 78 wide, from the top edge | Team, fading out downwards (fitted to frame); none while dead | Behind the portrait |
| Portrait under the mouse | `citadel_hud_top_bar` `.SpectateHover` | None | None | 5 lower, over 0.3 s |
| Portrait health | `citadel_hud_top_bar` `#HealthBar` | 16×50 | `#000000DE` behind, mixed in linear light, which is `#0000009A` in the browser (matches frame); `healthbar_backer_vert_border` in off-black; fill from frame | Outer edge of the portrait |
| Low health | `hero_badge` `.healthLow`, `citadel_hud_top_bar` `#CriticalIndicator` | 20 glow, 12 text | `#B02727` flashing to `#FF3C3C`, `#FF410D` over the face | On the portrait; at 20% of 1000 health down to 10% of 2750 (`client.dll`) |
| Player's souls | `citadel_hud_top_bar` `.SoulsValueContainer` | 15 text, 3 corner radius | Team | Under the portrait |
| Ultimate | `citadel_hud_top_bar` `#UltimateAbilityIconMini` | 22×22 | `icon_ultimate`, `icon_ultimate_off` | Under the souls |
| Respawn time | `citadel_hud_top_bar` `.RespawnTimer` | 32 text | `#FE420E`, off-black outline | On the portrait |
| Lost connection | `citadel_hud_top_bar` `.NetworkStatus` | 85% wide, 20 high, 50×14 icon | `#FFE600`, or `#D73232` for a player who has abandoned | On the portrait, 40 down |
| Kill streak | `citadel_hud_top_bar` `#KillStreakContainer` | 30 and 14 text | `#25FFAF`; souls on `#90FFE3` from three kills | Under the portrait, which drops 20, for 5 seconds |
| Rejuvenators | `citadel_hud_top_bar` `#RejuvenatorContainer` | 70×40 icon, 30 dial, 10 text | `gold`, off-white until the next mid boss | Under the team souls |
| Team souls | `citadel_hud_top_bar` `.TeamNetworth` | 300 wide; icon 30×26, 22 text | Team, through `dust_01` | Centre, 45 down |
| Clock | `citadel_hud_top_bar` `.GameTime` | 14 text | Followed team (frame) | Centre, above team souls |

## Sides

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Kill feed plates | `citadel_hud_data_feed_info` `.unit_bg` | 36 high, 42 with details | Team, masked by `feed_killer_bg` and `feed_victim_bg` | Left, 200 down (`hud_data_feed` `#EventFeed`) |
| Kill feed names | `citadel_hud_data_feed_info` `.personaName` | 16 text, 200 at most | Off-black on Amber, off-white on Sapphire | On the plates, turned 1° |
| Kill feed portraits | `citadel_hud_data_feed_info` `CitadelHeroImage` | 38 high; helpers 24 round | None; helpers on team colour | Outer ends; helpers below |
| Kill feed souls | `citadel_hud_data_feed_info` `.gold` | 13 text | Off-black on soul green | After the helpers |
| Kill feed cause | `citadel_hud_data_feed_info` `.kill_detail_icons` | Icon 18, crosshair 19, arrow 19 | Icon grey, items in their own colours; the rest off-black | Between the plates |
| Kill feed bosses | `citadel_hud_data_feed_info` `.bossDied` | Lane icon 20 | Mid boss on off-black | As a kill, with the lane before the name |
| Soul bags | `citadel_hud_data_feed_info` `.soulBagAmount`, `.soulBagStolen` | 36 high, 11 text for "Stolen!" | Team of the hero who picked it up, `#D73232` | As a kill, without a cause |
| Followed player | `hud_spectate_bar` `#spectate_target` | 24 and 14 text | Off-white, light team colour | Top right, 220 wide |
| Camera keys | `hud_spectate_bar` `.keyBind`, `.mouseButtons` | 14 text (frame) | `#FFFFFFAA` | Below the player |
| Damage report | `hud_damage_report` `.HudDamageReport`, `.Header` | 350 wide, header 70 high, 45 portrait | `#10130D90` header | Right edge, 250 down |
| Report modes | `hud_damage_report` `.Tab`, `.Compact`, `.Outgoing`, `.Full` | Tab: portrait only. Full: gun and spirit split across the width, 25×100 bar per hero | As the bars | The title switches incoming and outgoing, the cross leaves the tab |
| Damage names | `hud_damage_rows` `.AbilityName`, `Citadel_AttackerClass_*` and `Citadel_DamageType_*` strings | 15 text | Off-white | On the damage bars |
| Damage bars | `hud_damage_report` `.DamageRatioProgressBar` | 31 high, 24 dashes (frame) | Gun `#AF731D`/`#875100`, spirit `#8A55B3`/`#5A3593` | Rows of the report; the dashed part is what resistances and shields took |

## Bottom of the screen

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Health bar | `hud_health` `#health_bar`, `#health_bar_frame` | 68×220, at 120% (frame) | Team fill textures, `#CC340A` for lost health, `#9CD8E0` for shields, which the number includes | Left of centre, turned 20° (frame) |
| Health notches | `hud_health` `#healthLines .line_small` | 30% wide, 3 high at 120%, one per 250 health (frame) | `#10130D` at 44% for the game's 70% (frame) | Left side of the bar |
| Health numbers | `hud_health_container` `#HealthRegenAndTotal` | 38 and 17 text (frame) | Off-white on `health_backer`, maximum at 35% for the game's 20% (frame) | Right of the bar |
| Recent damage | `hud_health_container` `.recentDamageCounterLabel` | 16 text at 120%, 14 icon | `#D74949`, a row for each source until it lets up for 2 s | Below the numbers |
| Regeneration | `hud_health` `.regen_container` | 10 text at 120% | Off-white | Top of the bar |
| Gun, spirit, vitality | `citadel_hud_player_stats` `.core_stat` | 80×80 | `core_weapon_icon`, `core_spirit_icon`, `core_armor_icon` | Bottom left |
| Investment bars | `citadel_hud_item_bar_graph` `.modsProgressBar` | 14×40 (frame) | Kind of the item, filled by `m_MapModCostBonuses` of `hero_base` in `scripts/heroes.vdata` | Right of each stat |
| Level | `citadel_hud_player_level` `.SoulsLevelImages` | 60×60, 28 text | `spirit_jar_frame`, `spirit_jar_fill` | Bottom left |
| Souls | `hud_gold_and_ap_container` `#CurrentGoldAmount` | 32 text, 36 icon, 14 label | Off-white, thousands with a comma, label in soul green. Counts up in at most 0.8 s and flashes for changes from 30 | Right of the level |
| Haunted souls | `hud_gold_and_ap_container` `.hudDeathGoldContainer` | 14 text, 12 icon | `#FF9292`, `#FF4040` from 1,000; pulses from 500 | Under the souls |
| Quick buy | `hud_quickbuy` `#QuickbuyNext` | 70×70 | Off-white, soul green when affordable, red without a slot | Right of the items (frame) |
| Items | `citadel_mods_purchased_panel`, `citadel_shop_mod_icon` | 54 cells, 7 gap (frame) | Card colour of the item kind | Bottom left, two rows of six |
| Abilities | `hud_abilities` `.button_container` | 70 disc, 90 apart (frame), 70% icon | Team ring, off-white icon, `ability_frame_2` and `ability_frame_3` from the second upgrade | Bottom centre, middle two raised |
| Ability points | `hud` `.APCurrencyAmount`, `.APCurrencyIcon` | 28 text, 16 icon | `#69E799`, `ap_icon` | Under the abilities |
| Ability charges | `hud_ability_icon` `.stack_charges` | One segment per known charge slot | Off-white available, soul green refilling | Above the ability disc |
| Minimap | `hud_minimap`, `hud` `#minimap_persp` | 420 plate (frame), 90% of it map | Black plate cut out by `compass_frame_mask` | Bottom right, 226 up (frame) |
| District | `hud` `#minimap_location` | 11.8 text (frame) | Off-white on off-black | Corner of the minimap, turned 30° (frame) |
| Minimap streets | `minimap_midtown_mid` image | Full map | Its own, opacity raised for sRGB | Over the view cone |
| Minimap heroes | `hud_minimap` `.map_button.player` | 7% of the map, portrait 85% of that | Team at 90% | Over the Mid Boss, under the other objectives; followed hero on top |
| Minimap objectives | `hud_minimap` `.map_button.boss` | From frame | Team | Moved outwards by `m_MiniMapOffsets` in `generic_data.vdata`: side lanes' guards 500 units, Shrines 400, Patron 1000 |
| Minimap shops | `hud_minimap` | From frame | Soul green | Where heroes can buy, moved by the same list |
| View cone | `hud_minimap` `.client_cone_fov` | 65% of the map | `#9DFFDC` at 40% for the game's 15% (frame) | Under the streets, from the followed hero |

In replay 149213230 at 1600×900, follow Shiv at ticks 1037, 2125 and 5152, then rewind to 1037. The level should change from 0 to 1 and back, with a soft shadow inside the jar. Check that the ability-point count stays centred beneath the middle two abilities, the soul icon has a dark edge against the bright floor at 5152 and the balance goes from 600 to 46 and back. On a narrow screen the item slots should remain clear of both counts.

## Around the crosshair

These come from the `ability_hud_elements` folder unless a file is named.

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Crosshair | Replay frame | Four 2×2 marks around a 2×2 opening, in screen pixels (frame) | White, replaced by three orange bars while reloading | Centre of the shoulder view |
| Stamina | `element_charges` `.charge_fg` | 130 ring, 125 in the game | `#F0EFF2` at 60%, `#F5DF78` while refilling (frame) | Lower quarter of the ring, right to left |
| Ammo | `element_gun` `#ammo_panel` | 13 text, 16 in the game | Followed team, capacity at 20% (frame) | 73 below the crosshair, 80 in the game |
| Reload | `element_gun` `#attack_delayed_progress_bar` | 102 ring, 100 in the game | `#F15A3E` | Around the crosshair |
| Zipline boost | `citadel_hud_zipline_boost_icon` | 47 disc, 45 in the game | Off-black at 55%, team ring while it recharges | Right of the crosshair |

In replay 149213230, follow Shiv at tick 1037, seek to 2125 during reload and rewind to 1037. The opening between the four marks should return at the same point as the middle reload bar. Orbit camera, Map View and Hide HUD should hide both states.

## Playback bar

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Bar | `replay/citadel_hud_replay` `#PlaybackControls` | 60 high (frame) | `#252727EE` | Bottom, full width |
| Play | `replay/citadel_hud_replay` `#PlayButton` | 44×44 | `#576886AA`, icon `#8199C5` | Middle of the controls |
| Skip buttons | `replay/citadel_hud_replay` `.JumpButton` | 32×32, 18 icon, 14 number on hover | As play | 10 and 60 seconds either side of play |
| Track | `replay/citadel_hud_replay_scrubber` `#SliderTrack` | 8 high | `#576886CC` | Right of the controls |
| Event marks | `replay/citadel_hud_replay_scrubber` `.EventMarker` | 3×15 | Kills `#FFFFFF`, deaths `rgb(225, 75, 75)`, 80% | On the track |
| Time under the cursor | `replay/citadel_hud_replay_scrubber` `#scrubInfo` | 90 wide, 20 text | White | Left of the track |

## Over the world

Behind a hero's shoulder only. Heights over the feet come from each model's `CitadelUnitStatusSettings_t`, exported to `src/replay/unitStatus.json`. A hero without one uses 16 units above the head, at least 75.

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Hero plate | `unit_status_v2` `.UnitHealthbarContainer`, `#name` | 79×18 bar, name at most 170 wide | Team | Over the head, shrinking with distance; gone beyond 4000 units and behind walls |
| Hero name | `unit_status_v2` `#name`, `.NameFading`, `.NameFaded` | 13 text (frame) | Off-white at 80% | On the plate, turned 4°; dims at 25 m, gone at 35 m |
| Guardian, Walker, Base Guardian | `unit_status_v2` `.boss_tier1`, `.boss_tier2`, `.boss_barracks` | Bar at 180%, name at 100% | Team, faint while invulnerable | Over the unit |
| Neutral | `unit_status_v2` `.team_neutral`, `.neutral_weak`, `.neutral_normal` | Bar at 80%, strong ones at 100% | Neutral green, lost health `#F24D4D`, with the souls it pays | Over the unit, within 800 units |
| Sentry | `unit_status_v2` | 70% | Team | Over the unit |
| Trooper health | `particles/npc/npc_healthbar` | 4×15 units | Team, brightening to white when low | Right of `head_fx` |
| Distant hero | `hud_unit_indicators_v2` | Portrait, name and distance, smaller at 3000, 5000 and 10000 units | Team | Beyond 2000 units behind walls, 10000 in sight |
| Damage | `hud_event_indicator` `.bullet_damage_new`, `.ability_damage_new`, `.melee_damage_new`, `.pure_damage_new` | 14 text; melee 34, critical 130% | Gun, critical, spirit or pure, turning from light to full in 0.3 s; big and still from a quarter of the health of anything but a trooper, or where the demo flags it | At the unit, or for objectives where the shooter aimed, rising 80 in 2 s |
| Healing | `hud_event_indicator` `.healing` | 14 text at 80% | `#D3FC96` to `#649717` | At the healed hero |
| Soul gain, denied ones included | `hud_event_indicator` `.gold` | 40 text, 36 icon | `#70F8C1` | 35 units over the place it came from |

The game spreads its marks for distant heroes, damage and souls 1.19 times farther from the middle row than the view (frame, 16:9 only). On phones, the text on plates stops shrinking at 9 pixels.

## Not from the game

- The timers beside the minimap follow a community HUD mod. The game has no such list.
- The crosshair and hit marker are drawn in code. The game ships no texture for either of the common ones.
- Damage, healing and soul numbers in the world have no Panorama file. The viewer sets their size and movement itself. Damage and healing stay at least 9 pixels tall. Rapid hits can alternate columns, and overlapping numbers move to separate rows. Damage and healing numbers stay inside the screen while their targets are in view. They share space with soul payouts and avoid the portrait strip, active effects, followed hero’s name, damage report, health bar, inventory panel, minimap and replay controls. In shoulder view they also clear the names, casts and health bars over heroes, trooper health bars, the ability icons, ammo, zipline boost and the hit marker’s full reach, even between shots.
- The item card groups base stats, passive effects and active effects using the game's tooltip sections. Its short explanations omit some exceptions from `tooltips/citadel_tooltip_mod_hover`. The values come from the bundled game version and do not include hero scaling or temporary buffs. Purchases, sales and remaining cooldowns follow the replay.
- The green inventory indicator and target list belong to the viewer. They use recorded hero effects recognized in `src/replay/modifierEffects.ts`. A use alone does not establish a hit. The card omits unrecognized effects, non-hero targets and timers for heroes still inside a continuous aura.
- The viewer infers charge capacity from observed full counts and confirmed grants during a refill. Until capacity is known it shows the count and refill ring.
- Active effects under the top bar, the review tools, the orbit camera's name plates and the start screen belong to the viewer.
- Labels and numbers the game sets in its licensed sans-serif use Valve Oracle.
- The damage report merges an ability's secondary hits into its row, and the width of its hero columns is chosen to fit seven.
- Narrow and short windows, which the game does not have, scale the top bar to fit and stack the rest.
