import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

import type { Fight } from '../replay/fights.ts';
import { isStanding, sampleHero } from '../replay/sample.ts';
import { createHeroModel, createObjectiveModel, HERO_ORDER, XRAY_ORDER } from './heroModel.ts';
import type { HeroModel, HeroPose, ObjectiveModel } from './heroModel.ts';
import { createShots } from './shots.ts';
import { createTroopers } from './troopers.ts';
import { createVitals } from './vitals.ts';
import { createWalls } from './walls.ts';
import type { HeroState } from '../replay/sample.ts';
import type { Objective, Replay, Team } from '../replay/types.ts';

const TEAM_COLORS = ['#e9a23b', '#4d8df0'];
export const teamColor = (team: Team) => TEAM_COLORS[team] ?? '#aab1bd';

/** Half the side of a square that contains the whole map, in Source units. */
export const MAP_EXTENT = 11000;

const FOLLOW_DISTANCE = 1800;
// The game's third-person camera, from the hero's eyes: back, right and up, in Source units.
const SHOULDER_BACK = 150;
const SHOULDER_RIGHT = 40;
const SHOULDER_UP = 14;
const EYE_HEIGHT = 64;
// Kept between the camera and a wall behind the hero.
const WALL_MARGIN = 16;
const SHOULDER_FOV = 65;
// Behind a hero the camera sees down streets but not across the whole map; haze hides where drawing stops.
const SHOULDER_HAZE: [number, number] = [6000, 15000];
const OVERVIEW_HAZE: [number, number] = [30000, 120000];
const OVERVIEW_FAR = 200000;
// Behind a hero's shoulder, other heroes' labels show within this range, about as far as they can be made out.
const LABEL_RANGE = 3500;
const LABEL_HEIGHT = 240;
// Half the side of the sun's shadow box: tight behind a hero, wider as the orbit camera pulls back.
const SHADOW_NEAR = 900;
const SHADOW_FAR = 7000;
const SHADOW_MAP = 2048;
// Past this, extra pixels cost more frame time than they add sharpness.
const MAX_PIXEL_RATIO = 1.5;
// When frames keep arriving slower than SLOW_FRAME ms, well after the CPU finished its part, the GPU
// is behind and the resolution drops a step; after a run of frames faster than FAST_FRAME it rises.
const MIN_PIXEL_RATIO = 0.6;
const PIXEL_RATIO_STEP = 0.15;
const SLOW_FRAME = 24;
const FAST_FRAME = 18;
const GPU_BEHIND = 6;
const SLOW_RUN = 30;
const FAST_RUN = 180;
// Longer gaps are a hidden tab or a pause, not a slow frame.
const STALLED = 250;
const ORBIT_FOV = 50;
// Golden hour, top to bottom of the screen; the fog fades into the horizon.
const SKY: [number, string][] = [[0, '#7d9bb4'], [0.45, '#b9c3c4'], [0.75, '#e3c39a']];
const HORIZON = '#e3c39a';
// Ambient occlusion reach and depth tolerance, in Source units (inches).
const AO_RADIUS = 90;
const AO_THICKNESS = 60;
// Larger than life so heroes stay readable from the overview camera.
const HERO_SCALE = 1.6;
// Ticks either side of the current one used to estimate a hero's velocity.
const VELOCITY_WINDOW = 4;
const CAST_SECONDS = 2;
const HIT_SECONDS = 0.4;
// Most hits drawn at once; a twelve-hero fight stays well under it.
const MAX_HITS = 512;
const CHEST_HEIGHT = 110;
// Holds a trooper around its feet, for culling its animation.
const TROOPER_REACH = 150;
// How long a fallen hero lies where it died.
const DEATH_SECONDS = 3;
// Straight pieces per zipline span.
const CABLE_STEPS = 16;
// Damage to a hero within one window shows as one number, which rises and fades over DAMAGE_SECONDS.
const DAMAGE_WINDOW_SECONDS = 0.25;
const DAMAGE_SECONDS = 1;
const DAMAGE_RISE = 64;
// Beside the hero's chest, clear of the label above its head.
const DAMAGE_OFFSET = 34;

