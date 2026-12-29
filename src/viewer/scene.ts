import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

import type { Fight } from '../replay/fights.ts';
import { approach, verticalFov } from '../replay/zoom.ts';
import { isStanding, TELEPORT_SPEED } from '../replay/sample.ts';
import { heroTimeline, lastAtOrBefore, ultimateAt, ziplineTeams } from '../replay/timeline.ts';
import { RANK } from './assets.ts';
import { createHeroModel, grounded, HERO_ORDER, hurryHero, isHere, preloadHero, staysGrounded, XRAY_ORDER, xrayMaterial } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import { createDamageOverlay } from './damage.ts';
import type { LabelBox } from './damage.ts';
import { canWait, createFigures, preloadFigures } from './figures.ts';
import type { Opening } from './figures.ts';
import { createProps } from './props.ts';
import { labelFor } from './labels.ts';
import { mapSeconds, veilOpening } from './mapMaterials.ts';
import { adaptiveResolution, updateOrbit, watchSize } from './frames.ts';
import { createDashTrails } from './dashTrails.ts';
import { createEffects } from './effects.ts';
import { createFlashes } from './damageFlash.ts';
import { createShots } from './shots.ts';
import { BODY_SECONDS, createShoulderView, DOLLY_LEVELS, heroSolid, placeCamera, shoulderView, solidity } from './shoulderCamera.ts';
import { asShown } from './grade.ts';
import { laneColor } from './minimap.ts';
import { createSnowfall } from './snow.ts';
import { createBeamMaterial, IDLE_CABLE } from './zipline.ts';
import { blowsTo, hurtFor, isLowHealth, recentLoss } from './vitals.ts';
import { HURT_SECONDS, castRoom, createIndicator, createPlate, createUnitPlates, easeAnchor, fitName, heroAnchor, heroPlateBox, hudRow, indicatorStep, ALWAYS_MARKED, plateOpacity, plateScale, sightHeld } from './plates.ts';
import { MAX_PIXEL_RATIO, ORBIT_FOV, OVERVIEW, OVERVIEW_HAZE } from './stage.ts';
import type { Stage } from './stage.ts';
import { createSolid, orbitBlocked, orbitClearance } from './walls.ts';
import type { createWalls } from './walls.ts';
import type { HeroTrack, Replay, Team } from '../replay/types.ts';

const TEAM_COLORS = ['#d4860b', '#4d75c3'];
export const teamColor = (team: Team) => TEAM_COLORS[team] ?? '#aab1bd';

const FOLLOW_DISTANCE = 1800;
// Of the map's env_cubemap_fog. Its haze by height starts above the roofs.
const SHOULDER_HAZE: [number, number] = [1000, 27000];
const LABEL_HEIGHT = 240;
// Larger than life so heroes stay readable from the overview camera.
const HERO_SCALE = 1.6;
const CAST_SECONDS = 2;
const CHEST_HEIGHT = 110;
// Cloth is only worked out where a hero's chest is this many pixels above the ground.
const CLOTH_PIXELS = 30;
// Straight pieces per zipline span.
const CABLE_STEPS = 16;
const AT_SHOULDER = { out: 0, along: 0 };

/** Fetches a hero that is in the match, or else the models that every match opens on, and readies the stage to draw them. */
export async function preloadModels(stage: Stage, heroId?: number, team?: Team) {
  if (heroId === undefined) return preloadFigures(stage);
  // Matches open on a hero of the Amber side, as long as it has one alive.
  const model = await preloadHero(heroId, team === 0);
  if (model) await stage.rehearse(model);
}

export type View = ReturnType<typeof createView>;

