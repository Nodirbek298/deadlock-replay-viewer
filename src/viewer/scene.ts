import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

import { isStanding, sampleHero } from '../replay/sample.ts';
import { createHeroModel } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import type { HeroState } from '../replay/sample.ts';
import type { Replay, Team } from '../replay/types.ts';

const TEAM_COLORS = ['#e9a23b', '#4d8df0'];
export const teamColor = (team: Team) => TEAM_COLORS[team] ?? '#aab1bd';

/** Half the side of a square that contains the whole map, in Source units. */
export const MAP_EXTENT = 11000;

const FOLLOW_DISTANCE = 1800;
// Larger than life so heroes stay readable from the overview camera.
const HERO_SCALE = 1.6;
// Ticks either side of the current one used to estimate a hero's velocity.
const VELOCITY_WINDOW = 4;

export function createView(container: HTMLElement, replay: Replay, onSelect: (hero: number) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'labels';
  container.append(renderer.domElement, labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#12151b');
  scene.add(new THREE.HemisphereLight('#ffffff', '#3a3f4a', 2.4));
  const sun = new THREE.DirectionalLight('#ffffff', 1.4);
  sun.position.set(0.4, 1, 0.6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 1, 10, 200000);
  camera.position.set(0, 17000, 20000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 200;
  controls.maxDistance = 60000;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;

  // Everything under `world` is positioned in Source coordinates (Z up).
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world);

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

  const objectiveGeometry = new THREE.BoxGeometry(220, 220, 380).translate(0, 0, 190);
  const objectives = replay.objectives.map((objective) => {
    const color = new THREE.Color(teamColor(objective.team)).multiplyScalar(0.55);
    const mesh = new THREE.Mesh(objectiveGeometry, new THREE.MeshLambertMaterial({ color }));
    mesh.position.set(objective.x, objective.y, objective.z);
    world.add(mesh);
    return mesh;
  });

  // Stands in until the hero's model loads, or for heroes without one.
  const bodyGeometry = new THREE.CapsuleGeometry(42, 76, 4, 12).rotateX(Math.PI / 2).translate(0, 0, 80);
  const visorGeometry = new THREE.BoxGeometry(30, 58, 20).translate(32, 0, 118);
  const visorMaterial = new THREE.MeshLambertMaterial({ color: '#15181e' });
  const ringGeometry = new THREE.RingGeometry(50, 66, 32).translate(0, 0, 3);

  let disposed = false;
  const heroes = replay.heroes.map((hero, index) => {
    const group = new THREE.Group();
    const color = teamColor(hero.team);
    // Drawn only where something is in front, so heroes behind buildings and under bridges stay visible.
    // The offset keeps it from passing on the hero's own surface, which it shares.
    const xrayMaterial = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
    });
    const xray = new THREE.Mesh(bodyGeometry, xrayMaterial);
    xray.renderOrder = 1;
    const capsule = new THREE.Group().add(
      new THREE.Mesh(bodyGeometry, new THREE.MeshLambertMaterial({ color })),
      new THREE.Mesh(visorGeometry, visorMaterial),
      xray,
    );
    group.add(capsule, new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color })));

    const element = document.createElement('button');
    element.className = 'label';
    element.style.setProperty('--team', teamColor(hero.team));
    const name = document.createElement('b');
    name.textContent = hero.hero;
    const player = document.createElement('span');
    player.textContent = hero.player;
    const hp = document.createElement('i');
    hp.className = 'hp';
    const hpFill = hp.appendChild(document.createElement('i'));
    element.append(name, player, hp);
    element.addEventListener('click', () => onSelect(index));

    const label = new CSS2DObject(element);
    label.position.set(0, 0, 240);
    label.center.set(0.5, 1);
    group.add(label);
    world.add(group);

    const entry = { group, element, hpFill, model: null as HeroModel | null };
    createHeroModel(hero.heroId, HERO_SCALE, xrayMaterial).then((model) => {
      if (!model || disposed) return;
      capsule.visible = false;
      group.add(model.object);
      entry.model = model;
    });
    return entry;
  });

  const resize = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = container;
    renderer.setSize(clientWidth, clientHeight);
    labelRenderer.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
  });
  resize.observe(container);

  const state = {} as HeroState;
  const before = {} as HeroState;
  const after = {} as HeroState;
  let lastTick = 0;
  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let followed = -1;
  let currentMap: THREE.Object3D | null = null;

  const heroPosition = (index: number) => heroes[index].group.getWorldPosition(target).setY(target.y + 100);

  return {
    update(tick: number) {
      // Replay time, so animations follow the playback speed and stop when paused or scrubbed back.
      const dt = THREE.MathUtils.clamp((tick - lastTick) / replay.tickRate, 0, 0.25);
      lastTick = tick;
      replay.heroes.forEach((hero, index) => {
        const { group, hpFill, model } = heroes[index];
        sampleHero(replay, hero, tick, state);
        group.visible = state.health > 0;
        group.position.set(state.x, state.y, state.z);
        const yaw = THREE.MathUtils.degToRad(state.yaw);
        group.rotation.z = yaw;
        if (model && group.visible) {
          sampleHero(replay, hero, tick - VELOCITY_WINDOW, before);
          sampleHero(replay, hero, tick + VELOCITY_WINDOW, after);
          const seconds = (2 * VELOCITY_WINDOW) / replay.tickRate;
          const vx = (after.x - before.x) / seconds;
          const vy = (after.y - before.y) / seconds;
          model.animate(vx * Math.cos(yaw) + vy * Math.sin(yaw), vy * Math.cos(yaw) - vx * Math.sin(yaw), dt);
        }
        hpFill.style.width = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
      });
      replay.objectives.forEach((objective, index) => {
        objectives[index].visible = isStanding(objective, tick);
      });

      if (followed >= 0) {
        // Shift camera and orbit target together so the user's orbit around the hero is kept.
        offset.subVectors(heroPosition(followed), controls.target);
        camera.position.add(offset);
        controls.target.copy(target);
      }
      controls.update();
      renderer.render(scene, camera);
      labelRenderer.render(scene, camera);
    },

    /** Follow a hero, or pass -1 to release the camera where it is. */
    follow(index: number) {
      followed = index;
      heroes.forEach((hero, i) => hero.element.classList.toggle('selected', i === index));
      if (index < 0) return;
      offset.subVectors(camera.position, controls.target);
      offset.setLength(Math.min(offset.length(), FOLLOW_DISTANCE));
      controls.target.copy(heroPosition(index));
      camera.position.copy(target).add(offset);
    },

    /** Shows a map in replay coordinates in place of the placeholder ground, or the placeholder for null. */
    setMap(map: THREE.Object3D | null) {
      if (currentMap) world.remove(currentMap);
      currentMap = map;
      placeholder.visible = !map;
      if (map) world.add(map);
    },

    dispose() {
      disposed = true;
      resize.disconnect();
      controls.dispose();
      renderer.dispose();
      container.replaceChildren();
    },
  };
}
