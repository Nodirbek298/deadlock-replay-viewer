import * as THREE from 'three';

// What the game does to the finished picture, from its postprocessing/basepostprocess_deadlock.vpost.
// Its exposure is 2 ** 0.8992, but heroes, walls and streets in frames of the game all have 0.8 of the light that gives.
const EXPOSURE = 0.8 * 2 ** 0.8992;
const [SHOULDER, LINEAR, ANGLE, TOE, DENOMINATOR, WHITE] = [0.3538, 0.3258, 0.2528, 0.6966, 0.7819, 3.9996];
const VIGNETTE = { strength: -0.5982, radius: 0.4386, roundness: 0.2134, feather: 0.6098 };
// Of the shader that applies it.
const GAIN = 2.8;

/** Brightness of added light whose strength is not from the game's particle files. */
export const SPRITE_LIGHT = 0.56;

const curve = (x: number) => (x * (SHOULDER * x + ANGLE * LINEAR)) / (x * (SHOULDER * x + LINEAR) + TOE * DENOMINATOR);

/** What light in the middle of the picture shows as, both linear. */
export const graded = (light: number) => Math.min(1, curve(Math.min(light * EXPOSURE * GAIN, WHITE)) / curve(WHITE));

/** The light that shows as this color, for what the viewer draws over the game's picture. */
export function asShown(color: THREE.ColorRepresentation) {
  const light = new THREE.Color(color);
  for (const part of ['r', 'g', 'b'] as const) {
    const y = light[part] * curve(WHITE);
    const a = SHOULDER * (1 - y), b = LINEAR * (ANGLE - y);
    light[part] = (Math.sqrt(b * b + 4 * a * y * TOE * DENOMINATOR) - b) / (2 * a * EXPOSURE * GAIN);
  }
  return light;
}

const [inner, outer] = [VIGNETTE.radius, VIGNETTE.radius + 2 * VIGNETTE.feather];
const power = 1 / THREE.MathUtils.lerp(0.125, 0.5, VIGNETTE.roundness);
const f = (x: number) => x.toFixed(6);

export const GRADE = `
  vec3 curve(vec3 x) { return x * (${f(SHOULDER)} * x + ${f(ANGLE * LINEAR)}) / (x * (${f(SHOULDER)} * x + ${f(LINEAR)}) + ${f(TOE * DENOMINATOR)}); }
  vec3 graded(vec3 light, vec2 at) {
    vec2 off = max(abs(2.0 * at - 1.0), 1e-6);
    vec2 near = pow(${f(inner)} * off, vec2(${f(power)})), far = pow(${f(outer)} * off, vec2(${f(power)}));
    float edge = smoothstep(${f(inner * inner)} * pow(near.x + near.y, ${f(-1 / power)}), ${f(outer * outer)} * pow(far.x + far.y, ${f(-1 / power)}), 1.0);
    return min(curve(min(max(light, 0.0) * (1.0 + ${f(VIGNETTE.strength)} * edge) * ${f(EXPOSURE * GAIN)}, ${f(WHITE)})) * ${f(1 / curve(WHITE))}, 1.0);
  }
`;