// Written by scripts/export-assets.mjs.
const abilityNames: Promise<Record<string, string>> = fetch('game/abilities.json')
  .then((response) => (response.ok ? response.json() : {}))
  .catch(() => ({}));
const fallbackName = (ability: string) => ability.replace(/^(citadel_ability_|ability_|upgrade_)/, '').replaceAll('_', ' ');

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
const objectiveModelName = ({ kind, team }: Objective) => {
  const name = OBJECTIVE_MODELS[kind] ?? '';
  return name.endsWith('_') ? name + (TEAM_SUFFIX[team] ?? TEAM_SUFFIX[0]) : name;
};

export function createView(container: HTMLElement, replay: Replay, fights: Fight[], onSelect: (hero: number) => void) {
  const renderer = new THREE.WebGLRenderer();
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Redrawn every other frame, which halves its cost and does not show at replay speeds.
  renderer.shadowMap.autoUpdate = false;
  let frame = 0;
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'labels';
  const damageCanvas = document.createElement('canvas');
  damageCanvas.className = 'damage';
  const damage = damageCanvas.getContext('2d')!;
  container.append(renderer.domElement, labelRenderer.domElement, damageCanvas);

  const scene = new THREE.Scene();
  const sky = document.createElement('canvas');
  sky.width = 1;
  sky.height = 256;
  const skyContext = sky.getContext('2d')!;
  const gradient = skyContext.createLinearGradient(0, 0, 0, sky.height);
  for (const [stop, color] of SKY) gradient.addColorStop(stop, color);
  skyContext.fillStyle = gradient;
  skyContext.fillRect(0, 0, 1, sky.height);
  scene.background = new THREE.CanvasTexture(sky);
  scene.background.colorSpace = THREE.SRGBColorSpace;
  const fog = new THREE.Fog(HORIZON, ...OVERVIEW_HAZE);
  scene.fog = fog;
  // Lights heroes and troopers from all around, as the game's own image-based lighting does.
  const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04);
  scene.environment = environment.texture;
  // It lights the map's materials too, evenly from all sides: much more and the sun's shading is lost.
  scene.environmentIntensity = 0.25;
  scene.add(new THREE.HemisphereLight('#d6e4f2', '#5a4636', 1.9));
  const sun = new THREE.DirectionalLight('#ffd9a8', 4);
  const sunDirection = new THREE.Vector3(0.7, 0.55, 0.35).normalize();
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 2;
  scene.add(sun, sun.target);

  const camera = new THREE.PerspectiveCamera(ORBIT_FOV, 1, 4, OVERVIEW_FAR);
  camera.position.set(0, 17000, 20000);
  // Multisampled, since the composer bypasses the canvas's own antialiasing.
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) }),
  );
  composer.addPass(new RenderPass(scene, camera));
  const ao = new GTAOPass(scene, camera);
  ao.updateGtaoMaterial({ radius: AO_RADIUS, thickness: AO_THICKNESS, samples: 8 });
  ao.updatePdMaterial({ samples: 8 });
  // Half size is soft enough not to show.
  const setAoSize = ao.setSize.bind(ao);
  ao.setSize = (width, height) => setAoSize(width / 2, height / 2);
  // Normals come from the depth of the scene as drawn, instead of from drawing all of it a second time.
  const renderAo = ao.render.bind(ao);
  ao.render = (renderer, writeBuffer, readBuffer, ...rest) => {
    if (ao.depthTexture !== readBuffer.depthTexture) ao.setGBuffer(readBuffer.depthTexture ?? undefined);
    renderAo(renderer, writeBuffer, readBuffer, ...rest);
  };
  composer.addPass(ao);
  composer.addPass(new OutputPass());

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 200;
  controls.maxDistance = 60000;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;

  // Everything under `world` is positioned in Source coordinates (Z up).
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world);
  // Neither moves. A parent that recomputes its matrix forces every descendant to as well, which
  // would undo the map's and off-screen troopers' opting out of matrix updates.
  world.updateMatrix();
  world.matrixAutoUpdate = scene.matrixAutoUpdate = false;

  // Translucent so fights in the mid-boss pit and tunnels stay visible from above.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(MAP_EXTENT * 2, MAP_EXTENT * 2),
    new THREE.MeshBasicMaterial({ color: '#232a36', transparent: true, opacity: 0.7, depthWrite: false }),
  );
  const placeholder = new THREE.Group().add(
    ground,
    new THREE.GridHelper(MAP_EXTENT * 2, 22, '#465064', '#2f3745').rotateX(Math.PI / 2),
  );
  world.add(placeholder);

  const cablePositions: number[] = [];
  const cableColors: number[] = [];
  const cableColor = new THREE.Color();
  for (const { team, curve } of replay.ziplines) {
    const [a, b, c, d] = [0, 3, 6, 9].map((i) => new THREE.Vector3(curve[i], curve[i + 1], curve[i + 2]));
    const points = new THREE.CubicBezierCurve3(a, b, c, d).getPoints(CABLE_STEPS);
    cableColor.set(team < 0 ? '#9a9a9a' : teamColor(team));
    for (let i = 1; i < points.length; i++) {
      cablePositions.push(...points[i - 1].toArray(), ...points[i].toArray());
      cableColors.push(...cableColor.toArray(), ...cableColor.toArray());
    }
  }
  const cableMaterial = new LineMaterial({ vertexColors: true, linewidth: 3 });
  // A faint copy shows where cables run behind buildings and trees.
  const hiddenCableMaterial = new LineMaterial({ vertexColors: true, linewidth: 2, transparent: true, opacity: 0.3, depthTest: false });
  const cableGeometry = new LineSegmentsGeometry().setPositions(cablePositions).setColors(cableColors);
  const hiddenCables = new LineSegments2(cableGeometry, hiddenCableMaterial);
  world.add(new LineSegments2(cableGeometry, cableMaterial), hiddenCables);

  const objectiveGeometry = new THREE.BoxGeometry(220, 220, 380).translate(0, 0, 190);
  const objectiveRing = new THREE.RingGeometry(170, 200, 64).translate(0, 0, 4);
  const objectiveModels: ObjectiveModel[] = [];
  const objectives = replay.objectives.map((objective) => {
    const color = new THREE.Color(teamColor(objective.team));
    const group = new THREE.Group();
    group.position.set(objective.x, objective.y, objective.z);
    group.rotation.z = THREE.MathUtils.degToRad(objective.yaw);
    const block = new THREE.Mesh(objectiveGeometry, new THREE.MeshLambertMaterial({ color: color.clone().multiplyScalar(0.55) }));
    group.add(block, new THREE.Mesh(objectiveRing, new THREE.MeshBasicMaterial({ color })));
    world.add(group);
    createObjectiveModel(objectiveModelName(objective)).then((model) => {
      if (!model || disposed) return;
      block.visible = false;
      group.add(model.object);
      objectiveModels.push(model);
    });
    return group;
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

  const hitPositions = new Float32Array(MAX_HITS * 6);
  const hitColors = new Float32Array(MAX_HITS * 6);
  // The geometry keeps these arrays, so writing to them and flagging the buffers updates the lines.
  const hitGeometry = new LineSegmentsGeometry().setPositions(hitPositions).setColors(hitColors);
  // Additive, so a hit fades out as its color darkens.
  const hitMaterial = new LineMaterial({
    vertexColors: true, linewidth: 2.5, transparent: true, depthTest: false, blending: THREE.AdditiveBlending,
  });
  const hitLines = new LineSegments2(hitGeometry, hitMaterial);
  hitLines.frustumCulled = false;
  hitLines.renderOrder = 3;
  world.add(hitLines);
  const heroColors = replay.heroes.map((hero) => new THREE.Color(teamColor(hero.team)));

  // Stands in until the hero's model loads, or for heroes without one.
  const bodyGeometry = new THREE.CapsuleGeometry(42, 76, 4, 12).rotateX(Math.PI / 2).translate(0, 0, 80);
  const visorGeometry = new THREE.BoxGeometry(30, 58, 20).translate(32, 0, 118);
  const visorMaterial = new THREE.MeshLambertMaterial({ color: '#15181e', transparent: true });
  const ringGeometry = new THREE.RingGeometry(50, 66, 32).translate(0, 0, 3);

  let disposed = false;
  // Kept apart from the heroes, so the label renderer walks a dozen labels rather than every bone in the scene.
  const labels = new THREE.Scene();
  world.add(labels);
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
    element.style.setProperty('--team', teamColor(hero.team));
    const name = document.createElement('b');
    name.textContent = hero.hero;
    const player = document.createElement('span');
    player.textContent = hero.player;
    const vitals = createVitals();
    const cast = document.createElement('em');
    cast.className = 'cast';
    cast.hidden = true;
    element.append(cast, name, player, vitals.element);
    element.addEventListener('click', () => onSelect(index));

    const label = new CSS2DObject(element);
    label.center.set(0.5, 1);
    labels.add(label);
    world.add(group);

    const casts = replay.casts.filter((c) => c.hero === index);
    const shotTicks = replay.shots.filter((s) => s.hero === index).map((s) => s.tick);
    const castTicks = casts.map((c) => c.tick);
    const entry = { group, ring, label, element, vitals, cast, casts, castTicks, shotTicks, shownCast: -1, model: null as HeroModel | null };
    createHeroModel(hero.heroId, HERO_SCALE, xrayMaterial).then((model) => {
      if (!model || disposed) return;
      capsule.visible = false;
      group.add(model.object);
      entry.model = model;
    });
    return entry;
  });

  const troopers = createTroopers(replay, world);
  const frustum = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const spot = new THREE.Vector3();
  const seen = new THREE.Sphere();
  const chest = new THREE.Vector3();
  const shots = createShots(replay, world, teamColor, (hero) => {
    const { group } = heroes[hero];
    return group.visible ? chest.copy(group.position).setZ(group.position.z + CHEST_HEIGHT) : null;
  });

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
    renderer.setSize(clientWidth, clientHeight);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(clientWidth, clientHeight);
    labelRenderer.setSize(clientWidth, clientHeight);
    const scale = Math.min(devicePixelRatio, 2);
    damageCanvas.width = clientWidth * scale;
    damageCanvas.height = clientHeight * scale;
    damage.setTransform(scale, 0, 0, scale, 0, 0);
    hitMaterial.resolution.set(clientWidth, clientHeight);
    cableMaterial.resolution.set(clientWidth, clientHeight);
    hiddenCableMaterial.resolution.set(clientWidth, clientHeight);
    shots.setResolution(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
  });
  resize.observe(container);

  const state = {} as HeroState;
  const pose = {} as HeroPose;

  /** Seconds since the last of these ticks at or before `tick`, or Infinity. */
  const since = (ticks: number[], tick: number) => {
    let lo = 0;
    let hi = ticks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ticks[mid] <= tick) lo = mid + 1;
      else hi = mid;
    }
    return lo ? (tick - ticks[lo - 1]) / replay.tickRate : Infinity;
  };

  /** The sample a hero who is dead at `tick` was last alive, if it died within DEATH_SECONDS. */
  const lastAlive = (health: Uint16Array, tick: number) => {
    const now = Math.floor(tick / replay.ticksPerSample);
    const window = (DEATH_SECONDS * replay.tickRate) / replay.ticksPerSample;
    for (let s = now; s >= 0 && s > now - window; s--) if (health[s] > 0) return s;
    return -1;
  };
  const before = {} as HeroState;
  const after = {} as HeroState;
  let lastTick = 0;
  let names: Record<string, string> = {};
  abilityNames.then((loaded) => (names = loaded));
  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let followed = -1;
  let shoulder = true;
  let wallDistance: ReturnType<typeof createWalls> | null = null;
  const eye = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const look = new THREE.Vector3();

  /** Puts the camera behind the followed hero's eyes, short of any wall in between. */
  function placeShoulderCamera(tick: number) {
    const hero = heroes[followed];
    sampleHero(replay, replay.heroes[followed], tick, state);
    const pitch = THREE.MathUtils.degToRad(state.pitch);
    const yaw = THREE.MathUtils.degToRad(state.yaw);
    forward.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
    right.set(Math.sin(yaw), -Math.cos(yaw), 0);
    up.crossVectors(right, forward);
    eye.copy(hero.group.position).setZ(hero.group.position.z + EYE_HEIGHT);
    look.copy(eye).addScaledVector(forward, 2000);
    offset.copy(forward).multiplyScalar(-SHOULDER_BACK).addScaledVector(right, SHOULDER_RIGHT).addScaledVector(up, SHOULDER_UP);
    world.localToWorld(eye);
    world.localToWorld(look);
    offset.transformDirection(world.matrixWorld).multiplyScalar(Math.hypot(SHOULDER_BACK, SHOULDER_RIGHT, SHOULDER_UP));
    let distance = offset.length();
    offset.normalize();
    const wall = wallDistance?.(eye, offset, distance) ?? distance;
    if (wall < distance) distance = Math.max(wall - WALL_MARGIN, 0);
    camera.position.copy(eye).addScaledVector(offset, distance);
    camera.lookAt(look);
  }

  /** Heroes are drawn larger than life for the overview, and life-size behind a hero's shoulder. */
  function setViewScale() {
    const close = followed >= 0 && shoulder;
    for (const hero of heroes) hero.group.scale.setScalar(close ? 1 / HERO_SCALE : 1);
    hiddenCables.visible = !close;
    camera.fov = close ? SHOULDER_FOV : ORBIT_FOV;
    [fog.near, fog.far] = close ? SHOULDER_HAZE : OVERVIEW_HAZE;
    camera.far = fog.far;
    camera.updateProjectionMatrix();
    controls.enabled = !close;
  }
  let currentMap: THREE.Object3D | null = null;

  const totals = new Map<number, { victim: number; amount: number; age: number }>();
  const screen = new THREE.Vector3();

  function drawDamage(tick: number) {
    const { clientWidth: width, clientHeight: height } = container;
    damage.clearRect(0, 0, width, height);
    const span = DAMAGE_WINDOW_SECONDS * replay.tickRate;
    const life = DAMAGE_SECONDS * replay.tickRate;
    totals.clear();
    for (let h = firstHitAfter(tick - life); h < replay.hits.length && replay.hits[h].tick <= tick; h++) {
      const { victim, damage: amount, tick: at } = replay.hits[h];
      const start = Math.floor(at / span) * span;
      const key = victim * 1e7 + start;
      const total = totals.get(key);
      if (total) total.amount += amount;
      else totals.set(key, { victim, amount, age: (tick - start) / life });
    }

    damage.font = '600 13px system-ui, sans-serif';
    damage.textAlign = 'center';
    damage.lineWidth = 3;
    damage.strokeStyle = 'rgb(0 0 0 / 0.7)';
    for (const { victim, amount, age } of totals.values()) {
      if (age < 0 || age > 1) continue;
      heroes[victim].group.getWorldPosition(screen);
      screen.y += CHEST_HEIGHT;
      screen.project(camera);
      if (screen.z > 1) continue;
      const x = ((screen.x + 1) / 2) * width + DAMAGE_OFFSET;
      const y = ((1 - screen.y) / 2) * height - age * DAMAGE_RISE;
      const text = String(Math.round(amount));
      damage.globalAlpha = 1 - age;
      damage.fillStyle = teamColor(1 - replay.heroes[victim].team);
      damage.strokeText(text, x, y);
      damage.fillText(text, x, y);
    }
    damage.globalAlpha = 1;
  }

  /** Index of the first hit at or after this tick. */
  const firstHitAfter = (at: number) => {
    let lo = 0;
    let hi = replay.hits.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (replay.hits[mid].tick < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const heroPosition = (index: number) => heroes[index].group.getWorldPosition(target).setY(target.y + 100);

  return {
    update(tick: number) {
      const started = performance.now();
      // Replay time, so animations follow the playback speed and stop when paused or scrubbed back.
      const dt = THREE.MathUtils.clamp((tick - lastTick) / replay.tickRate, 0, 0.25);
      lastTick = tick;
      replay.heroes.forEach((hero, index) => {
        const { group, ring, label, vitals, model } = heroes[index];
        sampleHero(replay, hero, tick, state);
        const alive = state.health > 0;
        const fell = alive || !model?.canDie ? -1 : lastAlive(hero.health, tick);
        group.visible = alive || fell >= 0;
        const close = followed >= 0 && shoulder;
        ring.visible = alive && !close;
        label.visible = alive && (!close || (index !== followed && group.position.distanceTo(heroes[followed].group.position) < LABEL_RANGE));
        if (fell >= 0) {
          group.position.set(hero.pos[fell * 3], hero.pos[fell * 3 + 1], hero.pos[fell * 3 + 2]);
        } else {
          group.position.set(state.x, state.y, state.z);
          group.rotation.z = THREE.MathUtils.degToRad(state.yaw);
        }
        const yaw = group.rotation.z;
        if (model && group.visible) {
          sampleHero(replay, hero, tick - VELOCITY_WINDOW, before);
          sampleHero(replay, hero, tick + VELOCITY_WINDOW, after);
          const seconds = (2 * VELOCITY_WINDOW) / replay.tickRate;
          const vx = alive ? (after.x - before.x) / seconds : 0;
          const vy = alive ? (after.y - before.y) / seconds : 0;
          pose.moves = hero.moves[Math.min(Math.floor(tick / replay.ticksPerSample), replay.sampleCount - 1)];
          pose.sinceShot = since(heroes[index].shotTicks, tick);
          pose.sinceCast = since(heroes[index].castTicks, tick);
          pose.sinceDeath = fell >= 0 ? (tick - (fell + 1) * replay.ticksPerSample) / replay.tickRate : Infinity;
          model.animate(vx * Math.cos(yaw) + vy * Math.sin(yaw), vy * Math.cos(yaw) - vx * Math.sin(yaw), pose, dt);
        }
        vitals.update(state);
        label.position.copy(group.position).setZ(group.position.z + LABEL_HEIGHT * group.scale.z);

        const entry = heroes[index];
        let shown = -1;
        for (let c = entry.casts.length - 1; c >= 0; c--) {
          if (entry.casts[c].tick > tick) continue;
          if (tick - entry.casts[c].tick < CAST_SECONDS * replay.tickRate) shown = c;
          break;
        }
        if (shown !== entry.shownCast) {
          entry.shownCast = shown;
          entry.cast.hidden = shown < 0;
          if (shown >= 0) {
            const { ability } = entry.casts[shown];
            entry.cast.textContent = names[ability] ?? fallbackName(ability);
          }
        }
      });


      let drawn = 0;
      const fade = HIT_SECONDS * replay.tickRate;
      for (let h = firstHitAfter(tick - fade); h < replay.hits.length && drawn < MAX_HITS; h++) {
        const hit = replay.hits[h];
        if (hit.tick > tick) break;
        const from = heroes[hit.attacker].group;
        const to = heroes[hit.victim].group;
        if (!from.visible || !to.visible) continue;
        hitPositions.set([from.position.x, from.position.y, from.position.z + CHEST_HEIGHT, to.position.x, to.position.y, to.position.z + CHEST_HEIGHT], drawn * 6);
        const { r, g, b } = heroColors[hit.attacker];
        const alpha = 1 - (tick - hit.tick) / fade;
        hitColors.set([r * alpha, g * alpha, b * alpha, r * alpha * 0.3, g * alpha * 0.3, b * alpha * 0.3], drawn * 6);
        drawn++;
      }
      hitGeometry.instanceCount = drawn;

      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      troopers.update(tick, dt, (position) => frustum.intersectsSphere(seen.set(world.localToWorld(spot.copy(position)), TROOPER_REACH)));

      shots.update(tick);
      drawDamage(tick);
      (hitGeometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
      (hitGeometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
      replay.objectives.forEach((objective, index) => {
        objectives[index].visible = isStanding(objective, tick);
      });
      for (const model of objectiveModels) model.animate(dt);
      fights.forEach((fight, index) => {
        fightRings[index].visible = tick >= fight.startTick && tick <= fight.endTick;
      });
      fightMaterial.opacity = 0.3 + 0.15 * Math.sin((tick / replay.tickRate) * 4);


      if (followed >= 0 && shoulder) {
        placeShoulderCamera(tick);
      } else {
        if (followed >= 0) {
          // Shift camera and orbit target together so the user's orbit around the hero is kept.
          offset.subVectors(heroPosition(followed), controls.target);
          camera.position.add(offset);
          controls.target.copy(target);
        }
        controls.update();
      }
      // The shadow box follows what the camera looks at, sized to how much of the map is in view.
      const focus = followed >= 0 && shoulder ? eye : controls.target;
      const half = THREE.MathUtils.clamp(camera.position.distanceTo(focus) * 0.8, SHADOW_NEAR, SHADOW_FAR);
      const shadow = sun.shadow.camera;
      if (shadow.right !== half) {
        shadow.left = shadow.bottom = -half;
        shadow.right = shadow.top = half;
        shadow.near = 10;
        shadow.far = 30000;
        shadow.updateProjectionMatrix();
      }
      sun.target.position.copy(focus);
      sun.position.copy(sun.target.position).addScaledVector(sunDirection, 15000);

      renderer.shadowMap.needsUpdate = frame++ % 2 === 0;
      composer.render();
      labelRenderer.render(labels, camera);
      adaptResolution(started);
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

    /** Over the followed hero's shoulder, as the player saw the game, or a free orbit around them. */
    setShoulder(on: boolean) {
      if (on === shoulder) return;
      const index = followed;
      if (index >= 0) this.follow(-1);
      shoulder = on;
      if (index >= 0) this.follow(index);
    },

    /** Shows a map in replay coordinates in place of the placeholder ground, or the placeholder for null. */
    setMap(map: THREE.Object3D | null) {
      if (currentMap) world.remove(currentMap);
      currentMap = map;
      placeholder.visible = !map;
      wallDistance = null;
      if (!map) return;
      world.add(map);
      // The map never moves, so its matrices are worked out once rather than every frame.
      map.updateWorldMatrix(true, true);
      map.matrixWorldAutoUpdate = false;
      map.traverse((object) => {
        object.castShadow = object.receiveShadow = object instanceof THREE.Mesh;
      });
      wallDistance = createWalls(map);
    },

    dispose() {
      disposed = true;
      resize.disconnect();
      controls.dispose();
      composer.dispose();
      environment.dispose();
      ao.dispose();
      renderer.dispose();
      // Frees the GPU copy of the map now rather than whenever the browser collects the context.
      renderer.forceContextLoss();
      container.replaceChildren();
    },
  };
}
