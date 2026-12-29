import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';

import { effectShaders } from './effectDraw.ts';
import { breathe } from './frames.ts';
import { GRADE } from './grade.ts';
import { createHeroPasses } from './heroShading.ts';
import { thin } from './lighting.ts';
import { orbitCutaway } from './map.ts';
import type { Glimpse, MapCells } from './mapCells.ts';
import { createWalls, isFoliage } from './walls.ts';

/** Half the side of a square that contains the whole map, in Source units. */
export const MAP_EXTENT = 11000;

export const OVERVIEW_HAZE: [number, number] = [30000, 120000];
const OVERVIEW_FAR = 200000;
// Past this, extra pixels cost more frame time than they add sharpness.
export const MAX_PIXEL_RATIO = 2;
export const ORBIT_FOV = 50;
/** Where the camera stands to show the whole map. */
export const OVERVIEW = new THREE.Vector3(0, 17000, 20000);
// The average of each side of the game's sky, east, west, north, south, up and down in Source coordinates, as
// scripts/export-assets.mjs prints them. The game fades into its most blurred copy, looked up where the eye looks.
const HAZE = [
  [0.0960, 0.1396, 0.2353], [0.1067, 0.1077, 0.1498], [0.0748, 0.1131, 0.1957], [0.0942, 0.1181, 0.1869],
  [0.0349, 0.0566, 0.0887], [0.0390, 0.0577, 0.1217],
];
// How strongly and how far down, in the game's layout pixels, the spectator bar tints the picture.
const TINT = 0x30 / 255;
const TINT_HEIGHT = 240;
// Ambient occlusion reach and depth tolerance, in Source units (inches).
const AO_RADIUS = 90;
const AO_THICKNESS = 60;

// The layer that new objects are on for the moment they are sent to the graphics card.
const WARMING = 2;
const WARM_BATCH = 32;

type Drawable = THREE.Mesh | THREE.Points | THREE.Line;
const isDrawable = (object: THREE.Object3D): object is Drawable => object instanceof THREE.Mesh
  || object instanceof THREE.Points || object instanceof THREE.Line;

const glsl = (color: number[]) => `vec3(${color.map((c) => c.toFixed(5)).join()})`;

// The haze grows evenly with the straight distance from the eye.
const { ShaderChunk } = THREE;
ShaderChunk.fog_pars_vertex = '\n#ifdef USE_FOG\n  varying vec3 vFogPlace;\n#endif\n';
ShaderChunk.fog_vertex = '\n#ifdef USE_FOG\n  vFogPlace = mvPosition.xyz;\n#endif\n';
ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float fogNear, fogFar;
  varying vec3 vFogPlace;
  float hazeShare() { return clamp((length(vFogPlace) - fogNear) / (fogFar - fogNear), 0.0, 1.0); }
  vec3 hazeColor() {
    vec3 look = normalize(vFogPlace * mat3(viewMatrix)), share = look * look;
    return share.x * (look.x > 0.0 ? ${glsl(HAZE[0])} : ${glsl(HAZE[1])})
      + share.z * (look.z < 0.0 ? ${glsl(HAZE[2])} : ${glsl(HAZE[3])})
      + share.y * (look.y > 0.0 ? ${glsl(HAZE[4])} : ${glsl(HAZE[5])});
  }
