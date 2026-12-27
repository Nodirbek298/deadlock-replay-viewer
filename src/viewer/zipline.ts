import * as THREE from 'three';

/** Of enemy ziplines on the game's minimap. Its file for the cables themselves names no color. */
export const IDLE_CABLE = new THREE.Color('#8c3726');

/** Lightning, plasma and energy, one in each channel. The length of a cable runs along v. */
const beam = typeof document === 'undefined' ? new THREE.Texture() : new THREE.TextureLoader().load('game/fx/beam.webp');
beam.wrapT = THREE.RepeatWrapping;
beam.anisotropy = 8;

/**
 * The energy beam of the cables: a ribbon that faces the camera, whose ends share a direction with the next piece of cable.
 * Speeds and textures are those of the game's zip_line_path_universal particles, in Source units.
 */
export const createBeamMaterial = () => new THREE.ShaderMaterial({
  uniforms: { seconds: { value: 0 }, pixels: { value: 1080 }, beam: { value: beam } },
  defines: { HALO: '24.0' },
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  vertexShader: `
    attribute vec3 instanceStart;
    attribute vec3 instanceEnd;
    attribute vec3 instanceColorStart;
    attribute vec2 instanceAlong;
    attribute vec3 instanceFrom;
    attribute vec3 instanceTo;
    // How much of the wide halo a piece shows at its start and end, and how much of the energy.
    attribute vec3 instanceShows;
    uniform float pixels;
    varying vec2 vShows;
    varying vec3 vTeam;
    varying float vAlong;
    varying float vAcross;
    varying float vPixel;
    vec3 sideways(vec3 along, vec3 p) {
      vec3 across = cross(mat3(modelViewMatrix) * along, p);
      // A cable that points at the eye has no side to widen to.
      return across * step(1e-4, length(across)) / max(length(across), 1e-4);
    }
    void main() {
      float end = step(0.5, position.y);
      vec3 from = (modelViewMatrix * vec4(instanceStart, 1.0)).xyz, to = (modelViewMatrix * vec4(instanceEnd, 1.0)).xyz;
      vec3 p = mix(from, to, end);
      vec3 across = sideways(instanceFrom, from), next = sideways(instanceTo, to);
      // Where the cable turns past the eye its sides swap, which must not twist the ribbon.
      across = mix(across, dot(across, next) < 0.0 ? -next : next, end);
      vPixel = 2.0 * max(-p.z, 1.0) / (projectionMatrix[1][1] * pixels);
      vShows = vec2(mix(instanceShows.x, instanceShows.y, end), instanceShows.z);
      vAcross = position.x * max(mix(9.0, HALO, vShows.x), 3.0 * vPixel);
      // The pieces of a cable seen from its end lie over each other.
      vShows.x *= smoothstep(0.02, 0.12, length(cross(mat3(modelViewMatrix) * mix(instanceFrom, instanceTo, end), normalize(p))));
      vAlong = mix(instanceAlong.x, instanceAlong.y, end);
      vTeam = instanceColorStart;
      gl_Position = projectionMatrix * vec4(p + across * vAcross, 1.0);
    }`,
  fragmentShader: `
    uniform float seconds;
    uniform sampler2D beam;
    varying vec2 vShows;
    varying vec3 vTeam;
    varying float vAlong;
    varying float vAcross;
    varying float vPixel;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = smoothstep(0.0, 1.0, fract(p));
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
    }
    float layer(float radius, float size, float speed, vec3 channel) {
      float u = vAcross / radius;
      return step(abs(u), 1.0) * dot(texture2D(beam, vec2(0.5 + 0.5 * u, (vAlong - speed * seconds) / size)).rgb, channel);
    }
    void main() {
      // In the game the light of a cable sinks by 2 * 5 / (2 * pi * 4) at most.
      float flicker = 1.0 - 0.4 * vShows.x * noise(vec2(vAlong / 200.0, 5.0 * seconds));
      float halo = 0.15 * vShows.x * smoothstep(1.0, 0.0, abs(vAcross) / max(HALO, 1.5 * vPixel));
      float radius = max(2.4, 1.5 * vPixel);
      float core = 0.5 + 0.5 * cos(3.14159 * min(1.0, abs(vAcross) / radius));
      float plasma = layer(radius, 300.0, 150.0, vec3(0.5, 1, 0));
      float surge = smoothstep(0.5, 0.8, noise(vec2(vAlong / 90.0, seconds * 1.5)));
      float reach = mix(3.0, 9.0, noise(vec2(vAlong / 180.0, 7.0 + seconds)));
      float bolt = surge * layer(reach, 900.0, -150.0, vec3(1, 0, 0));
      float energy = surge * layer(9.0, 1800.0, -50.0, vec3(0, 0, 1));
      vec3 pale = mix(vTeam, vec3(dot(vTeam, vec3(0.3, 0.6, 0.1))), 0.4);
      vec3 light = vTeam * (0.25 * core + 0.5 * core * plasma + 0.6 * energy) + pale * 1.1 * bolt;
      gl_FragColor = flicker * vec4(vShows.y * light + vTeam * halo, 0.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
