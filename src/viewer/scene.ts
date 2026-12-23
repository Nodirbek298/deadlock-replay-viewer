import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

import type { Fight } from '../replay/fights.ts';
import { applyCameraLag, cameraAt, verticalFov } from '../replay/zoom.ts';
import { heroTimeline, lastAtOrBefore, ziplineTeams } from '../replay/timeline.ts';
import { createHeroModel, createObjectiveModel, grounded, HERO_ORDER, XRAY_ORDER } from './heroModel.ts';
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
import { createVitals, type Nameplate } from './vitals.ts';
import { orbitCutaway } from './map.ts';
import { createWalls, fadesNearCamera, orbitClearance, shoulderDistance } from './walls.ts';
import type { Objective, Replay, Team } from '../replay/types.ts';

const TEAM_COLORS = ['#e9a23b', '#4d8df0'];
export const teamColor = (team: Team) => TEAM_COLORS[team] ?? '#aab1bd';

/** Half the side of a square that contains the whole map, in Source units. */
export const MAP_EXTENT = 11000;

const FOLLOW_DISTANCE = 1800;
// Behind a hero the camera sees down streets but not across the whole map; haze hides where drawing stops.
const SHOULDER_HAZE: [number, number] = [900, 9300];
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
const MAX_PIXEL_RATIO = 2;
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
const ORBIT_FOV = 50;
const HORIZON = '#38435c';
const SKY: [number, string][] = [
  [0, '#1e2946'], [0.30, '#263559'], [0.42, '#726987'], [0.48, '#b77c65'], [0.5, HORIZON],
  [0.55, '#343240'], [0.68, '#191823'], [1, '#0c0b10'],
];
// Ambient occlusion reach and depth tolerance, in Source units (inches).
const AO_RADIUS = 90;
const AO_THICKNESS = 60;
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
const objectiveModelName = ({ kind, team }: Objective) => {
  const name = OBJECTIVE_MODELS[kind] ?? '';
  return name.endsWith('_') ? name + (TEAM_SUFFIX[team] ?? TEAM_SUFFIX[0]) : name;
};

