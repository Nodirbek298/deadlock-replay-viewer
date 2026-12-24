import * as THREE from 'three';

/** The energy beam of a cable, drawn over the segments of a LineSegmentsGeometry. Radii are the game's, in Source units. */
export const createBeamMaterial = () => new THREE.ShaderMaterial({
  uniforms: { seconds: { value: 0 }, pixels: { value: 1 } },
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  vertexShader: `
    attribute vec3 instanceStart;
    attribute vec3 instanceEnd;
    attribute vec3 instanceColorStart;
    attribute vec2 instanceAlong;
    uniform float pixels;
    varying vec3 vTeam;
    varying float vAlong;
    varying float vAcross;
    varying float vPixel;
    void main() {
      float end = clamp(position.y, 0.0, 1.0);
      vec3 a = (modelViewMatrix * vec4(instanceStart, 1.0)).xyz;
      vec3 b = (modelViewMatrix * vec4(instanceEnd, 1.0)).xyz;
      vec3 p = mix(a, b, end);
      vPixel = 2.0 * max(-p.z, 1.0) / (projectionMatrix[1][1] * pixels);
      vAcross = position.x * max(22.0, 3.0 * vPixel);
      vAlong = mix(instanceAlong.x, instanceAlong.y, end);
      vTeam = instanceColorStart;
      gl_Position = projectionMatrix * vec4(p + normalize(cross(b - a, a)) * vAcross, 1.0);
    }`,
  fragmentShader: `
    uniform float seconds;
    varying vec3 vTeam;
    varying float vAlong;
    varying float vAcross;
    varying float vPixel;
    float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
    float wave(float x) { return mix(hash(floor(x)), hash(floor(x) + 1.0), fract(x)); }
    void main() {
      float surge = smoothstep(0.55, 0.95, wave(vAlong / 260.0 - seconds * 0.9));
      float center = surge * 10.0 * (2.0 * wave(vAlong / 24.0 + floor(seconds * 12.0) * 17.0) - 1.0);
      float swell = sin(vAlong * 0.012 + seconds * 0.6) + 0.5 * sin(vAlong * 0.04 - seconds * 1.9) + 0.15 * sin(vAlong * 0.12 + seconds * 3.8);
      float radius = max(mix(0.6, 4.0, clamp(0.2 + 0.2 * swell + 0.6 * surge, 0.0, 1.0)), 0.9 * vPixel);
      float away = abs(vAcross - center);
      float rope = 1.0 - smoothstep(radius - vPixel, radius + vPixel, away);
      float glow = 0.16 * (1.0 - smoothstep(5.0, 20.0, abs(vAcross)));
      vec3 hot = mix(vTeam, vec3(1.0, 0.95, 0.75), 0.6 * surge * (1.0 - away / radius));
      gl_FragColor = vec4(mix(vTeam, hot * (1.0 + 0.5 * surge), rope), max(rope, glow));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
