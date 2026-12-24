import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

import type { Fight } from '../replay/fights.ts';
import { applyCameraLag, cameraAt, verticalFov } from '../replay/zoom.ts';
import { heroTimeline, lastAtOrBefore, ultimateAt, ziplineTeams } from '../replay/timeline.ts';
import { createHeroModel, createObjectiveModel, grounded, HERO_ORDER, load, objectiveUrl, trooperUrl, XRAY_ORDER } from './heroModel.ts';
import type { HeroModel, ObjectiveModel } from './heroModel.ts';
import { createDamageOverlay } from './damage.ts';
import { createObjectivePose } from './objectives.ts';
import { labelFor } from './labels.ts';
import { updateOrbit } from './frames.ts';
import { createHits } from './hits.ts';
import { createDashTrails } from './dashTrails.ts';
import { createModifierVisuals } from './modifierVisuals.ts';
import { createShots } from './shots.ts';
import { createSnowfall } from './snow.ts';
import { createTimeWalls } from './timeWalls.ts';
import { createTroopers } from './troopers.ts';
import { createBeamMaterial } from './zipline.ts';
import { createVitals, type Nameplate } from './vitals.ts';
import { MAX_PIXEL_RATIO, ORBIT_FOV, OVERVIEW_HAZE } from './stage.ts';
import type { Stage } from './stage.ts';
import { orbitClearance, shoulderDistance } from './walls.ts';
import type { createWalls } from './walls.ts';
import type { Objective, Replay, Team } from '../replay/types.ts';

const TEAM_COLORS = ['#d4860b', '#4d75c3'];
export const teamColor = (team: Team) => TEAM_COLORS[team] ?? '#aab1bd';

const FOLLOW_DISTANCE = 1800;
// Behind a hero the camera sees down streets but not across the whole map; haze hides where drawing stops.
const SHOULDER_HAZE: [number, number] = [900, 9300];
// Behind a hero's shoulder, other heroes' labels show within this range, about as far as they can be made out.
const LABEL_RANGE = 3500;
const LABEL_HEIGHT = 240;
// When frames keep arriving slower than SLOW_FRAME ms, well after the CPU finished its part, the GPU
// is behind and the resolution drops a step; after a run of frames faster than FAST_FRAME it rises.
const MIN_PIXEL_RATIO = 1;
const PIXEL_RATIO_STEP = 0.15;
const SLOW_FRAME = 24;
const FAST_FRAME = 18;
const GPU_BEHIND = 6;
const SLOW_RUN = 30;
const FAST_RUN = 180;
// Longer gaps are a hidden tab or a pause, not a slow frame.
const STALLED = 250;
// Larger than life so heroes stay readable from the overview camera.
const HERO_SCALE = 1.6;
const CAST_SECONDS = 2;
const CHEST_HEIGHT = 110;
// Holds a trooper around its feet, for culling its animation.
const TROOPER_REACH = 150;
// Straight pieces per zipline span.
const CABLE_STEPS = 16;

const TEAM_SUFFIX = ['amber', 'sapphire'];
// Files in public/game/objectives/; those ending in _ differ by team.
const OBJECTIVE_MODELS: Record<string, string> = {
  Guardian: 'guardian',
  Walker: 'walker',
  'Base Guardian': 'base_guardian_',
  Shrine: 'shrine_',
  Patron: 'patron_',
  'Mid Boss': 'midboss',
};
const objectiveModelName = ({ kind, team }: { kind: string; team: Team }) => {
  const name = OBJECTIVE_MODELS[kind] ?? '';
  return name.endsWith('_') ? name + (TEAM_SUFFIX[team] ?? TEAM_SUFFIX[0]) : name;
};

/** Fetches the models that every match uses. */
export function preloadModels() {
  for (const team of [0, 1] as const) {
    load(trooperUrl(team));
    for (const kind in OBJECTIVE_MODELS) load(objectiveUrl(objectiveModelName({ kind, team })));
  }
}

