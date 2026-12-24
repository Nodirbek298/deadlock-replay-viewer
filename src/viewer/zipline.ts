import * as THREE from 'three';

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
    uniform float pixels;
    varying vec3 vTeam;
    varying float vAlong;
    varying float vAcross;
    varying float vPixel;
    void main() {
      float end = step(0.5, position.y);
      vec3 p = (modelViewMatrix * vec4(mix(instanceStart, instanceEnd, end), 1.0)).xyz;
      vec3 across = cross(mat3(modelViewMatrix) * mix(instanceFrom, instanceTo, end), p);
      // A cable that points at the eye has no side to widen to.
      across *= step(1e-4, length(across)) / max(length(across), 1e-4);
      vPixel = 2.0 * max(-p.z, 1.0) / (projectionMatrix[1][1] * pixels);
      vAcross = position.x * max(9.0, 3.0 * vPixel);
      vAlong = mix(instanceAlong.x, instanceAlong.y, end);
      vTeam = instanceColorStart;
      gl_Position = projectionMatrix * vec4(p + across * vAcross, 1.0);
    }`,
  fragmentShader: `
    uniform float seconds;
    uniform sampler2D beam;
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
      float radius = max(1.6, 1.5 * vPixel);
      float core = smoothstep(1.0, 0.0, abs(vAcross) / radius);
      float plasma = layer(radius, 300.0, 150.0, vec3(0.5, 1, 0));
      float surge = smoothstep(0.35, 0.75, noise(vec2(vAlong / 90.0, seconds * 1.5)));
      float reach = mix(3.0, 9.0, noise(vec2(vAlong / 180.0, 7.0 + seconds)));
      float bolt = surge * layer(reach, 900.0, -150.0, vec3(1, 0, 0));
      float energy = surge * layer(9.0, 1800.0, -50.0, vec3(0, 0, 1));
      vec3 pale = mix(vTeam, vec3(dot(vTeam, vec3(0.3, 0.6, 0.1))), 0.4);
      vec3 light = vTeam * (core + 1.2 * core * plasma + 1.6 * energy) + pale * 3.0 * bolt;
      gl_FragColor = vec4(light, min(1.0, 0.8 * core + 0.3 * bolt));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
