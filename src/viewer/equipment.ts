import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';

const FULL_AMMO = 1n << 6n;
const GROUPS: Record<string, bigint> = {
  mcginnisturret_carry: 1n << 4n,
  mcginnishealing_canister: 1n << 6n,
  ivyvines: 1n << 4n,
  doormanreload_door: 2n,
  doormanparry_door: 4n,
  artistjar: 2n,
  familiar_wippillow: 1n,
  familiar_wipballoon: 2n,
  familiar_wiphead: 1n,
  familiar_wiphead_eyes_closed: 2n,
  chessmasterw_board_piece_extra_n: 2n,
  chessmasterw_board_piece_extra_b: 4n,
  chessmasterw_board_piece_extra_q: 8n,
  gigawatt_prisonergun: 1n,
  gigawatt_prisonerskeleton: 6n,
  bebopbebop_hand: 2n,
  bebopbebop_forearm: 8n,
  bebopbebop_gun_base_model: 16n,
  bebopbebop_gun_front_model: 64n,
  priestprimary_weapon_drum_only: 1n,
  prieststake_only: 2n,
};

// Each model has its own mesh group order. Only bind known variants.
export function meshGroupBit(name: string) {
  if (name === 'doormandoorman_4') return 6n;
  if (name === 'ratkingammo_full') return FULL_AMMO;
  const ammo = /^ratkingammo_(0[1-9]|1[0-8])$/.exec(name);
  if (ammo) return 1n << BigInt(25 - Number(ammo[1]));
  const guard = /^ratkingrattyguard_([a-g])_model/.exec(name);
  if (guard) return 1n << BigInt(26 + 2 * 'abcdefg'.indexOf(guard[1]));
  if (name.startsWith('ratkingratking_sewer_lid_model')) return 2n;
  if (name.startsWith('ratkingratking_banner_model')) return 4n;
  const minion = /^ratkingratking_minion([012])_model/.exec(name);
  if (minion) return 8n << BigInt(minion[1]);
  const group = name.replace(/_\d+$/, '');
  return Object.hasOwn(GROUPS, group) ? GROUPS[group] : 0n;
}

// Picker models, unbound props and duplicate costumes otherwise overlap the playable mesh.
const UNUSED = /head_ui|_hero_picker|head_title|chrono_gun_on_hip|^viscousinflated_|infernoflask_in_hand_|^artistjar_[12]$|^priestshoulder_armor_nocross|^punkgoatpunkgoat_(head|bat)_jitter/;
const REM_DUPLICATES = /^familiar_wip(8inf_body|8inf_clothes_no_shirt|static_ui_shirt|clothes_[12]$)/;

export function createEquipment(model: THREE.Object3D) {
  const variants: { object: THREE.Mesh; bit: bigint; initial: boolean }[] = [];
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const { name } = object;
    if (UNUSED.test(name) || REM_DUPLICATES.test(name)) {
      object.visible = false;
      return;
    }
    const bit = meshGroupBit(name);
    if (!bit) return;
    const initial = bit === 1n || name === 'ratkingammo_full' || /^bebopbebop_(hand|forearm)$/.test(name);
    variants.push({ object, bit, initial });
  });

  const rifle = model.getObjectByName('werewolfprimary_weapon_only');
  let previous: bigint | undefined | null = null;
  return ({ meshMask, sinceDeath, alternateForm }: HeroPose) => {
    if (rifle) rifle.visible = !alternateForm;
    if (Number.isFinite(sinceDeath)) meshMask = undefined;
    if (meshMask === previous) return;
    previous = meshMask;
    for (const { object, bit, initial } of variants) {
      object.visible = meshMask === undefined ? initial : !!(meshMask & bit);
    }
  };
}