/** Shows a replay on a stage, which it takes over and disposes of with itself. */
export function createView(container: HTMLElement, stage: Stage, replay: Replay, fights: Fight[], onSelect: (hero: number) => void,
  requestDraw: () => void, upperPanels: HTMLElement[], lowerPanels: HTMLElement[]) {
  const { renderer, scene, camera, composer, bloom, fog, world, orbitFocus, orbitDrop, shoulderCut } = stage;
  let frame = 0;
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'labels';
  const damageCanvas = document.createElement('canvas');
  damageCanvas.className = 'damage';
  const damage = damageCanvas.getContext('2d')!;
  container.append(labelRenderer.domElement, damageCanvas);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.addEventListener('change', requestDraw);
  controls.minDistance = 200;
  controls.maxDistance = 60000;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;

  const teamsAt = ziplineTeams(replay.ziplines);
  const a0 = new THREE.Vector3();
  const spans = replay.ziplines.map(({ curve }) => {
    const [a, b, c, d] = [0, 3, 6, 9].map((i) => new THREE.Vector3(curve[i], curve[i + 1], curve[i + 2]));
    const path = new THREE.CubicBezierCurve3(a, b, c, d);
    const span = new Float32Array(CABLE_STEPS * 6);
    const directions = new Float32Array(CABLE_STEPS * 6);
    for (let i = 0; i < CABLE_STEPS * 2; i++) {
      const t = Math.ceil(i / 2) / CABLE_STEPS;
      path.getPoint(t, a0).toArray(span, i * 3);
      path.getTangent(t, a0).toArray(directions, i * 3);
    }
    return { span, directions };
  });
  const cablePositions = new Float32Array(spans.length * CABLE_STEPS * 6);
  const cableColors = new Float32Array(cablePositions.length);
  const cableColor = new THREE.Color();
  let cableTeams: number[];
  let cableSide: Team | undefined;
  const cableAlong = new Float32Array(spans.length * CABLE_STEPS * 2);
  const cableDirections = new Float32Array(cablePositions.length);
  const beamMaterial = createBeamMaterial();
  // A faint copy shows where cables run behind buildings and trees.
  const hiddenCableMaterial = new LineMaterial({ vertexColors: true, linewidth: 2, transparent: true, opacity: 0.3, depthTest: false });
  const cableGeometry = new LineSegmentsGeometry().setPositions(cablePositions).setColors(cableColors);
  const hiddenCables = new LineSegments2(cableGeometry, hiddenCableMaterial);
  cableGeometry.setAttribute('instanceAlong', new THREE.InstancedBufferAttribute(cableAlong, 2));
  const directions = new THREE.InstancedInterleavedBuffer(cableDirections, 6);
  cableGeometry.setAttribute('instanceFrom', new THREE.InterleavedBufferAttribute(directions, 3, 0));
  cableGeometry.setAttribute('instanceTo', new THREE.InterleavedBufferAttribute(directions, 3, 3));
  const cables = new THREE.Mesh(cableGeometry, beamMaterial);
  // Read here rather than on resize, which can come after the first frames.
  cables.onBeforeRender = (renderer) => {
    beamMaterial.uniforms.pixels.value = renderer.domElement.clientHeight || 1080;
  };
  cables.frustumCulled = hiddenCables.frustumCulled = false;
  world.add(cables, hiddenCables);

  function updateCables(tick: number, side?: Team) {
    const teams = teamsAt(tick);
    if (teams === cableTeams && side === cableSide) return;
    cableTeams = teams;
    cableSide = side;
    let offset = 0;
    for (let i = 0; i < spans.length; i++) {
      const { span, directions } = spans[i];
      const team = teams[i];
      if (side !== undefined && team < 0) continue;
      cablePositions.set(span, offset);
      cableDirections.set(directions, offset);
      cableColor.set(team < 0 ? '#9a9a9a' : teamColor(team));
      if (side !== undefined && side !== team) cableColor.multiplyScalar(0.11);
      for (let j = 0; j < span.length; j += 3) cableColor.toArray(cableColors, offset + j);
      for (let j = 0, along = 0; j < span.length; j += 6) {
        const k = (offset + j) / 3;
        cableAlong[k] = along;
        along += Math.hypot(span[j + 3] - span[j], span[j + 4] - span[j + 1], span[j + 5] - span[j + 2]);
        cableAlong[k + 1] = along;
      }
      offset += span.length;
    }
    cableGeometry.instanceCount = offset / 6;
    cableGeometry.attributes.instanceStart.needsUpdate = true;
    cableGeometry.attributes.instanceColorStart.needsUpdate = true;
    cableGeometry.attributes.instanceAlong.needsUpdate = true;
    directions.needsUpdate = true;
  }

  const objectiveGeometry = new THREE.BoxGeometry(220, 220, 380).translate(0, 0, 190);
  const objectiveRing = new THREE.RingGeometry(170, 200, 64).translate(0, 0, 4);
  const objectives = replay.objectives.map((objective) => {
    const color = new THREE.Color(teamColor(objective.team));
    const pose = createObjectivePose(objective, color, replay.tickRate);
    const block = new THREE.Mesh(objectiveGeometry, new THREE.MeshLambertMaterial({ color: color.clone().multiplyScalar(0.55) }));
    const ring = new THREE.Mesh(objectiveRing, new THREE.MeshBasicMaterial({ color }));
    pose.body.add(block);
    pose.group.add(ring);
    world.add(pose.group);
    const reach = Math.max(700, objective.target?.height ?? 0);
    const entry = { pose, ring, reach, masks: objective.meshMasks, model: null as ObjectiveModel | null };
    createObjectiveModel(objectiveModelName(objective)).then((model) => {
      if (!model || disposed) return;
      block.visible = false;
      pose.body.add(model.object);
      entry.model = model;
      requestDraw();
    });
    return entry;
  });

  // Drawn over the map so fights inside buildings and tunnels stay visible.
  const fightMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, depthTest: false });
  const fightGeometry = new THREE.RingGeometry(0.96, 1, 96);
  const fightRings = fights.map((fight) => {
    const mesh = new THREE.Mesh(fightGeometry, fightMaterial);
    mesh.position.set(fight.x, fight.y, fight.z + 20);
    mesh.scale.setScalar(fight.radius + 300);
    mesh.renderOrder = 2;
    world.add(mesh);
    return mesh;
  });

  // Stands in until the hero's model loads, or for heroes without one.
  const bodyGeometry = new THREE.CapsuleGeometry(42, 76, 4, 12).rotateX(Math.PI / 2).translate(0, 0, 80);
  const visorGeometry = new THREE.BoxGeometry(30, 58, 20).translate(32, 0, 118);
  const visorMaterial = new THREE.MeshLambertMaterial({ color: '#15181e', transparent: true });
  const ringGeometry = new THREE.RingGeometry(50, 66, 32).translate(0, 0, 3);

  let disposed = false;
  // Kept apart from the heroes, so the label renderer walks a dozen labels rather than every bone in the scene.
  const labels = new THREE.Scene();
  world.add(labels);
  const sizes = new WeakMap<Element, DOMRectReadOnly>();
  const bounds = (panels: HTMLElement[]) => panels.map((panel) => panel.getBoundingClientRect()).filter((rect) => rect.height);
  let above: DOMRect[] = [];
  let below: DOMRect[] = [];
  const labelResize = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      if (contentRect.height) sizes.set(target, contentRect);
    }
    above = bounds(upperPanels);
    below = bounds(lowerPanels);
    requestDraw();
  });
  labelResize.observe(container);
  for (const panel of [...upperPanels, ...lowerPanels]) labelResize.observe(panel);
  const heroes = replay.heroes.map((hero, index) => {
    const group = new THREE.Group();
    const color = teamColor(hero.team);
    // Drawn only where the map is in front, so heroes behind buildings and under bridges stay visible.
    const xrayMaterial = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth,
    });
    const xray = new THREE.Mesh(bodyGeometry, xrayMaterial);
    xray.renderOrder = XRAY_ORDER;
    const body = new THREE.Mesh(bodyGeometry, new THREE.MeshLambertMaterial({ color, transparent: true }));
    const visor = new THREE.Mesh(visorGeometry, visorMaterial);
    body.renderOrder = visor.renderOrder = HERO_ORDER;
    const capsule = new THREE.Group().add(body, visor, xray);
    const ring = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color }));
    group.add(capsule, ring);

    const element = document.createElement('button');
    element.className = 'label';
    element.setAttribute('aria-label', 'Watch ' + hero.hero);
    element.style.setProperty('--team', teamColor(hero.team));
    const name = document.createElement('b');
    name.textContent = hero.player || hero.hero;
    const vitals = createVitals();
    const cast = document.createElement('em');
    cast.className = 'cast';
    cast.hidden = true;
    element.append(cast, name, vitals.element);
    element.addEventListener('click', () => onSelect(index));

    const label = new CSS2DObject(element);
    label.center.set(0.5, 1);
    labels.add(label);
    labelResize.observe(element);
    world.add(group);

    const timeline = heroTimeline(replay, index);
    const entry = { hero, group, ring, xrayMaterial, label, element, vitals, cast, timeline, shownCast: '', model: null as HeroModel | null };
    createHeroModel(hero, replay.ticksPerSample / replay.tickRate, HERO_SCALE, xrayMaterial).then((model) => {
      if (!model || disposed) return;
      capsule.visible = false;
      group.add(model.object);
      entry.model = model;
      requestDraw();
    });
    return entry;
  });

  const troopers = createTroopers(replay, world, requestDraw);
  const frustum = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const sight = new THREE.Vector3();
  const spot = new THREE.Vector3();
  const seen = new THREE.Sphere();
  const hits = createHits(replay, world, heroes, teamColor);
  const shots = createShots(replay, world, teamColor, heroes, troopers.muzzle);
  const snow = createSnowfall();
  world.add(snow);
  const updateTimeWalls = createTimeWalls(replay, world, teamColor);
  const updateDashTrails = createDashTrails(replay, world, heroes);
  const updateModifiers = createModifierVisuals(replay, world, heroes);

  let lastFrame = 0;
  let slowFrames = 0;
  let fastFrames = 0;
  const setResolution = (ratio: number) => {
    renderer.setPixelRatio(ratio);
    composer.setPixelRatio(ratio);
    composer.setSize(container.clientWidth, container.clientHeight);
  };
  const adaptResolution = (started: number) => {
    const gap = started - lastFrame;
    lastFrame = started;
    if (gap > STALLED) return;
    const cpu = performance.now() - started;
    slowFrames = gap > SLOW_FRAME && gap - cpu > GPU_BEHIND ? slowFrames + 1 : 0;
    fastFrames = gap < FAST_FRAME ? fastFrames + 1 : 0;
    const ratio = renderer.getPixelRatio();
    const best = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
    if (slowFrames >= SLOW_RUN && ratio > MIN_PIXEL_RATIO) {
      setResolution(Math.max(MIN_PIXEL_RATIO, ratio - PIXEL_RATIO_STEP));
      slowFrames = 0;
    } else if (fastFrames >= FAST_RUN && ratio < best) {
      setResolution(Math.min(best, ratio + PIXEL_RATIO_STEP));
      fastFrames = 0;
    }
  };

  const resize = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = container;
    stage.resize();
    labelRenderer.setSize(clientWidth, clientHeight);
    const scale = Math.min(devicePixelRatio, 2);
    damageCanvas.width = clientWidth * scale;
    damageCanvas.height = clientHeight * scale;
    damage.setTransform(scale, 0, 0, scale, 0, 0);
    hits.material.resolution.set(clientWidth, clientHeight);
    hiddenCableMaterial.resolution.set(clientWidth, clientHeight);
    shots.setResolution(clientWidth, clientHeight);
    requestDraw();
  });
  resize.observe(container);

  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let followed = -1;
  let shoulder = true;
  let overlays = true;
  let wallDistance: ReturnType<typeof createWalls> | null;
  const eye = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const look = new THREE.Vector3();

  /** Puts the camera behind the followed hero's eyes, short of any wall in between. */
  function placeShoulderCamera(tick: number) {
    const hero = heroes[followed];
    const { state } = hero.timeline;
    const view = cameraAt(hero.hero, state.health ? tick : -1, replay.tickRate);
    const fov = verticalFov(view.fov);
    // Preserve the shoulder and reticle together on tall screens without shifting the sightline.
    const framing = THREE.MathUtils.clamp(camera.aspect, 0.42, 1);
    if (camera.fov !== fov || camera.zoom !== framing) {
      camera.zoom = framing;
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    const pitch = THREE.MathUtils.degToRad(state.health ? state.cameraPitch : 22);
    const yaw = THREE.MathUtils.degToRad(state.cameraYaw);
    forward.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
    right.set(Math.sin(yaw), -Math.cos(yaw), 0);
    up.crossVectors(right, forward);
    eye.copy(hero.group.position).setZ(hero.group.position.z + state.viewHeight);
    offset.copy(forward).multiplyScalar(-view.back).addScaledVector(right, view.right).addScaledVector(up, view.up);
    if (state.health) applyCameraLag(replay, hero.hero, tick, offset, framing);
    world.localToWorld(eye);
    look.copy(forward).transformDirection(world.matrixWorld);
    const clearance = Math.max(1, ((hero.model?.rearExtent ?? 0) + Math.abs(view.right)) / view.back);
    const distance = offset.length() * (state.health ? clearance : Math.max(1.55, clearance));
    offset.transformDirection(world.matrixWorld);
    const back = shoulderDistance(wallDistance, eye, offset, distance, camera);
    camera.position.copy(eye).addScaledVector(offset, back);
    const depth = -back * look.dot(offset);
    // Cut just below the feet so the base of a hidden prop cannot stick through the street.
    shoulderCut.set(depth + 42, camera.position.y - eye.y + state.viewHeight + 1);
    camera.lookAt(look.add(camera.position));
  }

  function setViewScale() {
    const close = followed >= 0 && shoulder;
    heroes.forEach((hero) => {
      hero.xrayMaterial.visible = overlays && !close;
    });
    hiddenCables.visible = overlays && !close;
    hits.material.linewidth = close ? 1.25 : 2.5;
    bloom.enabled = close;
    camera.zoom = 1;
    camera.fov = close ? verticalFov() : ORBIT_FOV;
    [fog.near, fog.far] = close ? SHOULDER_HAZE : OVERVIEW_HAZE;
    camera.far = fog.far;
    camera.updateProjectionMatrix();
    controls.enabled = !close;
  }

  const drawDamage = createDamageOverlay(replay, damage, world, camera, teamColor, requestDraw);

  const useMap = () => {
    wallDistance = stage.walls;
    snow.material.uniforms.snowHeight.value = stage.snowHeight;
    shots.setWalls(wallDistance);
    troopers.setWalls(wallDistance);
  };
  useMap();

  const orbitScale = () => THREE.MathUtils.lerp(1 / HERO_SCALE, 1, THREE.MathUtils.smoothstep(controls.getDistance(), 600, FOLLOW_DISTANCE));
  const heroPosition = (index: number) => heroes[index].group.getWorldPosition(target).setY(target.y + 100 * orbitScale());

  return {
    get listener() {
      const { x, y, z } = followed >= 0 && shoulder ? eye : controls.target;
      const m = camera.matrixWorld.elements;
      return { x, y: -z, z: y, rightX: m[0], rightY: -m[2] };
    },

    update(tick: number, playing: boolean) {
      const best = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
      if (!playing && renderer.getPixelRatio() !== best) setResolution(best);
      const started = performance.now();
      const seconds = tick / replay.tickRate;
      const close = followed >= 0 && shoulder;
      for (const entry of heroes) {
        const { group, ring, label, vitals, model, timeline } = entry;
        const cast = timeline.update(tick);
        const { state, pose } = timeline;
        const alive = state.health > 0;
        group.visible = alive || (!!model && Number.isFinite(pose.sinceDeath));
        ring.visible = overlays && alive && !close && grounded(entry.hero.moves[Math.floor(pose.sample)]);
        label.visible = overlays && alive;
        group.position.set(state.x, state.y, state.z);
        group.rotation.z = THREE.MathUtils.degToRad(state.bodyYaw);
        const ultimate = ultimateAt(entry.hero, tick);
        vitals.update(state, !!ultimate?.trained && !ultimate.remaining);

        const shown = cast && tick - cast.tick < CAST_SECONDS * replay.tickRate ? labelFor(cast.ability) : '';
        if (shown !== entry.shownCast) {
          entry.shownCast = shown;
          entry.cast.hidden = !shown;
          if (shown) entry.cast.textContent = shown;
        }
      }

      if (close) {
        placeShoulderCamera(tick);
      } else {
        if (followed >= 0) {
          // Shift camera and orbit target together so the user's orbit around the hero is kept.
          offset.subVectors(heroPosition(followed), controls.target);
          camera.position.add(offset);
          controls.target.copy(target);
        }
        updateOrbit(controls);
      }
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const scale = close ? 1 / HERO_SCALE : orbitScale();
      // Keep orbit framing fixed when a wall passes between the camera and the subject.
      const distance = controls.getDistance();
      const tracking = !close && followed >= 0 && heroes[followed].group.visible;
      const radius = tracking ? 120 * scale * (1 - THREE.MathUtils.smoothstep(distance, FOLLOW_DISTANCE, 2 * FOLLOW_DISTANCE)) : 0;
      orbitFocus.set(distance, radius);
      orbitDrop.value = 0;
      if (radius > 0) {
        const { hero, group, timeline } = heroes[followed];
        if (timeline.state.health > 0 && !grounded(hero.moves[Math.floor(timeline.pose.sample)])) {
          orbitDrop.value = orbitClearance(wallDistance, group.getWorldPosition(spot), radius);
        }
      }
      if (!close) shoulderCut.set(0, 0);
      const { width, height } = labelRenderer.getSize();
      const nameplates: Nameplate[] = [];
      heroes.forEach(({ group, label, model, timeline }, index) => {
        group.scale.setScalar(scale);
        const position = world.localToWorld(spot.copy(group.position));
        const visible = group.visible && (index === followed || frustum.intersectsSphere(seen.set(position, 350)));
        if (model) {
          model.object.visible = model.object.matrixWorldAutoUpdate = visible;
          if (visible) model.animate(timeline.pose, close && index === followed && timeline.state.health ? camera : undefined);
        }
        if (close) label.visible &&= visible && index !== followed && group.position.distanceTo(heroes[followed].group.position) < LABEL_RANGE;
        if (!label.visible) return;
        if (close) {
          if (model?.head) model.head.getWorldPosition(position);
          else position.y += timeline.state.viewHeight;
          const distance = sight.subVectors(position, camera.position).length();
          const projected = label.position.copy(position).applyMatrix4(projection);
          if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) {
            label.visible = false;
            return;
          }
          const covered = wallDistance && wallDistance(camera.position, sight.normalize(), distance) < distance - 8;
          const detail = covered ? 'covered' : distance < 320 ? 'near' : distance > 900 ? 'far' : 'street';
          if (label.element.dataset.detail !== detail) label.element.dataset.detail = detail;
          position.y += 10;
          world.worldToLocal(label.position.copy(position));
        } else {
          label.position.copy(group.position).setZ(group.position.z + LABEL_HEIGHT * scale);
        }
        const size = sizes.get(label.element);
        if (size) {
          const { x, y, z } = spot.copy(label.position).applyMatrix4(world.matrixWorld).applyMatrix4(projection);
          if (Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1) {
            nameplates.push({ x: (1 + x) * width / 2, bottom: (1 - y) * height / 2,
              width: size.width, height: size.height, center: label.center });
          } else label.center.y = 1;
        }
      });
      troopers.update(tick, (position) => frustum.intersectsSphere(seen.set(world.localToWorld(spot.copy(position)), TROOPER_REACH)));

      hits.update(tick, CHEST_HEIGHT * scale);
      shots.update(tick, followed, camera);
      updateTimeWalls(tick);
      beamMaterial.uniforms.seconds.value = seconds;
      updateCables(tick, close ? heroes[followed].hero.team : undefined);
      updateDashTrails(tick);
      updateModifiers(tick);
      snow.visible = close && !!snow.material.uniforms.snowHeight.value;
      snow.material.uniforms.seconds.value = seconds;
      snow.material.uniforms.pixels.value = renderer.domElement.height * camera.zoom;
      if (overlays) drawDamage(tick, close ? followed : -1, CHEST_HEIGHT * scale, { nameplates, above, below, walls: wallDistance });
      for (const { pose, ring, reach, masks, model } of objectives) {
        pose.update(tick);
        ring.visible = overlays && !close;
        if (!model) continue;
        const visible = pose.body.visible && frustum.intersectsSphere(seen.set(world.localToWorld(spot.copy(pose.group.position)), reach));
        model.object.visible = model.object.matrixWorldAutoUpdate = visible;
        if (visible) model.animate(seconds, masks && lastAtOrBefore(masks, tick)?.mask);
      }
      fights.forEach((fight, index) => {
        fightRings[index].visible = overlays && !close && tick >= fight.startTick && tick <= fight.endTick;
      });
      fightMaterial.opacity = 0.3 + 0.15 * Math.sin(seconds * 4);

      stage.aimSun(close ? eye : controls.target);
      renderer.shadowMap.needsUpdate = !playing || frame++ % 2 === 0;
      composer.render();
      labelRenderer.render(labels, camera);
      if (playing) adaptResolution(started);
      else lastFrame = slowFrames = fastFrames = 0;
    },

    setOverlays(visible: boolean) {
      overlays = visible;
      setViewScale();
    },

    /** Follow a hero, or pass -1 to release the camera where it is. */
    follow(index: number) {
      const left = followed >= 0 && shoulder ? followed : -1;
      followed = index;
      heroes.forEach((hero, i) => hero.element.classList.toggle('selected', i === index));
      setViewScale();
      if (index < 0 && left < 0) return;
      const around = index >= 0 ? index : left;
      offset.subVectors(camera.position, controls.target);
      // Leaving the shoulder camera starts the orbit above and behind where the hero looked.
      if (left >= 0) offset.subVectors(camera.position, heroPosition(left)).setY(0).normalize().setY(0.8);
      offset.setLength(left >= 0 ? FOLLOW_DISTANCE : Math.min(offset.length(), FOLLOW_DISTANCE));
      controls.target.copy(heroPosition(around));
      camera.position.copy(target).add(offset);
    },

    /** Over the followed hero's shoulder or a free orbit around them. */
    setShoulder(on: boolean) {
      if (on === shoulder) return;
      const index = followed;
      if (index >= 0) this.follow(-1);
      shoulder = on;
      if (index >= 0) this.follow(index);
    },

    /** Shows a map in replay coordinates in place of the placeholder ground, or again once it has gained a part. */
    setMap(map: THREE.Object3D) {
      stage.setMap(map);
      useMap();
      requestDraw();
    },

    dispose() {
      disposed = true;
      resize.disconnect();
      labelResize.disconnect();
      controls.removeEventListener('change', requestDraw);
      controls.dispose();
      stage.dispose();
      container.replaceChildren();
    },
  };
}