#endif
`;
ShaderChunk.fog_fragment = '\n#ifdef USE_FOG\n  gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(), hazeShare());\n#endif\n';

export type Stage = ReturnType<typeof createStage>;

/** The renderer, sky, light and map, which need no replay and so can be ready before one is. */
export function createStage(container: HTMLElement) {
  const renderer = new THREE.WebGLRenderer();
  // Asking for each shader's log stops the page until the graphics card has caught up.
  renderer.debug.checkShaderErrors = import.meta.env.DEV;
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  const skyTexture = new THREE.TextureLoader().load('game/sky.webp');
  skyTexture.colorSpace = THREE.SRGBColorSpace;
  skyTexture.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = skyTexture;
  const fog = new THREE.Fog(new THREE.Color().setRGB(...[0, 1, 2].map((c) => (HAZE[0][c] + HAZE[1][c] + HAZE[2][c] + HAZE[3][c]) / 4) as [number, number, number]), ...OVERVIEW_HAZE);
  scene.fog = fog;
  // Lights heroes and troopers from all around, as the game's own image-based lighting does.
  const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.12;
  scene.add(new THREE.HemisphereLight('#91afff', '#91634e', 0.93));
  for (const light of scene.children) light.layers.enable(WARMING);

  const camera = new THREE.PerspectiveCamera(ORBIT_FOV, 1, 4, OVERVIEW_FAR);
  camera.position.copy(OVERVIEW);
  // Multisampled, since the composer bypasses the canvas's own antialiasing.
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) }),
  );
  // The scene goes into the other one. What is drawn onto it afterwards reads its depth from there.
  const { renderTarget1: after } = composer;
  after.depthTexture!.dispose();
  after.depthTexture = null;
  after.depthBuffer = false;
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
  // The game's strength, 0.5, over its exposure, which this one comes before, and how much of it each blur has.
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.335, 0, 1);
  bloom.materialHighPassFilter.uniforms.smoothWidth.value = 0.999;
  bloom.compositeMaterial.uniforms.bloomFactors.value = [0.251, 0.3, 0.449, 0, 0];
  // It starts at a quarter of the size. A single sample there misses most pixels, and lamps a few pixels wide would flicker.
  bloom.materialHighPassFilter.fragmentShader = `
    uniform sampler2D tDiffuse;
    uniform float luminosityThreshold, smoothWidth;
    varying vec2 vUv;
    void main() {
      gl_FragColor = vec4(0.0);
      for (int i = 0; i < 4; i++) {
        vec4 texel = texture2D(tDiffuse, vUv + (vec2(i & 1, i >> 1) * 2.0 - 1.0) / vec2(textureSize(tDiffuse, 0)));
        gl_FragColor += 0.25 * texel * clamp((luminance(texel.rgb) - luminosityThreshold) / smoothWidth, 0.0, 1.0);
      }
    }`;
  // What effects draw for the glow alone, which the game adds at this size without holding it against the threshold.
  bloom.materialHighPassFilter.uniforms.effects = { value: null };
  bloom.materialHighPassFilter.fragmentShader = `uniform sampler2D effects;${bloom.materialHighPassFilter.fragmentShader.replace(/}\s*$/, `
      gl_FragColor.rgb += texture2D(effects, vUv).rgb;
    }`)}`;
  const sizeBloom = bloom.setSize.bind(bloom);
  bloom.setSize = (width, height) => sizeBloom(width / 2, height / 2);
  bloom.enabled = false;
  composer.addPass(bloom);
  const output = new OutputPass();
  // The game's spectator bar fades its team colour over the scene in linear light, which CSS cannot blend.
  const tint = output.uniforms.tint = { value: new THREE.Vector4() };
  const tintScale = output.uniforms.tintScale = { value: 0 };
  output.material.fragmentShader = output.material.fragmentShader
    .replace('varying vec2 vUv;', `uniform vec4 tint;\nuniform float tintScale;\nvarying vec2 vUv;${GRADE}`)
    // Characters and cut-out materials leave other values as opacity, through which the page would show.
    .replace('#ifdef SRGB_TRANSFER', `
      gl_FragColor = vec4(graded(gl_FragColor.rgb, vUv), 1.0);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, tint.rgb, tint.a * max(0., 1. - (1. - vUv.y) * tintScale));
      #ifdef SRGB_TRANSFER`);
  composer.addPass(output);
  ao.setGBuffer(composer.readBuffer.depthTexture!);

  const heroPasses = createHeroPasses();
  scene.onBeforeRender = (renderer, _, camera) => heroPasses.render(renderer, camera);

  // Everything under `world` is positioned in Source coordinates (Z up).
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world);
  // Neither moves, and a parent that recomputes its matrix makes every descendant do so too.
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

  const orbitFocus = new THREE.Vector2();
  const orbitDrop = { value: 0 };
  const holeDepth = { value: 0 };
  let currentMap: THREE.Object3D | undefined;
  const cells = (): MapCells | undefined => currentMap?.userData.cells;
  let warming: Promise<unknown> = Promise.resolve();
  let disposed = false;
  const warmed = new WeakSet<THREE.Object3D>();
  const drawn = new WeakSet<object>();
  // Sees everything, wherever it is.
  const wide = new THREE.OrthographicCamera(-1e6, 1e6, 1e6, -1e6, -1e6, 1e6);
  wide.layers.set(WARMING);

  async function canUpload() {
    await breathe();
    if (stage.renewing) await stage.renewing;
    return !disposed && !renderer.getContext().isContextLost();
  }

  /** Starts the shaders of these objects off the main thread, and waits for them. */
  async function compile(objects: Drawable[]) {
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < objects.length; i += WARM_BATCH) {
      if (!await canUpload()) return;
      const batch = new THREE.Group();
      batch.children = objects.slice(i, i + WARM_BATCH);
      // Shaders differ between drawing into the composer and onto the page.
      renderer.setRenderTarget(composer.readBuffer);
      pending.push(renderer.compileAsync(batch, wide, scene));
      renderer.setRenderTarget(null);
    }
    await Promise.all(pending);
  }

  /** Draws these objects where nobody sees it, whether they are shown now or not. */
  function drawUnseen(objects: Drawable[]) {
    const undo: (() => void)[] = [];
    const set = <T, K extends keyof T>(object: T, key: K, value: T[K]) => {
      const before = object[key];
      object[key] = value;
      undo.push(() => { object[key] = before; });
    };
    // The renderer would place all there is in the scene instead of just these.
    set(scene, 'matrixWorldAutoUpdate', false);
    // A material keeps the shader of its first draw, and only the one for what is not thinned out is compiled by then.
    set(holeDepth, 'value', 0);
    for (const object of objects) {
      object.updateWorldMatrix(true, false);
      set(object.layers, 'mask', wide.layers.mask);
      set(object.material as THREE.Material, 'visible', true);
      if (object instanceof THREE.InstancedMesh) set(object, 'count', Math.max(1, object.count));
      if (object.geometry instanceof THREE.InstancedBufferGeometry) {
        set(object.geometry, 'instanceCount', Math.max(1, object.geometry.instanceCount));
      }
      for (let at: THREE.Object3D | null = object; at; at = at.parent) set(at, 'visible', true);
    }
    renderer.setRenderTarget(composer.readBuffer);
    try {
      renderer.render(scene, wide);
    } finally {
      renderer.setRenderTarget(null);
      for (const restore of undo.reverse()) restore();
    }
  }

  async function upload(objects: Drawable[]) {
    const materials = new Set(objects.map(({ material }) => material as THREE.Material & { uniforms?: Record<string, THREE.IUniform> }));
    for (const { uniforms, userData, ...own } of materials) {
      const held = [uniforms, userData.uniforms].flatMap((values?: Record<string, THREE.IUniform>) => Object.values(values ?? {}).map(({ value }) => value));
      for (const value of [...Object.values({ ...own, ...userData }), ...held]) {
        if (!(value instanceof THREE.Texture)) continue;
        if (!await canUpload()) return;
        renderer.initTexture(value);
      }
    }
    for (let i = 0, most = 1; i < objects.length;) {
      if (!await canUpload()) return;
      // The first draw with a shader takes far longer than the ones after it, so at most one of those at a time.
      const batch: Drawable[] = [];
      for (let fresh = false; i < objects.length && batch.length < most; batch.push(objects[i++])) {
        const { currentProgram } = renderer.properties.get(objects[i].material) as { currentProgram?: object };
        if (!currentProgram || drawn.has(currentProgram)) continue;
        if (fresh) break;
        fresh = true;
        drawn.add(currentProgram);
      }
      const started = performance.now();
      drawUnseen(batch);
      most = performance.now() - started < 8 ? most + 1 : Math.ceil(most / 2);
    }
  }

  const stage = {
    renderer, scene, camera, composer, bloom, fog, world, orbitFocus, orbitDrop, holeDepth, heroPasses,
    walls: null as ReturnType<typeof createWalls> | null,
    props: null as ReturnType<typeof createWalls> | null,
    collision: null as { solid: THREE.BufferGeometry[]; open: THREE.BufferGeometry[] } | null,
    snowHeight: null as THREE.DataTexture | null,
    renewing: undefined as Promise<unknown> | undefined,

    resize() {
      const { clientWidth, clientHeight } = container;
      renderer.setSize(clientWidth, clientHeight);
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      tintScale.value = clientHeight / (TINT_HEIGHT * parseFloat(getComputedStyle(container).getPropertyValue('--p')));
    },

    /** Tints the top of the picture in the colour of the followed hero's team, or not at all. */
    setTint(color?: string) {
      const { r, g, b } = new THREE.Color(color);
      tint.value.set(r, g, b, color ? TINT : 0);
    },

    /** Draws a pass onto the shaded scene, once its shaders are there. */
    async addEffects(pass: Pass & { bloom?: UnrealBloomPass }) {
      await effectsCompiled;
      if (disposed) return;
      pass.bloom = bloom;
      composer.insertPass(pass, composer.passes.indexOf(ao) + 1);
    },

    removeEffects(pass: Pass) {
      bloom.materialHighPassFilter.uniforms.effects.value = null;
      composer.removePass(pass);
    },

    /**
     * Readies everything under `root` that is new to be drawn without a hitch: compiles its shaders, then sends its
     * textures and buffers to the graphics card a few at a time. It may be hidden, but must be in the scene.
     */
    warm(root: THREE.Object3D) {
      const fresh: Drawable[] = [];
      root.traverse((object) => {
        if (!warmed.has(object) && isDrawable(object)) {
          fresh.push(object);
        }
        warmed.add(object);
      });
      const work = Promise.all([compile(fresh), warming]).then(() => upload(fresh));
      // One model that cannot be drawn must not hold up the rest.
      warming = work.catch(() => {});
      return work;
    },

    /** Warms an object that is never shown, for the sake of others that share its materials and geometry. */
    async rehearse(object: THREE.Object3D) {
      object.visible = false;
      world.add(object);
      try {
        await stage.warm(object);
      } finally {
        world.remove(object);
      }
    },

    /** Shows a map in replay coordinates in place of the placeholder ground, or what it has gained since. */
    async setMap(map: THREE.Object3D) {
      if (currentMap !== map) {
        if (currentMap) world.remove(currentMap);
        world.add(map);
      }
      currentMap = map;
      const { snow } = map.userData;
      const parts = map.children.filter((part) => !warmed.has(part));
      // The map never moves, so its matrices are worked out once rather than every frame.
      map.updateWorldMatrix(true, true);
      map.updateMatrixWorld = () => {};
      const cutaway = orbitCutaway(orbitFocus, snow, orbitDrop, holeDepth);
      const foliageCutaway = orbitCutaway(orbitFocus, undefined, orbitDrop, holeDepth);
      const isThinned = () => holeDepth.value > 0;
      for (const part of parts) {
        part.visible = false;
        part.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          if (object.material instanceof THREE.MeshStandardMaterial) {
            const shader = isFoliage(object.material.name) ? foliageCutaway : cutaway;
            object.material.onBeforeCompile = shader;
            object.material.customProgramCacheKey = shader.cacheKey;
            if (!object.material.transparent) thin(object, isThinned);
          }
        });
      }
      await stage.warm(map);
      if (disposed || currentMap !== map) return;
      for (const part of parts) part.visible = true;
      placeholder.visible = false;
      stage.snowHeight = snow ?? null;
      const { collision = null } = map.userData;
      if (!collision) {
        stage.walls = createWalls(map.userData.solid ?? map);
        stage.props = null;
      } else if (stage.collision !== collision) {
        const trace = (tiles: THREE.BufferGeometry[]) => createWalls(new THREE.Group().add(...tiles.map((tile) => new THREE.Mesh(tile))));
        stage.walls = trace(collision.solid);
        stage.props = trace(collision.open);
      }
      stage.collision = collision;
    },

    /** Draws only as much of the map as the camera sees, looking past `eye` if that is given. */
    cull(eye?: THREE.Vector3) {
      cells()?.cull(camera, world.matrixWorld, eye);
    },

    /** Whether the map leaves something in this sphere in sight of the camera. */
    sees: (sphere: THREE.Sphere, last?: Glimpse) => cells()?.sees(sphere, last) ?? true,

    dispose() {
      disposed = true;
      if (currentMap) world.remove(currentMap);
      composer.dispose();
      heroPasses.dispose();
      skyTexture.dispose();
      environment.dispose();
      ao.dispose();
      bloom.dispose();
      renderer.domElement.remove();
      // Compiling polls the renderer, which must outlive it.
      Promise.all([warming, effectsCompiled]).then(() => {
        renderer.dispose();
        // Frees the GPU copy of the map now rather than whenever the browser collects the context.
        renderer.forceContextLoss();
      });
    },
  };
  camera.lookAt(scene.position);
  stage.resize();
  const passes = new THREE.Group();
  for (const pass of composer.passes) {
    for (const value of Object.values(pass).flat()) if (value instanceof THREE.Material) passes.add(new THREE.Mesh(ground.geometry, value));
  }
  renderer.setRenderTarget(composer.readBuffer);
  const compiled = renderer.compileAsync(passes, camera);
  // The first time, a driver can take five seconds for these. Nothing but the effects waits for them.
  const effectsCompiled = renderer.compileAsync(effectShaders(), camera);
  renderer.setRenderTarget(null);
  stage.warm(scene);
  warming = Promise.all([compiled, warming]).then(() => {
    if (disposed) return;
    bloom.enabled = true;
    composer.render();
    bloom.enabled = false;
  });
  return stage;
}
