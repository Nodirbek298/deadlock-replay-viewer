import { ADDITIVE, BLEND, MASK, MASK_BLEND, MASK_CONSTANT, MODEL_SPACE, SAMPLE, createTask, createTasks } from '../replay/recipe.ts';
import type { PoseTask } from '../replay/recipe.ts';
import type { HeroPose } from '../replay/timeline.ts';
import { PARRY } from '../replay/types.ts';
import type { HeroTrack } from '../replay/types.ts';
import type { ClipLibrary } from './library.ts';
import { CURRENT } from './tasks.ts';

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smoothstep = (value: number) => clamp(value) ** 2 * (3 - 2 * clamp(value));

/** Seconds the game takes to blend an action in, and out again. */
const FADE_IN = 0.1;
const FADE_OUT = 0.2;
const SHOT_FADE_OUT = 0.3;

/** Clips whose names say nothing about the ability that plays them, as seen in recordings. */
const ABILITY_CLIPS: Record<string, string> = {
  ability_artist_tether: 'ability_still_life_painting', ability_artist_homingbrush: 'ability_living_ink_start',
  ability_artist_rollingprojectile: 'ability_inkwash_run', ability_artist_bamboogrove: 'ability_masterwork',
  ability_bookworm_aoemagic: 'ability_excalibur_cast', ability_bookworm_dragonfire: 'throw',
  ability_bookworm_knightcharge: 'ability_knights_charge', ability_chessmaster_forkpiece: 'ability_rook',
  ability_chessmaster_knightbuff: 'ability_knight_end', ability_chessmaster_queen: 'ability_queen_end',
  ability_chessmaster_throwbishop: 'ability_bishop_end', ability_doorman_bomb: 'ability_call_bell_haspath',
  ability_doorman_doorway: 'ability_doorway_haspath', ability_doorman_hotel: 'ability_hotel_guest',
  ability_doorman_luggage_cart: 'ability_luggage_cart_run', ability_familiar_ability01: 'ability_naptime_start',
  ability_familiar_ability02: 'ability_hit_the_sack_toss', ability_familiar_attach: 'ability_tag_along_start',
  ability_familiar_helpinghands: 'ability_stand_cast', ability_flame_dash: 'ability_flame_dash',
  ability_health_swap: 'lifesteal_cast', ability_incendiary_projectile: 'incendiary_napalm_throw',
  ability_life_drain: 'lifedrain_cast', ability_priest_beartrap: 'ability_trap_kick_run',
  ability_priest_weaponswap: 'ability_crossbow_start', ability_punkgoat_blasted: 'ability_capricious',
  ability_punkgoat_goatflip: 'ability_goat_ram_intro', ability_punkgoat_tether: 'ult_intro_throw_bat_in_air',
  ability_punkgoat_ult: 'ability_retaliate_intro', ability_ratking_ratarmor: 'ability_ratty_guard',
  ability_ratking_ratnibble: 'ability_nibble', ability_ratking_scrap_grenade: 'ability_scrap_grenade_toss_run',
  ability_ratking_standard_bearer: 'ability_bearer_start', ability_unicorn_luminousstrike: 'ability_luminous_flux_running',
  ability_unicorn_radiantblast: 'ability_unicorn_radiant_blast', ability_warden_crowd_control: 'throw',
  ability_warden_lock_down: 'throw', ability_warden_riot_protocol: 'ability_last_stand_casting_loop',
  ability_werewolf_kickflip: 'ability_boot_kick_start', ability_werewolf_netshot: 'ability_entangling_bola_haspath',
  ability_werewolf_transformation: 'ability_lycan_curse', ability_werewolf_unloadgun: 'ability_slam_fire_start',
  citadel_ability_bebop_laser_beam: 'hyperbeam_charge', citadel_ability_bull_charge: 'ability_charge_precast',
  citadel_ability_bull_heal: 'syphon_stand_idle', citadel_ability_bull_leap: 'ability_leap_upwards',
  citadel_ability_chrono_kinetic_carbine: 'ability_kinetic_carbine_charging', citadel_ability_chrono_swap: 'ability_paradoxical_swap_cast',
  citadel_ability_fissure_wall: 'ability_wall_toss', citadel_ability_mobile_resupply: 'ability_sentry_toss',
  citadel_ability_rocket_barrage: 'ability_heavybarrage_start', citadel_ability_shieldedsentry: 'ability_sentry_toss',
  citadel_ability_shiv_killing_blow: 'ability_shiv_killingblow_leap', citadel_ability_static_charge: 'throw',
  citadel_ability_tengu_airlift: 'falling_grace_attached_intro', mirage_fire_beetles: 'ability_scarab_1',
  mirage_sand_phantom: 'ability_djinnsmark', synth_pulse: 'ability_enchant_satchel_start',
};

interface Motion {
  /** Shares of the pose that a zipline, or a dash, roll or climb with the whole body, takes up. */
  riding: number;
  body: number;
  sliding: number;
  aloft: number;
  moving: number;
  reload: number;
  guard: number;
}

