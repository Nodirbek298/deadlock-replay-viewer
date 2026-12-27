/** Ticks between two readings of a figure. */
export const FIGURE_PACE = 4;

// A clip that plays into a pose: its number in the graph, the mask it is laid over the rest with (0 for none), its share and its phase.
export const packLayer = (clip: number, mask: number, weight: number, phase: number) =>
  (clip | mask << 7 | Math.round(weight * 127) << 9 | phase << 16) >>> 0;
export const layerClip = (layer: number) => layer & 127;
export const layerMask = (layer: number) => (layer >>> 7) & 3;
export const layerWeight = (layer: number) => ((layer >>> 9) & 127) / 127;
export const layerPhase = (layer: number) => (layer >>> 16) / 65535;
/** Whether two layers play the same clip on the same bones. */
export const sameLayer = (a: number, b: number) => ((a ^ b) & 511) === 0;