export function createView(container: HTMLElement, replay: Replay, fights: Fight[], onSelect: (hero: number) => void,
  requestDraw: () => void, upperPanels: HTMLElement[], lowerPanels: HTMLElement[]) {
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
  sky.width = 512;
  sky.height = 256;
  const skyContext = sky.getContext('2d')!;
  const gradient = skyContext.createLinearGradient(0, 0, 0, sky.height);
  for (const [stop, color] of SKY) gradient.addColorStop(stop, color);
  skyContext.fillStyle = gradient;
  skyContext.fillRect(0, 0, sky.width, sky.height);
  const skyTexture = new THREE.CanvasTexture(sky);
  skyTexture.colorSpace = THREE.SRGBColorSpace;
  skyTexture.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = skyTexture;
  const fog = new THREE.Fog(HORIZON, ...OVERVIEW_HAZE);
  scene.fog = fog;
  // Lights heroes and troopers from all around, as the game's own image-based lighting does.
  const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04);
  scene.environment = environment.texture;
  // It lights the map's materials too, evenly from all sides: much more and the sun's shading is lost.
  scene.environmentIntensity = 0.12;
  scene.add(new THREE.HemisphereLight('#91afff', '#91634e', 0.93));
  const sun = new THREE.DirectionalLight('#ffcf99', 1.45);
  const sunDirection = new THREE.Vector3(0.7, 0.55, 0.35).normalize();
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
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
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.26, 0.35, 1.35);
  const sizeBloom = bloom.setSize.bind(bloom);
  bloom.setSize = (width, height) => sizeBloom(width / 2, height / 2);
  bloom.enabled = false;
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.addEventListener('change', requestDraw);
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

  const teamsAt = ziplineTeams(replay.ziplines);
  const spans = replay.ziplines.map(({ curve }) => {
    const [a, b, c, d] = [0, 3, 6, 9].map((i) => new THREE.Vector3(curve[i], curve[i + 1], curve[i + 2]));
    const points = new THREE.CubicBezierCurve3(a, b, c, d).getPoints(CABLE_STEPS);
    const span = new Float32Array(CABLE_STEPS * 6);
    for (let i = 0; i < CABLE_STEPS; i++) {
      points[i].toArray(span, i * 6);
      points[i + 1].toArray(span, i * 6 + 3);
    }
    return span;
  });
  const cablePositions = new Float32Array(spans.length * CABLE_STEPS * 6);
  const cableColors = new Float32Array(cablePositions.length);
  const cableColor = new THREE.Color();
  let cableTeams: number[];
  let cableSide: Team | undefined;
  const cableMaterial = new LineMaterial({ vertexColors: true, linewidth: 3 });
  // A faint copy shows where cables run behind buildings and trees.
  const hiddenCableMaterial = new LineMaterial({ vertexColors: true, linewidth: 2, transparent: true, opacity: 0.3, depthTest: false });
  const cableGeometry = new LineSegmentsGeometry().setPositions(cablePositions).setColors(cableColors);
  const hiddenCables = new LineSegments2(cableGeometry, hiddenCableMaterial);
  const cables = new LineSegments2(cableGeometry, cableMaterial);
  cables.frustumCulled = hiddenCables.frustumCulled = false;
  world.add(cables, hiddenCables);

  function updateCables(tick: number, side?: Team) {
    const teams = teamsAt(tick);
    if (teams === cableTeams && side === cableSide) return;
    cableTeams = teams;
    cableSide = side;
    let offset = 0;
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const team = teams[i];
      if (side !== undefined && team < 0) continue;
      cablePositions.set(span, offset);
      cableColor.set(team < 0 ? '#9a9a9a' : teamColor(team));
      if (side !== undefined && side !== team) cableColor.multiplyScalar(0.11);
      for (let j = 0; j < span.length; j += 3) cableColor.toArray(cableColors, offset + j);
      offset += span.length;
    }
    cableGeometry.instanceCount = offset / 6;
    cableGeometry.attributes.instanceStart.needsUpdate = true;
    cableGeometry.attributes.instanceColorStart.needsUpdate = true;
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
  const streetLamps = new THREE.Uniform<THREE.Data3DTexture | null>(null);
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
    name.textContent = hero.hero;
    const player = document.createElement('span');
    player.textContent = hero.player;
    const vitals = createVitals(hero.heroId);
    const cast = document.createElement('em');
    cast.className = 'cast';
    cast.hidden = true;
    element.append(cast, name, player, vitals.element);
    element.addEventListener('click', () => onSelect(index));

    const label = new CSS2DObject(element);
    label.center.set(0.5, 1);
    labels.add(label);
    labelResize.observe(element);
    world.add(group);

    const timeline = heroTimeline(replay, index);
    const entry = { hero, group, ring, xrayMaterial, label, element, vitals, cast, timeline, shownCast: '', model: null as HeroModel | null };
    createHeroModel(hero, replay.ticksPerSample / replay.tickRate, HERO_SCALE, xrayMaterial, streetLamps).then((model) => {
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
    renderer.setSize(clientWidth, clientHeight);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(clientWidth, clientHeight);
    labelRenderer.setSize(clientWidth, clientHeight);
    const scale = Math.min(devicePixelRatio, 2);
    damageCanvas.width = clientWidth * scale;
    damageCanvas.height = clientHeight * scale;
    damage.setTransform(scale, 0, 0, scale, 0, 0);
    hits.material.resolution.set(clientWidth, clientHeight);
    cableMaterial.resolution.set(clientWidth, clientHeight);
    hiddenCableMaterial.resolution.set(clientWidth, clientHeight);
    shots.setResolution(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    requestDraw();
  });
  resize.observe(container);

  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let followed = -1;
  let shoulder = true;
  let overlays = true;
  let wallDistance: ReturnType<typeof createWalls> | null = null;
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
    heroes.forEach((hero, index) => {
      hero.xrayMaterial.opacity = close ? 0.11 : 0.45;
      hero.xrayMaterial.visible = overlays && (!close || index !== followed);
    });
    hiddenCables.visible = overlays && !close;
    cableMaterial.color.setScalar(close ? 3.5 : 1);
    hits.material.linewidth = close ? 1.25 : 2.5;
    bloom.enabled = close;
    camera.zoom = 1;
    camera.fov = close ? verticalFov() : ORBIT_FOV;
    [fog.near, fog.far] = close ? SHOULDER_HAZE : OVERVIEW_HAZE;
    camera.far = fog.far;
    camera.updateProjectionMatrix();
    controls.enabled = !close;
  }
  const orbitFocus = new THREE.Vector2();
  const orbitDrop = { value: 0 };
  const shoulderCut = new THREE.Vector2();
  let currentMap: THREE.Object3D | null = null;

  const drawDamage = createDamageOverlay(replay, damage, world, camera, teamColor, requestDraw);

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
        vitals.update(state);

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

      // The shadow box follows what the camera looks at, sized to how much of the map is in view.
      const focus = close ? eye : controls.target;
      const half = THREE.MathUtils.clamp(camera.position.distanceTo(focus) * 0.8, SHADOW_NEAR, SHADOW_FAR);
      const shadow = sun.shadow.camera;
      if (shadow.right !== half) {
        shadow.left = shadow.bottom = -half;
        shadow.right = shadow.top = half;
        shadow.near = 10;
        shadow.far = 30000;
        const texel = 2 * half / SHADOW_MAP;
        sun.shadow.bias = -texel / (shadow.far - shadow.near);
        sun.shadow.normalBias = texel;
        shadow.updateProjectionMatrix();
      }
      sun.target.position.copy(focus);
      sun.position.copy(sun.target.position).addScaledVector(sunDirection, 15000);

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

    /** Shows a map in replay coordinates in place of the placeholder ground, or the placeholder for null. */
    setMap(map: THREE.Object3D | null) {
      if (!disposed) requestDraw();
      if (currentMap) world.remove(currentMap);
      currentMap = map;
      streetLamps.value = map?.userData.lamps ?? null;
      snow.material.uniforms.snowHeight.value = map?.userData.snow ?? null;
      sun.intensity = map?.userData.snow ? 0.53 : 1.45;
      placeholder.visible = !map;
      if (!map) {
        wallDistance = null;
        shots.setWalls(null);
        troopers.setWalls(null);
        return;
      }
      world.add(map);
      // The map never moves, so its matrices are worked out once rather than every frame.
      map.updateWorldMatrix(true, true);
      map.matrixWorldAutoUpdate = false;
      const cutaway = orbitCutaway(orbitFocus, undefined, map.userData.snow, map.userData.lamps, orbitDrop);
      const propCutaway = orbitCutaway(orbitFocus, shoulderCut, undefined, map.userData.lamps, orbitDrop);
      map.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.castShadow = object.receiveShadow = object.material.depthWrite;
        if (object.material instanceof THREE.MeshStandardMaterial) {
          const shader = fadesNearCamera(object.material.name) ? propCutaway : cutaway;
          object.material.onBeforeCompile = shader;
          object.material.customProgramCacheKey = shader.cacheKey;
        }
      });
      wallDistance = createWalls(map);
      shots.setWalls(wallDistance);
      troopers.setWalls(wallDistance);
    },

    dispose() {
      disposed = true;
      this.setMap(null);
      resize.disconnect();
      labelResize.disconnect();
      controls.removeEventListener('change', requestDraw);
      controls.dispose();
      composer.dispose();
      skyTexture.dispose();
      environment.dispose();
      ao.dispose();
      bloom.dispose();
      renderer.dispose();
      // Frees the GPU copy of the map now rather than whenever the browser collects the context.
      renderer.forceContextLoss();
      container.replaceChildren();
    },
  };
}