/**
 * The hero's own clips for what it is doing, over the way it moves, for replays without a recording of the animation
 * that the exported clips can answer.
 */
export function actionTasks(library: ClipLibrary, { moves }: HeroTrack, sampleSeconds: number) {
  const list = createTasks();
  const numbers = new Map<string, number>();
  library.clips.forEach((clip, i) => { if (clip && !numbers.has(clip.name)) numbers.set(clip.name, i); });
  const masks = new Map(library.maskNames.map((name, i) => [name.toLowerCase(), i]));
  /** The first of these the hero has. Some put the name of the hero in front. */
  function find(...names: string[]) {
    for (const name of names) if (numbers.has(name)) return numbers.get(name)!;
    return library.clips.findIndex((clip) => clip && names.some((name) => clip.name.endsWith('_' + name)));
  }

  const aim = find('aim_weapon_idle', 'aim_weapon_idle_center', 'aim_idle');
  const aimUp = find('aim_weapon_idle_up', 'aim_weapon_idle_high', 'aim_idle_up');
  const aimDown = find('aim_weapon_idle_down', 'aim_weapon_idle_low', 'aim_idle_down');
  const shoot = find('shoot_idle', 'weapon_shoot', 'aim_weapon_shoot_idle', 'shoot_idle_r', 'shoot_idle_right', 'shoot_alt_idle',
    'shoot_brush_forward', 'shoot_idle_loop', 'idle_shoot');
  const reload = find('reload_idle', 'reload_stand_idle', 'reload_run');
  const rounds = [find('reload_idle_start'), find('reload_idle_round'), find('reload_idle_end')];
  const parry = find('parry', 'parry_idle', 'parry_to_idle');
  const windup = find('melee_start', 'melee_in_air_start');
  const lunge = find('melee_dash');
  const strike = find('melee_hit');
  const quick = find('melee_quick_1', 'melee_quick_4');
  const throwing = find('throw', 'item_throw');
  const prepare = find('cast_start', 'generic_cast_start', 'cast_channeling_start', 'generic_cast');
  const channel = find('cast_channeling_loop', 'generic_cast_channeling_loop', 'cast_loop');
  const release = find('cast_end', 'generic_cast_end', 'cast_channeling_end');
  const flinches = ['back', 'right', 'left'].map((side) => find(`flinch_${side}`, `flinch_melee_${side === 'back' ? 'mid' : side}_add`));

  const abilities = new Map<string, number>();
  function abilityClip(ability: string) {
    let clip = abilities.get(ability);
    if (clip === undefined) {
      const name = ability.replace(/^(citadel_)?(ability_)?/, '');
      const stems = ['ability_' + name, 'ability_' + name.replace(/^[^_]+_/, ''), name];
      clip = [ABILITY_CLIPS[ability], ...['', '_cast', '_start'].flatMap((end) => stems.map((stem) => stem + end))]
        .map((candidate) => numbers.get(candidate)).find((index) => index !== undefined) ?? -1;
      abilities.set(ability, clip);
    }
    return clip;
  }

  function push(type: number, a = 0, b = 0) {
    const task = list.tasks[list.count] ??= createTask();
    task.type = type;
    task.a = a;
    task.b = b;
    task.weight = 1;
    task.maskCount = 0;
    list.count++;
    return task;
  }

  /** The bone masks of an action for standing, moving, being in the air and sliding, and how much of each the pose has. */
  const bodyParts = (...names: string[]) => names.map((name) => masks.get(name));
  const sides = (action: string) => bodyParts(...['idle', 'haspath', 'inair', 'slide'].map((side) => `${action}_${side}`));
  const upperBody = (name: string) => bodyParts('', name, name, name);
  const reloadParts = sides('reload');
  const shootParts = sides('shoot');
  const castParts = upperBody('cast_upperbody');
  const meleeParts = upperBody('melee_upperbody');
  const parryParts = bodyParts('parry_upperbody', 'parry_upperbody', 'parry_upperbody', 'parry_upperbody');
  const stance = [1, 0, 0, 0];

  function addMask(task: PoseTask, type: number, a: number, b: number, weight: number) {
    const mask = task.masks[task.maskCount++] ??= { type, a, b, weight };
    mask.type = type;
    mask.a = a;
    mask.b = b;
    mask.weight = weight;
  }

  function cover(task: PoseTask, parts: (number | undefined)[]) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) {
      if (stance[i] <= 0) continue;
      total += stance[i];
      const under = task.maskCount - 1;
      addMask(task, parts[i] === undefined ? MASK_CONSTANT : MASK, parts[i] ?? 0, 0, 1);
      if (under >= 0) addMask(task, MASK_BLEND, under, under + 1, stance[i] / total);
    }
  }

  function layer(clip: number, seconds: number, weight: number, parts?: (number | undefined)[]) {
    if (clip < 0 || weight <= 0) return;
    const { additive, seconds: length } = library.clips[clip]!;
    const under = list.count - 1;
    const sample = push(SAMPLE);
    sample.clip = clip;
    sample.phase = clamp(seconds / length);
    const task = push(additive ? ADDITIVE : MODEL_SPACE, under, under + 1);
    task.weight = weight;
    if (parts && !additive) cover(task, parts);
  }

  const length = (clip: number) => library.clips[clip]?.seconds ?? 0;
  const swell = (age: number, left: number) => clamp(age / FADE_IN) * clamp(left / FADE_OUT);

  /** Seconds since the parry that is held, or was a moment ago, began. */
  function sinceParry(sample: number) {
    const now = Math.floor(sample);
    let i = now;
    while (i > 0 && !(moves[i] & PARRY) && (now - i) * sampleSeconds < FADE_OUT) i--;
    while (i > 0 && (moves[i - 1] & PARRY)) i--;
    return (sample - i) * sampleSeconds;
  }

  return (pose: HeroPose, { riding, body, sliding, aloft, moving, reload: reloading, guard }: Motion) => {
    list.count = 0;
    push(CURRENT);
    const free = (1 - riding) * (1 - body);
    stance[0] = Math.max(0, 1 - riding - body - sliding - aloft - moving);
    stance[1] = moving;
    stance[2] = aloft;
    stance[3] = sliding;
    if (aim >= 0 && free) {
      const under = list.count - 1;
      const level = push(SAMPLE);
      level.clip = aim;
      level.phase = clamp(0.5 + pose.turn / 180);
      const tilted = pose.pitch < 0 ? aimUp : aimDown;
      if (tilted >= 0) {
        const tilt = push(SAMPLE);
        tilt.clip = tilted;
        tilt.phase = level.phase;
        push(BLEND, under + 1, under + 2).weight = clamp(Math.abs(pose.pitch) / 90);
      }
      push(ADDITIVE, under, list.count - 1).weight = free;
    }

    const { melee, sinceCast, windupSeconds = 0, channelSeconds = 0, reloadPhase, sinceShot, sinceShotBefore = Infinity } = pose;
    const kicks = !!library.clips[shoot]?.additive;
    const firing = free * (1 - guard);
    if (shoot >= 0 && !kicks) {
      const recoil = (since: number, weight: number) =>
        layer(shoot, since, firing * weight * smoothstep((length(shoot) - since) / SHOT_FADE_OUT), shootParts);
      recoil(sinceShotBefore, 1);
      recoil(sinceShot, clamp(sinceShot / FADE_IN));
    }
    if (reloadPhase !== undefined || reloading) {
      const cycle = pose.reloadCycle ?? 0;
      const stepped = rounds[1] >= 0 && reload < 0;
      const clip = !stepped ? reload : cycle < 1 ? rounds[0] : reloadPhase !== undefined && reloadPhase > 0.95 ? rounds[2] : rounds[1];
      layer(clip, (stepped ? cycle % 1 : reloadPhase ?? 1) * length(clip), reloading * free, reloadParts);
    }
    if (kicks) layer(shoot, sinceShot, firing * clamp((length(shoot) - sinceShot) / 0.05));

    if (pose.ability) {
      const named = abilityClip(pose.ability);
      const own = named < 0 && pose.throw ? throwing : named;
      const held = sinceCast - channelSeconds;
      if (own >= 0) layer(own, sinceCast, free * swell(sinceCast, Math.max(length(own), channelSeconds) - sinceCast), castParts);
      else {
        const weight = free * swell(sinceCast + windupSeconds, Math.max(length(release), FADE_IN + FADE_OUT) - held);
        if (windupSeconds) layer(prepare, sinceCast + windupSeconds, weight, castParts);
        if (channelSeconds) layer(channel, sinceCast % (length(channel) || 1), weight * clamp(sinceCast / FADE_IN), castParts);
        layer(release, held, weight * (windupSeconds + channelSeconds ? clamp(held / FADE_IN) : 1), castParts);
      }
    }

    if (melee && free) {
      const { start, end, light } = melee;
      const now = pose.seconds;
      const weight = free * swell(now - start, end - now);
      if (light) layer(quick, now - start, weight, meleeParts);
      else {
        layer(windup, now - start, weight);
        layer(lunge, now - melee.lunge, weight * clamp((now - melee.lunge) / FADE_IN));
        layer(strike, now - melee.strike, weight * clamp((now - melee.strike) / FADE_IN));
      }
    }
    if (guard) layer(parry, sinceParry(pose.sample), guard * free, parryParts);

    const age = pose.sinceMeleeHit ?? Infinity;
    if (age < 1) {
      const across = Math.sin(pose.hitDirection ?? 0);
      const clip = Math.abs(across) < 0.7 ? flinches[0] : across > 0 ? flinches[2] : flinches[1];
      if (clip >= 0 && age < length(clip)) layer(clip, age, 1);
    }
    return list;
  };
}
