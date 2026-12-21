import { lastAtOrBefore } from './timeline.ts';
import type { Zoom } from './types.ts';

export function zoomAt(zoom: Zoom[] | undefined, tick: number, rate: number) {
  const op = zoom && lastAtOrBefore(zoom, tick);
  if (!op) return 0;
  const elapsed = (tick - op.tick) / rate;
  let t = op.duration > 0 ? Math.min(1, elapsed / op.duration) : 1;
  if (op.spring > 0) t = 1 - Math.exp(-op.spring * elapsed);
  else if (op.bias > 0 && op.bias < 1) t = t ** (Math.log(op.bias) / Math.log(0.5));
  return op.from + (op.to - op.from) * t;
}
