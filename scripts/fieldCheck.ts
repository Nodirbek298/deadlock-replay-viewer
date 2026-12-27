import assert from 'node:assert/strict';
import { Entity } from '@deademx/deadlock';

import { field, libraryGetField, side, untilUpdate } from '../src/replay/fastFields.ts';

interface Internals {
  getField(name: string): unknown;
  applyFromExtractor(extractor: { applyTo(entity: unknown): void }): void;
  applyFromBatch(batch: { ids: number[]; values: unknown[] }): void;
}
const prototype = Entity.prototype as unknown as Internals;

export function checkFieldCache() {
  let health = 100;
  let reads = 0;
  const derived = untilUpdate(() => (reads++, health));
  const other = untilUpdate(() => undefined);
  const entity = Object.create(Entity.prototype) as Entity & Internals;
  entity.applyFromBatch({ ids: [], values: [] });
  assert.deepEqual([derived(entity), derived(entity), other(entity), reads], [100, 100, undefined, 1]);
  entity.applyFromExtractor({ applyTo: () => { health = 50; } });
  assert.deepEqual([derived(entity), reads], [50, 2], 'an update drops what was kept');
  const plain = { getField: () => 1 } as unknown as Entity;
  assert.deepEqual([derived(plain), derived(plain), reads], [50, 50, 4], 'nothing is kept without update notices');
  console.log('field cache ok');
}

/** Compares a sample of the field reads made by `run` with the library's own reader. */
export async function compareFieldReads<T>(run: () => Promise<T>) {
  const { getField } = prototype;
  const library = libraryGetField as typeof getField;
  const angles = 'CBodyComponent.m_skeletonInstance.m_angRotation', yaw = side(angles, 1);
  const readers = ['m_iHealth', 'm_CCitadelAbilityComponent.m_vecAbilities', angles].map((name) => [name, field(name)] as const);
  let reads = 0;
  let compared = 0;
  prototype.getField = function (name) {
    const value = getField.call(this, name);
    if (reads++ % 499 === 0) {
      assert.deepEqual(value, library.call(this, name), name);
      const entity = this as unknown as Entity;
      for (const [other, read] of readers) if (entity.class.getFieldAccessor(other)) assert.deepEqual(read(entity), library.call(this, other), other);
      if (entity.class.getFieldAccessor(angles)) assert.equal(yaw(entity), (library.call(this, angles) as ArrayLike<number> | undefined)?.[1]);
      compared++;
    }
    return value;
  };
  try {
    const result = await run();
    assert.ok(compared > 1000);
    return result;
  } finally {
    prototype.getField = getField;
  }
}
