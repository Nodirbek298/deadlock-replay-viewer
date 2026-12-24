import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';

import { orbitCutaway } from './map.ts';
import { createWalls, fadesNearCamera } from './walls.ts';

/** Half the side of a square that contains the whole map, in Source units. */
export const MAP_EXTENT = 11000;

export const OVERVIEW_HAZE: [number, number] = [30000, 120000];
const OVERVIEW_FAR = 200000;
// Half the side of the sun's shadow box: tight behind a hero, wider as the orbit camera pulls back.
const SHADOW_NEAR = 900;
const SHADOW_FAR = 7000;
const SHADOW_MAP = 2048;
// Past this, extra pixels cost more frame time than they add sharpness.
export const MAX_PIXEL_RATIO = 2;
export const ORBIT_FOV = 50;
const HORIZON = '#38435c';
const SKY: [number, string][] = [
  [0, '#1e2946'], [0.30, '#263559'], [0.42, '#726987'], [0.48, '#b77c65'], [0.5, HORIZON],
  [0.55, '#343240'], [0.68, '#191823'], [1, '#0c0b10'],
];
// Ambient occlusion reach and depth tolerance, in Source units (inches).
const AO_RADIUS = 90;
const AO_THICKNESS = 60;

export type Stage = ReturnType<typeof createStage>;

/** The renderer, sky, light and map, which need no replay and so can be ready before one is. */
export function createStage(container: HTMLElement) {
  const renderer = new THREE.WebGLRenderer();
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Redrawn every other frame, which halves its cost and does not show at replay speeds.
  renderer.shadowMap.autoUpdate = false;
  container.append(renderer.domElement);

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

  const streetLamps = new THREE.Uniform<THREE.Data3DTexture | null>(null);
  const orbitFocus = new THREE.Vector2();
  const orbitDrop = { value: 0 };
  const shoulderCut = new THREE.Vector2();
  let currentMap: THREE.Object3D | undefined;
  let compiled: Promise<unknown> = Promise.resolve();
  let disposed = false;

  const stage = {
    renderer, scene, camera, composer, bloom, fog, world, streetLamps, orbitFocus, orbitDrop, shoulderCut,
    walls: null as ReturnType<typeof createWalls> | null,
    snowHeight: null as THREE.DataTexture | null,

    resize() {
      const { clientWidth, clientHeight } = container;
      renderer.setSize(clientWidth, clientHeight);
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
    },

    /** The shadow box follows what the camera looks at, sized to how much of the map is in view. */
    aimSun(focus: THREE.Vector3) {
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
    },

    setMap(map: THREE.Object3D) {
      if (currentMap) world.remove(currentMap);
      currentMap = map;
      const { snow, lamps } = map.userData;
      streetLamps.value = lamps;
      stage.snowHeight = snow ?? null;
      sun.intensity = snow ? 0.53 : 1.45;
      placeholder.visible = false;
      world.add(map);
      // The map never moves, so its matrices are worked out once rather than every frame.
      map.updateWorldMatrix(true, true);
      map.matrixWorldAutoUpdate = false;
      const cutaway = orbitCutaway(orbitFocus, undefined, snow, lamps, orbitDrop);
      const propCutaway = orbitCutaway(orbitFocus, shoulderCut, undefined, lamps, orbitDrop);
      map.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.castShadow = object.receiveShadow = object.material.depthWrite;
        if (object.material instanceof THREE.MeshStandardMaterial) {
          const shader = fadesNearCamera(object.material.name) ? propCutaway : cutaway;
          object.material.onBeforeCompile = shader;
          object.material.customProgramCacheKey = shader.cacheKey;
        }
      });
      stage.walls = createWalls(map);
    },

    /** Compiles the shaders off the main thread, then draws one frame so the map is on the GPU before it is shown. */
    async prepare() {
      stage.aimSun(scene.position);
      // Shaders differ between drawing into the composer and onto the page.
      renderer.setRenderTarget(composer.readBuffer);
      const work = renderer.compileAsync(scene, camera);
      renderer.setRenderTarget(null);
      compiled = Promise.all([compiled, work]);
      await work;
      if (disposed) return;
      renderer.shadowMap.needsUpdate = true;
      composer.render();
    },

    dispose() {
      disposed = true;
      if (currentMap) world.remove(currentMap);
      composer.dispose();
      skyTexture.dispose();
      environment.dispose();
      ao.dispose();
      bloom.dispose();
      renderer.domElement.remove();
      // Compiling polls the renderer, which must outlive it.
      compiled.then(() => {
        renderer.dispose();
        // Frees the GPU copy of the map now rather than whenever the browser collects the context.
        renderer.forceContextLoss();
      });
    },
  };
  camera.lookAt(scene.position);
  stage.resize();
  return stage;
}
