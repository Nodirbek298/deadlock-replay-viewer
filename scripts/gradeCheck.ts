import assert from 'node:assert/strict';

import * as THREE from 'three';

import { asShown, graded } from '../src/viewer/grade.ts';

/** The curve of the game's post_process shader, and that colors for the viewer's own marks come out of it unchanged. */
export function checkGrade() {
  const shown = new THREE.Color();
  for (const [light, value] of [[0.0125, 28], [0.0625, 83], [0.125, 128], [0.25, 182], [0.97, 255], [5, 255]]) {
    const { r } = shown.setScalar(graded(light)).convertLinearToSRGB();
    assert.equal(Math.round(r * 255), value, `light of ${light}`);
  }
  for (const color of ['#d4860b', '#4d75c3', '#ffffff', '#000000']) {
    const { r, g, b } = asShown(color);
    assert.equal('#' + shown.setRGB(graded(r), graded(g), graded(b)).getHexString(), color);
  }
}