/** Prepares to show a replay on a stage, which it disposes of with itself. */
export function createView(container: HTMLElement, stage: Stage, replay: Replay, fights: Fight[], onSelect: (hero: number) => void,
  requestDraw: () => void, onZoom: (share: number) => void, opening: Opening) {
  const { renderer, scene, camera, composer, bloom, fog, orbitFocus, orbitDrop, holeDepth, heroPasses } = stage;
  // Its own, since another view can be on the stage while this one is made ready.
  const world = stage.world.clone(false);
  world.visible = false;
  scene.add(world);
  world.updateWorldMatrix(true, false);
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'labels';
  const damageCanvas = document.createElement('canvas');
  damageCanvas.className = 'damage';
  const damage = damageCanvas.getContext('2d')!;

  const controls = new OrbitControls(camera);
  controls.enableDamping = true;
  controls.addEventListener('change', requestDraw);
  controls.minDistance = 200;
  controls.maxDistance = 60000;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;

  const teamsAt = ziplineTeams(replay.ziplines);
  const point = new THREE.Vector3();
  const previous = new THREE.Vector3();
  const pieces = replay.ziplines.length * CABLE_STEPS;
  const cablePositions = new Float32Array(pieces * 6);
  const cableColors = new Float32Array(pieces * 6);
  const cableAlong = new Float32Array(pieces * 2);
  const cableDirections = new Float32Array(pieces * 6);
  const cableShows = new Float32Array(pieces * 3);
  // Goes on from span to span, so the light of a cable has no seams.
  let along = 0;
  replay.ziplines.forEach(({ curve }, line) => {
    const [a, b, c, d] = [0, 3, 6, 9].map((i) => new THREE.Vector3(curve[i], curve[i + 1], curve[i + 2]));
    const path = new THREE.CubicBezierCurve3(a, b, c, d);
    for (let i = 0; i < CABLE_STEPS * 2; i++) {
      const k = line * CABLE_STEPS * 2 + i;
      const t = Math.ceil(i / 2) / CABLE_STEPS;
      path.getPoint(t, point).toArray(cablePositions, k * 3);
      if (i % 2) along += point.distanceTo(previous);
      cableAlong[k] = along;
      previous.copy(point);
      path.getTangent(t, point).toArray(cableDirections, k * 3);
    }
  });
  const cableColor = new THREE.Color();
  let cableTeams: number[];
  let cableSide: Team | undefined;
  const beamMaterial = createBeamMaterial();
  // A faint copy shows where cables run behind buildings and trees.
  const hiddenCableMaterial = new LineMaterial({ vertexColors: true, linewidth: 2, transparent: true, opacity: 0.3, depthTest: false });
  const cableGeometry = new LineSegmentsGeometry().setPositions(cablePositions).setColors(cableColors);
  const hiddenCables = new LineSegments2(cableGeometry, hiddenCableMaterial);
  cableGeometry.setAttribute('instanceAlong', new THREE.InstancedBufferAttribute(cableAlong, 2));
  cableGeometry.setAttribute('instanceShows', new THREE.InstancedBufferAttribute(cableShows, 3));
  const directions = new THREE.InstancedInterleavedBuffer(cableDirections, 6);
  cableGeometry.setAttribute('instanceFrom', new THREE.InterleavedBufferAttribute(directions, 3, 0));
  cableGeometry.setAttribute('instanceTo', new THREE.InterleavedBufferAttribute(directions, 3, 3));
  const cables = new THREE.Mesh(cableGeometry, beamMaterial);
  const drawn = new THREE.Vector2();
  // Read here rather than on resize, which can come after the first frames.
  cables.onBeforeRender = (renderer) => {
    beamMaterial.uniforms.pixels.value = renderer.getSize(drawn).height || 1080;
  };
  cables.frustumCulled = hiddenCables.frustumCulled = false;
  cables.renderOrder = HERO_ORDER + 1;
  world.add(cables, hiddenCables);

  const touches = (line: number, next: number) => {
    const [a, b] = [Math.min(line, next), Math.max(line, next)].map((i) => replay.ziplines[i].curve);
    return [0, 1, 2].every((k) => Math.abs(a[9 + k] - b[k]) < 1);
  };

  /** From the camera of a hero of `side`, cables it cannot ride glow, and those that nobody holds carry no energy. */
  function updateCables(tick: number, side?: Team) {
    const teams = teamsAt(tick);
    if (teams === cableTeams && side === cableSide) return;
    cableTeams = teams;
    cableSide = side;
    teams.forEach((team, line) => {
      const glows = side !== undefined && team !== side, idle = glows && team < 0;
      cableColor.set(idle ? IDLE_CABLE : laneColor(team));
      for (let i = 0; i < CABLE_STEPS * 2; i++) cableColor.toArray(cableColors, (line * CABLE_STEPS * 2 + i) * 3);
      // The glow of a cable that nobody holds runs out where a held one goes on.
      const [before, after] = [-1, 1].map((step) => idle && teams[line + step] >= 0 && touches(line, line + step));
      const glowAt = (t: number) => Number(glows) * Math.min(before ? t : 1, after ? 1 - t : 1);
      for (let i = 0; i < CABLE_STEPS; i++) {
        cableShows.set([glowAt(i / CABLE_STEPS), glowAt((i + 1) / CABLE_STEPS), Number(!idle)], (line * CABLE_STEPS + i) * 3);
      }
    });
    cableGeometry.attributes.instanceColorStart.needsUpdate = true;
    cableGeometry.attributes.instanceShows.needsUpdate = true;
  }

  const objectiveRing = new THREE.RingGeometry(170, 200, 64).translate(0, 0, 4);
  const objectiveRings = replay.objectives.map(({ team, x, y, z }) => {
    const ring = new THREE.Mesh(objectiveRing, new THREE.MeshBasicMaterial({ color: asShown(teamColor(team)) }));
    ring.position.set(x, y, z);
    world.add(ring);
    return ring;
  });

  // Drawn over the map so fights inside buildings and tunnels stay visible.
  const fightMaterial = new THREE.MeshBasicMaterial({ color: asShown('#ffffff'), transparent: true, depthTest: false });
  const fightGeometry = new THREE.RingGeometry(0.96, 1, 96);
  const fightRings = fights.map((fight) => {
    const mesh = new THREE.Mesh(fightGeometry, fightMaterial);
    mesh.position.set(fight.x, fight.y, fight.z + 20);
    mesh.scale.setScalar(fight.radius + 300);
    mesh.renderOrder = HERO_ORDER + 1;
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
  const arriving: Promise<void>[] = [];
  const isFirst = ({ team }: HeroTrack) => team === (replay.heroes[opening.hero]?.team ?? team);
  const heroes = replay.heroes.map((hero, index) => {
    const group = new THREE.Group();
    const color = teamColor(hero.team);
    const ghost = xrayMaterial(color);
    const xray = new THREE.Mesh(bodyGeometry, ghost);
    xray.renderOrder = XRAY_ORDER;
    const body = new THREE.Mesh(bodyGeometry, new THREE.MeshLambertMaterial({ color, transparent: true }));
    const visor = new THREE.Mesh(visorGeometry, visorMaterial);
    body.renderOrder = visor.renderOrder = HERO_ORDER;
    const capsule = new THREE.Group().add(body, visor, xray);
    const ring = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color: asShown(color) }));
    group.add(capsule, ring);

    const element = document.createElement('button');
    element.className = 'label';
    element.setAttribute('aria-label', 'Watch ' + hero.hero);
    element.dataset.team = String(hero.team);
    element.style.setProperty('--team', teamColor(hero.team));
    const plate = createPlate(hero.player || hero.hero);
    const indicator = createIndicator(hero);
    fitName(plate.name);
    fitName(indicator.name, 10, 150);
    const cast = document.createElement('em');
    cast.className = 'cast';
    cast.hidden = true;
    plate.element.prepend(cast);
    element.append(plate.element, indicator.element);
    element.addEventListener('click', () => onSelect(index));

    const label = new CSS2DObject(element);
    label.center.set(0.5, 1);
    labels.add(label);
    world.add(group);

    const timeline = heroTimeline(replay, index);
    const hits = blowsTo(replay, index);
    const entry = { hero, group, ring, fallen: null as { sample: number; on: typeof stage.collision; fall: HeroModel['fall'] } | null, ghost, label, element, plate, indicator, cast, timeline, hits, anchor: 0, anchoredAt: -Infinity, seenAt: -Infinity, seenBy: -1, shownCast: '', model: null as HeroModel | null, missed: false, moved: NaN };
    arriving.push(createHeroModel(hero, replay.topologies, replay.ticksPerSample / replay.tickRate, HERO_SCALE, ghost, isFirst(hero) ? RANK.now : RANK.rest).then(async (model) => {
      if (!model || disposed) return;
      model.object.visible = false;
      group.add(model.object);
      await stage.warm(model.object);
      if (disposed) return;
      group.remove(capsule);
      entry.model = model;
      heroPasses.add(model);
      requestDraw();
    }));
    return entry;
  });

  const compact = matchMedia('(max-width: 899px), (max-height: 519px)');
  const plateSizes = heroes.map(({ element, plate, cast }) => ({
    label: watchSize(element, requestDraw), name: watchSize(plate.name, requestDraw), cast: watchSize(cast, requestDraw),
  }));
  const updateUnitPlates = createUnitPlates(replay, labels, teamColor);

  const figures = createFigures(replay, world, stage.rehearse, requestDraw, opening);
  const props = createProps(replay, world, stage.rehearse, figures.ready, requestDraw);
  const frustum = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const sight = new THREE.Vector3();
  const spot = new THREE.Vector3();
  const seen = new THREE.Sphere();
  const shots = createShots(replay, world, teamColor, heroes);
  const snow = createSnowfall();
  snow.renderOrder = HERO_ORDER + 1;
  world.add(snow);
  const updateFlashes = createFlashes(replay, heroes, figures.find);
  const effects = replay.effects && createEffects({ ...replay, effects: replay.effects }, { ...stage, world }, heroes, figures.find, requestDraw);
  const updateDashTrails = createDashTrails(replay, world, heroes, effects?.texture);

  const resolution = adaptiveResolution();
  let previousCpu = 0;

  const fit = () => {
    const { clientWidth, clientHeight } = container;
    labelRenderer.setSize(clientWidth, clientHeight);
    const scale = Math.min(devicePixelRatio, 2);
    damageCanvas.width = clientWidth * scale;
    damageCanvas.height = clientHeight * scale;
    damage.setTransform(scale, 0, 0, scale, 0, 0);
    hiddenCableMaterial.resolution.set(clientWidth, clientHeight);
    shots.setResolution(clientWidth, clientHeight);
  };
  const size = new THREE.Vector2();
  const resize = new ResizeObserver(() => {
    renderer.getSize(size);
    // Setting the size blanks the picture, even to what it is.
    if (size.x !== container.clientWidth || size.y !== container.clientHeight) stage.resize();
    fit();
    requestDraw();
  });

  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let followed = -1;
  let shoulder = true;
  let overlays = true;
  let wallDistance: ReturnType<typeof createWalls> | null;
  const eye = new THREE.Vector3();
  const lying = new THREE.Vector3();
  const shoulderPose = createShoulderView();
  let collision: typeof stage.collision;
  let open: ReturnType<typeof createSolid> | null;
  let solids: ReturnType<typeof createSolid>[] = [];
  // The hero whose skeleton the camera has already posed in this frame.
  let posed = -1;

  let dollyLevel = 0;
  const dolly = { out: 0, along: 0 };
  let dollied = 0;

  /** Goes on with the move to the zoom level picked last. */
  function moveDolly() {
    const out = dollyLevel ? 1 : 0;
    const along = Math.max(0, (dollyLevel - 1) / (DOLLY_LEVELS - 1));
    if (dolly.out === out && dolly.along === along) return;
    const now = performance.now();
    const seconds = Math.min(0.05, (now - dollied) / 1000);
    dollied = now;
    dolly.out = approach(dolly.out, out, 20, seconds);
    dolly.along = approach(dolly.along, along, 20, seconds);
    requestDraw();
  }

  let wheel = 0;
  const onWheel = (event: WheelEvent) => {
    if (followed < 0 || !shoulder || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    // Touchpads send many small movements where a wheel sends one for each notch.
    wheel = event.deltaMode || Math.abs(event.deltaY) >= 100 ? Math.sign(event.deltaY) : wheel + event.deltaY / 100;
    const steps = Math.trunc(wheel);
    if (!steps) return;
    wheel = 0;
    zoom(steps);
  };
  /** Moves the shoulder camera away from the hero by a number of steps, or back with a negative one. */
  function zoom(steps: number) {
    const level = THREE.MathUtils.clamp(dollyLevel + steps, 0, DOLLY_LEVELS);
    if (level === dollyLevel) return;
    dollyLevel = level;
    dollied = performance.now();
    onZoom(level / DOLLY_LEVELS);
    requestDraw();
  }

  const look = new THREE.Vector3();
  const pastView = createShoulderView();
  const pastCamera = new THREE.PerspectiveCamera();
  const toMap = new THREE.Matrix4();

  const solidFor = (index: number) =>
    collision ? solids[index] ??= heroSolid(collision.solid, replay, heroes[index].hero, world) : null;

  /** Points `sight` as the player looked behind a hero at `tick`, on the map. */
  function sightAt(index: number, tick: number, sight: THREE.Ray) {
    const { hero } = heroes[index];
    placeCamera(replay, hero, tick, shoulderView(replay, hero, tick, AT_SHOULDER, pastView), world, solidFor(index), pastCamera, camera.zoom);
    sight.origin.copy(pastCamera.position);
    pastCamera.getWorldDirection(sight.direction);
    sight.applyMatrix4(toMap.copy(world.matrixWorld).invert());
  }

  const origin = new THREE.Vector3();
  const push = new THREE.Vector3();
  const HELD = 0.1;

  /** Lays a hero down where its body is by now. It falls from how the hero last stood. */
  function layDown(entry: typeof heroes[number], tick: number) {
    const { hero, group, timeline } = entry;
    const { state, pose, update } = timeline;
    const model = entry.model!;
    group.scale.setScalar(1 / HERO_SCALE);
    // Bodies fall in the space of the map, which a hero who skips frames has an old place in.
    model.object.matrixWorldAutoUpdate = true;
    if (entry.fallen?.sample !== pose.sample || entry.fallen.on !== collision) {
      const { sample, body } = pose;
      const last = sample * replay.ticksPerSample;
      const stand = (at: number) => {
        update(at);
        pose.body = body;
        group.position.set(state.x, state.y, state.z);
        group.rotation.z = THREE.MathUtils.degToRad(state.bodyYaw);
        model.animate(pose, false, wallDistance);
      };
      const earlier = last - HELD * replay.tickRate;
      const steady = !!hero.health[Math.max(0, Math.floor(earlier / replay.ticksPerSample))];
      if (steady) {
        stand(earlier);
        model.fall?.hold();
        origin.copy(group.position);
      }
      stand(last);
      const { fall } = model;
      const [x, y, z] = hero.deaths?.find((death) => death.sample === sample + 1)?.force ?? [0, 0, 0];
      world.localToWorld(spot.copy(group.position));
      fall?.drop(!steady || origin.distanceTo(group.position) > TELEPORT_SPEED * HELD, push.set(x, z, -y),
        collision && createSolid(collision.solid), spot.y);
      entry.fallen = { sample, on: collision, fall };
      update(tick);
    }
    const { fall } = entry.fallen;
    group.visible = !!fall;
    fall?.lie(pose.sinceDeath, group, origin.set(state.x, state.y, state.z));
  }

  /** Puts the camera behind the followed hero, short of any wall in between. */
  function placeShoulderCamera(tick: number) {
    const { hero, group, model, timeline } = heroes[followed];
    const { state, pose } = timeline;
    let death;
    if (!state.health && pose.sinceDeath < BODY_SECONDS) {
      lying.copy(group.position);
      if (model?.body) {
        group.scale.setScalar(1 / HERO_SCALE);
        model.animate(pose);
        posed = followed;
        world.worldToLocal(model.body.getWorldPosition(lying));
      }
      death = { seconds: pose.sinceDeath, body: lying };
    }
    moveDolly();
    const view = shoulderView(replay, hero, tick, dolly, shoulderPose, death);
    // Preserve the shoulder and reticle together on tall screens without shifting the sightline.
    holeDepth.value = placeCamera(replay, hero, tick, view, world, solidFor(followed), camera, THREE.MathUtils.clamp(camera.aspect, 0.42, 1), open);
    eye.copy(view.pivot);
    camera.getWorldDirection(look);
  }

  function setViewScale() {
    effects?.follow(followed);
    const close = followed >= 0 && shoulder;
    heroes.forEach((hero) => {
      hero.ghost.visible = overlays && !close;
    });
    hiddenCables.visible = overlays && !close;
    bloom.enabled = close;
    stage.setTint(overlays && followed >= 0 ? teamColor(heroes[followed].hero.team) : undefined);
    camera.zoom = 1;
    camera.fov = close ? verticalFov() : ORBIT_FOV;
    [fog.near, fog.far] = close ? SHOULDER_HAZE : OVERVIEW_HAZE;
    camera.far = fog.far;
    camera.updateProjectionMatrix();
    controls.enabled = !close;
    // The orbit stays centered on a followed hero.
    controls.enablePan = followed < 0;
  }

  const drawDamage = createDamageOverlay(replay, damage, world, camera, teamColor, requestDraw, sightAt);

  const useMap = () => {
    wallDistance = stage.walls;
    snow.material.uniforms.snowHeight.value = stage.snowHeight;
    shots.setWalls(wallDistance);
    effects?.setWalls(wallDistance);
    if (collision === stage.collision) return;
    collision = stage.collision;
    open = collision && createSolid(collision.open);
    solids = [];
  };

  const orbitScale = () => THREE.MathUtils.lerp(1 / HERO_SCALE, 1, THREE.MathUtils.smoothstep(controls.getDistance(), 600, FOLLOW_DISTANCE));
  const heroPosition = (index: number) => heroes[index].group.getWorldPosition(target).setY(target.y + 100 * orbitScale());

  return {
    /** Puts the view on the page. It looks on from where another one on the same stage does. */
    show(from?: { followed: number; shoulder: boolean; overlays: boolean; dollyLevel: number; dolly: typeof dolly; target: THREE.Vector3 }) {
      world.visible = true;
      container.append(labelRenderer.domElement, damageCanvas);
      // The labels lie over the canvas.
      container.addEventListener('wheel', onWheel, { passive: false });
      controls.connect(renderer.domElement);
      fit();
      resize.observe(container);
      useMap();
      if (!from) return;
      ({ followed, shoulder, overlays, dollyLevel } = from);
      Object.assign(dolly, from.dolly);
      controls.target.copy(from.target);
      heroes[followed]?.element.classList.add('selected');
      setViewScale();
    },

    get look() {
      return { followed, shoulder, overlays, dollyLevel, dolly, target: controls.target };
    },

    /** Late models join the scene as they arrive. Particle downloads run independently. */
    async prepare(full = false) {
      const models = full ? [...arriving, props.ready]
        : arriving.filter((_, i) => isFirst(replay.heroes[i]) || isHere(replay.heroes[i].heroId));
      await Promise.race([Promise.allSettled([figures.ready, ...models]), new Promise((resolve) => setTimeout(resolve, 2000))]);
      if (!disposed) await stage.warm(world);
    },

    get listener() {
      const { x, y, z } = followed >= 0 && shoulder ? eye : controls.target;
      const m = camera.matrixWorld.elements;
      return { x, y: -z, z: y, rightX: m[0], rightY: -m[2] };
    },

    update(tick: number, playing: boolean, advancing: boolean, reserved?: DOMRect[]) {
      const started = performance.now();
      const ratio = renderer.getPixelRatio();
      const next = resolution(playing, ratio, Math.min(devicePixelRatio, MAX_PIXEL_RATIO), started, previousCpu);
      // Resizing clears the canvas, so do it before drawing this frame.
      if (next !== ratio) {
        renderer.setPixelRatio(next);
        composer.setPixelRatio(next);
        composer.setSize(container.clientWidth, container.clientHeight);
      }
      const seconds = tick / replay.tickRate;
      const close = followed >= 0 && shoulder;
      for (const entry of heroes) {
        const { hero, group, ring, label, plate, model, timeline, hits } = entry;
        const cast = timeline.update(tick);
        const { state, pose } = timeline;
        const alive = state.health > 0;
        group.visible = alive || (!!model && Number.isFinite(pose.sinceDeath));
        ring.visible = overlays && alive && !close && staysGrounded(hero.moves, Math.floor(pose.sample));
        label.visible = overlays && alive;
        group.position.set(state.x, state.y, state.z);
        group.rotation.z = THREE.MathUtils.degToRad(state.bodyYaw);
        if (alive) entry.fallen = null;
        else if (group.visible) layDown(entry, tick);
        const ultimate = ultimateAt(hero, tick);
        const lost = recentLoss(hits, tick, replay.tickRate, state.maxHealth);
        plate.vitals.update(state, !!ultimate?.trained && !ultimate.remaining, lost, lastAtOrBefore(hero.shield ?? [], tick)?.amount);

        const shown = cast && tick - cast.tick < CAST_SECONDS * replay.tickRate ? labelFor(cast.ability) : '';
        if (shown !== entry.shownCast) {
          entry.shownCast = shown;
          entry.cast.hidden = !shown;
          if (shown) entry.cast.textContent = shown;
        }
      }

      posed = -1;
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
      stage.cull(close ? eye : undefined);
      const scale = close ? 1 / HERO_SCALE : orbitScale();
      // Keep orbit framing fixed when a wall passes between the camera and the subject.
      const distance = controls.getDistance();
      const tracking = !close && followed >= 0 && heroes[followed].group.visible;
      let radius = tracking ? 120 * scale * (1 - THREE.MathUtils.smoothstep(distance, FOLLOW_DISTANCE, 2 * FOLLOW_DISTANCE)) : 0;
      if (radius > 0 && !orbitBlocked(wallDistance, stage.props, camera.position, controls.target, radius)) radius = 0;
      orbitFocus.set(distance, radius);
      orbitDrop.value = 0;
      if (radius > 0) {
        const { hero, group, timeline } = heroes[followed];
        if (timeline.state.health > 0 && !grounded(hero.moves[Math.floor(timeline.pose.sample)])) {
          orbitDrop.value = orbitClearance(wallDistance, group.getWorldPosition(spot), radius);
        }
      }
      if (!close) holeDepth.value = 0;
      const { width, height } = labelRenderer.getSize();
      const occupied: LabelBox[] = reserved?.slice() ?? [];
      const clothRange = CHEST_HEIGHT * camera.projectionMatrix.elements[5] * renderer.domElement.height / 2 / CLOTH_PIXELS;
      const pixels = height / 2 * camera.projectionMatrix.elements[5];
      const fighting = close && lastAtOrBefore(heroes[followed].hero.combat ?? [], tick)?.active;
      heroes.forEach((entry, index) => {
        const { hero, group, label, plate, indicator, element, model, timeline } = entry;
        group.scale.setScalar(scale);
        const position = world.localToWorld(spot.copy(group.position));
        const visible = group.visible && (index === followed || frustum.intersectsSphere(seen.set(position, 350)));
        const drawn = visible && (index === followed || stage.sees(seen.set(target.copy(position).setY(position.y + 45 * scale * HERO_SCALE), 110 * scale * HERO_SCALE)));
        if (model) {
          model.object.visible = drawn;
          const distance = sight.subVectors(position, camera.position).length();
          const still = close && index !== followed && timeline.state.health > 0 &&
            canWait(distance, tick - entry.moved, advancing, timeline.appearanceChanged);
          model.object.matrixWorldAutoUpdate = !still;
          if (!still) entry.moved = drawn ? tick : NaN;
          if (drawn && !still && index !== posed) model.animate(timeline.pose, index !== followed && distance > clothRange * scale, wallDistance);
          if (model.solid) {
            const depth = sight.dot(look);
            model.solid.value = !close || !timeline.state.health ? 1 : index === followed ? solidity(depth, 50)
              : distance < 150 ? solidity(Math.abs(depth), 100) : 1;
          }
        } else if (!entry.missed && (drawn || index === followed)) {
          entry.missed = true;
          hurryHero(hero);
        }
        if (!advancing) entry.seenBy = -1;
        if (close) label.visible &&= visible && index !== followed;
        if (!label.visible) return;
        if (close) {
          const { state } = timeline;
          const head = model?.head && drawn ? world.worldToLocal(model.head.getWorldPosition(position)).z - state.z : state.viewHeight;
          const anchor = heroAnchor(hero.heroId, head);
          entry.anchor = easeAnchor(entry.anchor, anchor, advancing ? seconds - entry.anchoredAt : 0);
          entry.anchoredAt = seconds;
          label.position.copy(group.position).setZ(state.z + entry.anchor);
          world.localToWorld(position.copy(label.position));
          const distance = sight.subVectors(position, camera.position).length();
          const depth = sight.dot(camera.getWorldDirection(offset));
          if (!wallDistance || distance >= ALWAYS_MARKED || wallDistance(camera.position, sight.divideScalar(distance), distance) >= distance - 8) {
            entry.seenAt = seconds;
            entry.seenBy = followed;
          }
          const held = entry.seenBy === followed ? sightHeld(seconds - entry.seenAt) : 0;
          const step = indicatorStep(distance, held > 0);
          const opacity = step ? 1 : held * plateOpacity(distance);
          label.visible = opacity > 0 && depth > camera.near;
          if (!label.visible) return;
          element.dataset.mark = step ? 'indicator' : 'plate';
          if (!step) {
            const scale = plateScale(distance) * pixels / depth;
            const { x, y } = position.project(camera);
            const { name, cast } = plateSizes[index];
            if (entry.shownCast) {
              const [left, right] = castRoom(x, width);
              entry.cast.style.setProperty('--room-left', left + 'px');
              entry.cast.style.setProperty('--room-right', right + 'px');
            }
            plate.place(distance, scale, opacity, hurtFor(entry.hits, tick, replay.tickRate, HURT_SECONDS));
            const fit = Number(plate.name.style.getPropertyValue('--fit')) || 1;
            occupied.push(heroPlateBox((1 + x) * width / 2, (1 - y) * height / 2, scale, width, compact.matches,
              plate.element.dataset.name === 'faded' ? 0 : name.clientWidth, fit, entry.shownCast ? cast.clientWidth : 0));
            return;
          }
          label.position.setZ(state.z + 25);
          const { x, y } = world.localToWorld(position.copy(label.position)).project(camera);
          const row = (1 - y) * height / 2;
          const shift = hudRow(row, height) - row;
          const centered = Math.hypot(x * width / 2, row + shift - height / 2) < 200 * height / 1080;
          indicator.update(distance, step, !!fighting && centered, isLowHealth(state), shift);
          return;
        }
        label.position.copy(group.position).setZ(group.position.z + LABEL_HEIGHT * scale);
        const { x, y, z } = world.localToWorld(position.copy(label.position)).project(camera);
        const { clientWidth: w, clientHeight: h } = plateSizes[index].label;
        if (w && h && Math.abs(z) <= 1) occupied.push(new DOMRect(((1 + x) * width - w) / 2, (1 - y) * height / 2 - h, w, h));
      });
      updateUnitPlates(tick, close && overlays ? camera : null, frustum, pixels, wallDistance, followed, advancing);
      figures.update(tick, frustum, camera.position, wallDistance, stage.sees, close && overlays, advancing, close ? eye : undefined);
      if (close && overlays) figures.reserveBars(camera, width, height, occupied);
      props.update(tick);
      updateFlashes(tick, close ? followed : -1);

      shots.update(tick, followed, camera);
      beamMaterial.uniforms.seconds.value = seconds;
      mapSeconds.value = seconds;
      if (followed >= 0) world.localToWorld(veilOpening.value.copy(heroes[followed].group.position));
      else veilOpening.value.copy(camera.position);
      updateCables(tick, close ? heroes[followed].hero.team : undefined);
      updateDashTrails(tick);
      snow.visible = close && !!snow.material.uniforms.snowHeight.value;
      snow.material.uniforms.seconds.value = seconds;
      snow.material.uniforms.pixels.value = renderer.domElement.height * camera.zoom;
      if (overlays) drawDamage(tick, close ? followed : -1, CHEST_HEIGHT * scale, occupied);
      replay.objectives.forEach((objective, index) => {
        objectiveRings[index].visible = overlays && !close && isStanding(objective, tick);
      });
      fights.forEach((fight, index) => {
        fightRings[index].visible = overlays && !close && tick >= fight.startTick && tick <= fight.endTick;
      });
      fightMaterial.opacity = 0.3 + 0.15 * Math.sin(seconds * 4);

      effects?.update(tick, frustum, followed < 0 ? undefined : heroes[followed].hero.team, advancing);
      composer.render();
      labelRenderer.render(labels, camera);
      previousCpu = performance.now() - started;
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

    zoom,
    /** Show the whole map, once no hero is followed. */
    overview() {
      camera.position.copy(OVERVIEW);
      controls.target.set(0, 0, 0);
    },

    /** Over the followed hero's shoulder or a free orbit around them. */
    setShoulder(on: boolean) {
      if (on === shoulder) return;
      const index = followed;
      if (index >= 0) this.follow(-1);
      shoulder = on;
      if (index >= 0) this.follow(index);
    },

    /** Call when the stage has more of the map. */
    useMap() {
      useMap();
      requestDraw();
    },

    /** Takes it off the stage, which stays for another view. */
    leave() {
      disposed = true;
      resize.disconnect();
      controls.removeEventListener('change', requestDraw);
      container.removeEventListener('wheel', onWheel);
      if (controls.domElement) controls.dispose();
      for (const { model } of heroes) if (model) heroPasses.remove(model);
      figures.dispose();
      props.dispose();
      effects?.dispose();
      world.traverse((object) => { if (object instanceof THREE.SkinnedMesh) object.skeleton.dispose(); });
      world.removeFromParent();
      labelRenderer.domElement.remove();
      damageCanvas.remove();
    },

    dispose() {
      this.leave();
      stage.dispose();
      container.replaceChildren();
    },
  };
}
