import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';

import { dashMovement } from '../src/replay/deadem.ts';
import { DASH } from '../src/replay/types.ts';

export function checkDashTiming() {
  const fields: Record<string, number> = {
    m_GroundDashExecuteTime: 81.265625,
    m_GroundDashCancelExecuteTime: 72.515625,
    m_nLastGroundDashTick: -5201,
  };
  const dash = { getField: (name: string) => fields[name] } as Entity;
  assert.equal(dashMovement(dash, 81.25), 0);
  assert.equal(dashMovement(dash, 81.265625), DASH);
  assert.equal(dashMovement(dash, 81.5625), DASH);
  fields.m_GroundDashCancelExecuteTime = 81.59375;
  assert.equal(dashMovement(dash, 81.59375), 0, 'Shiv cancels into a slide at tick 2140');

  fields.m_GroundDashExecuteTime = 90;
  fields.m_nLastGroundDashTick = -5760;
  assert.equal(dashMovement(dash, 90.65), DASH, 'a full roll can exceed half a second');
  assert.equal(dashMovement(dash, 91), 0, 'stale negative tick');
  fields.m_nLastGroundDashTick = 5776;
  assert.equal(dashMovement(dash, 90.25), 0, 'roll ended without explicit cancellation');
  delete fields.m_nLastGroundDashTick;
  assert.equal(dashMovement(dash, 90.25), DASH);
  assert.equal(dashMovement(dash, 90.5), 0);

  fields.m_flAirDashCastTime = 92.3125;
  fields.m_flAirDashDragStartTime = 48.1875;
  assert.equal(dashMovement(dash, 92.28125), 0);
  assert.equal(dashMovement(dash, 92.3125), DASH, 'Shiv launches at tick 2826');
  assert.equal(dashMovement(dash, 92.8125), DASH);
  assert.equal(dashMovement(dash, 93), 0, 'stale air dash');
  fields.m_flAirDashDragStartTime = 92.828125;
  assert.equal(dashMovement(dash, 92.84375), 0, 'drag started');
  fields.m_flAirDashCastTime = 0;
  assert.equal(dashMovement(dash, 92.84375), 0);
}
