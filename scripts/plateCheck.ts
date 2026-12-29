import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

import type { Objective, Replay, UnitTarget } from '../src/replay/types.ts';
import { castRoom, createUnitPlates, easeAnchor, heroAnchor, heroPlateBox, hudRow, indicatorStep, nameFade, neutralBounty, plateOpacity, plateScale, statusOf } from '../src/viewer/plates.ts';
import { blowsTo, hurtFor, isLowHealth, recentLoss, soulCounts, soulsShown } from '../src/viewer/vitals.ts';

class Element {
  className = '';
  textContent = '';
  hidden = false;
  classList = { toggle() {} };
  dataset: Record<string, string> = {};
  vars: Record<string, string> = {};
  style = { setProperty: (name: string, value: string) => { this.vars[name] = value; } };
  children: Element[] = [];
  append(...children: Element[]) { this.children.push(...children); }
  appendChild(child: Element) { this.children.push(child); return child; }
  setAttribute() {}
}

export function checkPlates() {
  const bar = heroPlateBox(220, 404, 0.215, 390, true, 0, 1, 0);
  assert.ok(bar.left <= 213 && bar.right >= 230 && bar.top <= 395 && bar.bottom >= 399, 'the whole narrow-screen health bar is reserved');
  assert.ok(bar.top > 381, 'the space above the health bar remains available');
  const casting = heroPlateBox(220, 404, 0.215, 390, true, 52, 1, 76);
  assert.ok(casting.left <= 189 && casting.right >= 251 && casting.top <= 369 && casting.bottom >= 399, 'protect the cast and name above the health bar');
  assert.ok(heroPlateBox(383, 404, 0.215, 390, true, 0, 1, 76).left < 324, 'a cast shifted in from the right keeps its room');
  assert.deepEqual(castRoom(0, 390), [191, 191]);
  assert.deepEqual(castRoom(-0.8, 390), [35, 347], 'leave room for a cast beside the left edge');
  assert.deepEqual(castRoom(0.9, 400), [376, 16], 'leave room beside the right edge');
  assert.deepEqual(castRoom(-1.2, 390), castRoom(0, 390), 'do not pin offscreen casts to the edge');
  assert.deepEqual([0, 800, 5000].map(plateScale), [0.2, 1, 1], 'panels shrink up close only');
  assert.deepEqual([4000, 4100, 4200, 9000].map(d => plateOpacity(d)), [1, 0.5, 0, 0]);
  assert.deepEqual([900, 1000, 1400].map(nameFade), ['near', 'fading', 'faded']);
  assert.deepEqual([1999, 2000, 3000, 5000, 10000].map(d => indicatorStep(d, false)), [undefined, 'near', 'far', 'very-far', 'extreme']);
  assert.deepEqual([9999, 10000].map(d => indicatorStep(d, true)), [undefined, 'extreme'], 'a hero in sight keeps the health bar');
  assert.equal(heroAnchor(1, 40), 75);
  assert.equal(heroAnchor(1, 80), 96);
  assert.equal(heroAnchor(84, 80), 128, 'the hero file overrides the head');
  assert.ok(easeAnchor(90, 91, 0.1) < 90.2 && easeAnchor(90, 60, 0.1) < 62, 'a nod barely moves the panel, a crouch does at once');
  for (const elapsed of [0, -1 / 64, 0.5, Infinity]) {
    assert.equal(easeAnchor(90, 112, elapsed), 112, 'a paused redraw or seek uses the current head position immediately');
  }
  assert.equal(hudRow(450, 900), 450, 'marks at the crosshair stay in place');
  assert.ok(hudRow(100, 900) < 100 && hudRow(800, 900) > 800);

  const weak = statusOf({ kind: 'Neutral', npc: 'neutral_specimen_weak', team: -1 });
  assert.equal(weak.name, 'Specimen I');
  assert.deepEqual([0, 59, 312].map(clock => neutralBounty(weak, clock)), [43, 43, 46]);
  assert.equal(statusOf({ kind: 'Guardian', team: 0 }).name, 'Guardian', 'a demo without unit names still has the kind');

  assert.ok(isLowHealth({ health: 200, maxHealth: 1000 }) && !isLowHealth({ health: 201, maxHealth: 1000 }));
  assert.ok(isLowHealth({ health: 275, maxHealth: 2750 }) && !isLowHealth({ health: 0, maxHealth: 1000 }));
  const blows = [{ tick: 10, damage: 30 }, { tick: 20, damage: 20 }];
  assert.deepEqual([9, 10, 20, 39, 100].map(tick => recentLoss(blows, tick, 64, 100)), [0, 30, 50, 50, 0], 'loss adds up, holds and drains');
  const draining = recentLoss(blows, 44, 64, 100);
  assert.ok(draining > 0 && draining < 50);
  assert.deepEqual([9, 10, 25, 36].map(tick => hurtFor(blows, tick, 64, 0.25)), [undefined, 0, 15 / 64, undefined], 'hits close together count as one');

  const hit = { attacker: 1, victim: 0, kind: 'Gun damage' as const };
  assert.deepEqual(blowsTo({ incoming: [{ ...hit, tick: 3, damage: 5 }, { ...hit, tick: 9, damage: 0 }],
    absorptions: [{ ...hit, tick: 2, amount: 8, damage: 0 }, { ...hit, victim: 1, tick: 4, amount: 8, damage: 0 }] }, 0),
  [{ tick: 2, damage: 8 }, { tick: 3, damage: 5 }], 'shields count as health');

  assert.deepEqual(soulCounts([0, 600, 600], 1, 64, 1), [], 'the initial balance is already available at replay start');
  const opening = soulCounts([0, 600, 620, 660], 2, 64, 5);
  assert.equal(opening.length, 1);
  assert.equal(soulsShown(opening[0], 6), 620, 'the first award in a clip counts from its playable balance');
  assert.equal(soulsShown(opening[0], 60), 660);

  const balance = [100, 100, ...Array<number>(100).fill(600), ...Array<number>(20).fill(700), ...Array<number>(60).fill(705)];
  const runs = soulCounts(balance, 1, 64);
  const souls = (tick: number) => soulsShown(runs.findLast(run => run.tick <= tick)!, tick);
  assert.deepEqual([2, 27, 53, 54, 101, 102, 121].map(souls), [100, 344, 598, 600, 600, 600, 637]);
  assert.equal(souls(122), 639, 'a new change counts on from what is shown');
  assert.equal(runs[2].ticks, 64 * (0.125 + 0.675 * 70 / 470), 'the change before sets the pace');
  assert.equal(souls(140), 705);

  const states = (...list: number[][]) => list.map(([tick, health, maxHealth, x]) => ({ tick, health, maxHealth, x, y: 0, z: 0 }));
  const tower: UnitTarget = { handle: 18, kind: 'Guardian', team: 1, height: 100, until: 80, states: states([2, 1000, 1000, 0], [3, 400, 1000, 0]) };
  const patron: UnitTarget = { ...tower, handle: 19, kind: 'Patron' };
  const sleeper: UnitTarget = { ...tower, handle: 20, kind: 'Shrine', states: states([2, 1, 1, 0]) };
  const objective = (target: UnitTarget): Objective => ({
    target, kind: target.kind as Objective['kind'], team: 1, x: 0, y: 0, z: 0, yaw: 0, spawnTick: 2, destroyedTick: 60, invulnerable: [{ tick: 2, on: true }, { tick: 10, on: false }],
  });
  const camp: UnitTarget = {
    handle: 7, kind: 'Neutral', npc: 'neutral_specimen_weak', team: -1, height: 48, until: 40, states: states([3, 147, 147, 120], [5, 85, 147, 130], [30, 0, 147, 130]),
  };
  const replay = {
    tickRate: 64, ticksPerSample: 4, unitStride: 2, clock: new Float32Array(30).fill(130), objectives: [tower, patron, sleeper].map(objective), neutrals: [camp],
  } as unknown as Replay;

  const previous = globalThis.document;
  Object.assign(globalThis, { document: { createElement: () => new Element(), fonts: { load: () => new Promise(() => {}) } } });
  try {
    const labels = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 4, 20000);
    const frustum = new THREE.Frustum();
    const look = (z: number, x = 0) => {
      camera.position.set(x, 0, z);
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    };
    look(1000);
    let traces = 0;
    const update = createUnitPlates(replay, labels, team => `team${team}`);
    const shown = (tick: number, { clear = true, orbit = false, followed = 0, advancing = true } = {}) => {
      traces = 0;
      update(tick, orbit ? null : camera, frustum, 500, (_origin, _direction, far) => {
        traces++;
        return clear ? far : 5;
      }, followed, advancing);
      return (labels.children as CSS2DObject[]).filter(label => label.visible)
        .map(({ element, position }) => ({ element: element as unknown as Element, position }));
    };
    const kinds = (list: ReturnType<typeof shown>) => list.map(({ element }) => element.dataset.kind).sort();
    assert.deepEqual(kinds(shown(1)), [], 'nothing has spawned');
    assert.deepEqual(kinds(shown(2)), ['Guardian'], 'neither a Patron nor a dormant Shrine has a plate');
    assert.deepEqual(kinds(shown(3, { clear: false })), ['Guardian'], 'a plate behind cover fades instead of blinking');
    assert.deepEqual(kinds(shown(12, { clear: false })), [], 'plates do not show through walls');
    shown(2);
    assert.deepEqual(kinds(shown(3, { clear: false, advancing: false })), [], 'a short seek behind cover matches a direct seek');
    assert.deepEqual(kinds(shown(4, { clear: false })), [], 'resuming cannot restore a stale plate');
    assert.deepEqual([kinds(shown(2)), kinds(shown(2, { clear: false, followed: 1 }))], [['Guardian'], []], 'another hero sees for themselves');
    assert.deepEqual(kinds(shown(3, { orbit: true })), [], 'orbit stays clear');
    assert.deepEqual(kinds(shown(3)), ['Guardian', 'Neutral']);

    const part = (tick: number, kind: string) => {
      const { element, position } = shown(tick).find(({ element }) => element.dataset.kind === kind)!;
      const [plate] = element.children;
      const [name, vitals, bounty] = plate.children;
      const [, bar] = vitals.children;
      return { x: position.x, z: position.z, name: name.textContent, bounty, seen: Number(plate.vars['--seen']), team: element.vars['--team'],
        fill: parseFloat((bar.children[0].children[0].style as unknown as { width: string }).width) };
    };
    const guardian = part(3, 'Guardian');
    assert.deepEqual([guardian.name, guardian.team, guardian.fill, guardian.z], ['Guardian', 'team1', 40, 250], 'objective damage without a hero hit');
    assert.ok(guardian.bounty.hidden && guardian.seen < part(12, 'Guardian').seen, 'an invulnerable unit is faint');
    const neutral = part(3, 'Neutral');
    assert.deepEqual([neutral.name, neutral.x, neutral.bounty.textContent], ['Specimen I', 120, '44']);
    assert.equal(part(4, 'Neutral').x, 125, 'the plate follows the unit between its recorded places');
    assert.ok(Math.abs(part(5, 'Neutral').fill - 100 * 85 / 147) < 0.01, 'the bar shows the remaining health');
    assert.deepEqual(kinds(shown(30)), ['Guardian'], 'a dead unit loses its plate');
    assert.deepEqual(kinds(shown(60)), [], 'a destroyed objective loses its plate');
    assert.equal(part(3, 'Neutral').name, 'Specimen I', 'rewinding restores the plate');
    const plates = labels.children.length;
    for (const tick of [1, 3, 60, 3]) shown(tick);
    assert.equal(labels.children.length, plates, 'plates are reused');
    look(1300);
    assert.deepEqual(kinds(shown(3)), ['Guardian'], 'neutrals only show their health nearby');
    look(1000, 800);
    assert.deepEqual([kinds(shown(3)), traces], [['Guardian'], 1], 'a plate stays until all of it has left the view');
    look(1000, 2000);
    assert.deepEqual([kinds(shown(3)), traces], [[], 0], 'nothing beside the view is traced');
  } finally {
    Object.assign(globalThis, { document: previous });
  }
}
