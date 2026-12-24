# Where the replay HUD comes from

The HUD follows Deadlock's own Panorama files, in `panorama/layout` and `panorama/styles` of `pak01_dir.vpk`. Sizes are in Panorama pixels, on a screen 1080 pixels high. In the CSS one such pixel is `var(--p)`. "Frame" means the value was measured on a frame of the game's replay at 1600×900, because the style sheet scales or moves the panel at run time.

Colours used throughout, from `citadel_base_styles.css`: Amber `#D4860B`, Sapphire `#4D75C3`, off-white `#FFEFD7`, off-black `#10130D`, soul green `#99FFD6`. Fonts are Valve Oracle and Valve Pulp from `panorama/fonts`.

## Top of the screen

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Team tint | `hud_spectate_bar` `.SpectateTopBar` | 240 high, 8 border | Followed team, fading out; strength from frame | Top, full width |
| Top bar | `citadel_hud_top_bar` | 1260 wide (frame) | None | Top centre, 8 down |
| Hero portrait | `hero_badge` `CitadelHeroBadge` | 88 wide, round image 80% | Team | Six on each side |
| Portrait health | `citadel_hud_top_bar` `#HealthBar` | 16×50 | `#000000DE` behind; fill from frame | Outer edge of the portrait |
| Player's souls | `citadel_hud_top_bar` `.SoulsValueContainer` | 15 text, 3 corner radius | Team | Under the portrait |
| Ultimate | `citadel_hud_top_bar` `#UltimateAbilityIconMini` | 22×22 | `icon_ultimate`, `icon_ultimate_off` | Under the souls |
| Respawn time | `citadel_hud_top_bar` `.RespawnTimer` | 32 text | `#FE420E`, off-black outline | On the portrait |
| Team souls | `citadel_hud_top_bar` `.TeamNetworth` | 300 wide | Team | Centre, 45 down |
| Clock | `citadel_hud_top_bar` `.GameTime` | 14 text | Followed team (frame) | Centre, above team souls |

## Sides

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Kill feed plates | `citadel_hud_data_feed_info` `.unit_bg` | 36 high, 42 with details | Team, masked by `feed_killer_bg` and `feed_victim_bg` | Left, 200 down (`hud_data_feed` `#EventFeed`) |
| Kill feed names | `citadel_hud_data_feed_info` `.personaName` | 16 text, 200 at most | Off-black on Amber, off-white on Sapphire | On the plates, turned 1° |
| Kill feed portraits | `citadel_hud_data_feed_info` `CitadelHeroImage` | 38 high; helpers 24 round | None; helpers on team colour | Outer ends; helpers below |
| Kill feed souls | `citadel_hud_data_feed_info` `.gold` | 13 text | Off-black on soul green | After the helpers |
| Kill feed cause | `citadel_hud_data_feed_info` `.kill_detail_icons` | Icon 18, crosshair 19, arrow 19 | Off-black | Between the plates |
| Followed player | `hud_spectate_bar` `#spectate_target` | 24 and 14 text | Off-white, light team colour | Top right, 220 wide |
| Camera keys | `hud_spectate_bar` `.keyBind`, `.mouseButtons` | 14 text (frame) | `#FFFFFFAA` | Below the player |
| Damage report | `hud_damage_report` `.Header` | Header 70 high, 45 portrait; 350 wide (frame) | `#10130D90` header | Right edge, 250 down (frame) |
| Damage bars | `hud_damage_report` `.DamageRatioProgressBar` | 31 high (frame) | Gun `#AF731D`/`#875100`, spirit `#8A55B3`/`#5A3593` | Rows of the report |

## Bottom of the screen

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Health bar | `hud_health` `#health_bar`, `#health_bar_frame` | 68×220, at 120% (frame) | Team fill textures, `#CC340A` for lost health | Left of centre, turned 20° (frame) |
| Health numbers | `hud_health_container` `#HealthRegenAndTotal` | 38 and 17 text (frame) | Off-white on `health_backer` | Right of the bar |
| Recent damage | `hud_health_container` `.recentDamageCounterLabel` | 16 text at 120% | `#D74949` | Below the numbers |
| Regeneration | `hud_health` `.regen_container` | 10 text at 120% | Off-white | Top of the bar |
| Gun, spirit, vitality | `citadel_hud_player_stats` `.core_stat` | 80×80 | `core_weapon_icon`, `core_spirit_icon`, `core_armor_icon` | Bottom left |
| Investment bars | `citadel_hud_item_bar_graph` `.modsProgressBar` | 14×40 (frame) | Kind of the item | Right of each stat |
| Level | `citadel_hud_player_level` `.SoulsLevelImages` | 60×60, 28 text | `spirit_jar_frame`, `spirit_jar_fill` | Bottom left |
| Souls | `hud_gold_and_ap_container` `#CurrentGoldAmount` | 32 text, 36 icon, 14 label | Off-white, label in soul green | Right of the level |
| Items | `citadel_mods_purchased_panel`, `citadel_shop_mod_icon` | 54 cells, 7 gap (frame) | Card colour of the item kind | Bottom left, two rows of six |
| Abilities | `hud_abilities` `.button_container` | 70 disc, 90 apart (frame) | Team ring, `ability_static_frame` | Bottom centre, middle two raised |
| Ability points | `citadel_hud_ability_upgrade_pips` | 24 text (frame) | `#69E799` | Under the abilities |
| Minimap | `hud_minimap`, `hud` `#minimap_persp` | 360 map in a 440 panel | Black plate from `minimap` | Bottom right |
| View cone | `hud_minimap` `.client_cone_fov` | 65% of the map | Team | Followed hero |

## Playback bar

| Element | Panorama source | Size | Colour | Position |
| --- | --- | --- | --- | --- |
| Bar | `replay/citadel_hud_replay` `#PlaybackControls` | 60 high (frame) | `#252727EE` | Bottom, full width |
| Play | `replay/citadel_hud_replay` `#PlayButton` | 44×44 | `#576886AA`, icon `#8199C5` | Middle of the controls |
| Skip buttons | `replay/citadel_hud_replay` `.JumpButton` | 32×32, 18 icon | As play | Either side of play |
| Track | `replay/citadel_hud_replay_scrubber` `#SliderTrack` | 8 high | `#576886CC` | Right of the controls |
| Event marks | `replay/citadel_hud_replay_scrubber` `.EventMarker` | 3×15 | Deaths `rgb(225, 75, 75)` | On the track |

## Not from the game

- The timers beside the minimap follow a community HUD mod. The game has no such list.
- The crosshair and hit marker are drawn in code. The game ships no texture for either of the common ones.
- Active effects under the top bar, the review tools, the orbit camera's name plates and the start screen belong to the viewer.
- Labels the game sets in its licensed sans-serif use Valve Oracle Medium.
- Narrow and short windows, which the game does not have, scale the top bar to fit and stack the rest.
