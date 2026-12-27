import { Entity } from '@deademx/deadlock';

interface Meta { id: number; storage: { code: string }; offset: number; present: number; bool: boolean; signed: boolean }
interface Path { fieldPath: { id: number } }
interface Node { descend(index: number): Node }
interface Accessor extends Path {
  _elementIndex: number | null;
  _fieldPathRegistry: { register(node: Node): { id: number } };
  _node: Node;
  field: { model: { code: string } };
}
interface Class {
  layout: { peek(id: number): Meta | null };
  getFieldAccessor(name: string): Accessor | null;
  readers?: Map<string, Reader>;
  /** The readers of `field` and `side`, by the order those were made in. */
  direct?: Reader[];
}
interface Internals {
  _class: Class;
  _state: { float32: Float32Array; int32: Int32Array; presence: Uint8Array };
  _getIsPresent(meta: Meta): boolean;
  _read(meta: Meta): unknown;
  applyFromExtractor(extractor: unknown): void;
  applyFromBatch(batch: unknown): void;
  getField(name: string): unknown;
  /** Counts its updates. */
  version?: number;
  kept?: ({ version: number; value: unknown } | undefined)[];
}
/** A field's place in its class. `meta` stays null until an entity of the class has had the field. */
interface Reader {
  kind: 'plain' | 'list' | 'other';
  id: number;
  meta: Meta | null;
  accessor: Accessor | null;
  items: Reader[];
  /** For the first items of a list, as far as they are known to be unsigned numbers: where to read each and whether it is there. */
  offsets: number[];
  presents: number[];
}

const prototype = Entity.prototype as unknown as Internals;
export const { getField: libraryGetField } = prototype;
const { applyFromExtractor, applyFromBatch } = prototype;

function compile(owner: Class, name: string): Reader {
  const accessor = owner.getFieldAccessor(name), code = accessor?.field.model.code, element = accessor?._elementIndex ?? null;
  const kind = code === 'SCALAR' || (code === 'ARRAY_FIXED' && element !== null) ? 'plain' : code === 'ARRAY_VARIABLE' && element === null ? 'list' : 'other';
  const { id } = accessor === null ? { id: -1 } : element === null ? accessor.fieldPath : accessor._fieldPathRegistry.register(accessor._node.descend(element));
  return { kind, id, meta: null, accessor, items: [], offsets: [], presents: [] };
}

function read(entity: Internals, reader: Reader) {
  const meta = reader.meta ??= entity._class.layout.peek(reader.id);
  return meta !== null && entity._getIsPresent(meta) ? entity._read(meta) : undefined;
}

function readList(entity: Internals, reader: Reader) {
  const count = read(entity, reader);
  if (typeof count !== 'number' || count < 0) return undefined;
  const { items } = reader;
  const { _fieldPathRegistry: registry, _node: node } = reader.accessor!;
  while (items.length < count) {
    const { id } = registry.register(node.descend(items.length));
    items.push({ kind: 'plain', id, meta: null, accessor: null, items: [], offsets: [], presents: [] });
  }
  const list = new Array(count);
  const { offsets, presents } = reader, { int32, presence } = entity._state;
  const known = Math.min(count, offsets.length);
  for (let i = 0; i < known; i++) list[i] = presence[presents[i]] === 1 ? int32[offsets[i]] >>> 0 : undefined;
  for (let i = known; i < count; i++) {
    list[i] = read(entity, items[i]);
    const { meta } = items[i];
    if (i !== offsets.length || meta?.storage.code !== 'INT' || meta.bool || meta.signed) continue;
    offsets.push(meta.offset);
    presents.push(meta.present);
  }
  return list;
}

function readerOf(owner: Class, name: string) {
  const readers = owner.readers ??= new Map();
  let reader = readers.get(name);
  if (!reader) readers.set(name, reader = compile(owner, name));
  return reader;
}

// A match takes over 100 million reads, and the library allocates a closure and a cursor for each.
prototype.getField = function (name) {
  const reader = readerOf(this._class, name);
  if (reader.kind === 'plain') return read(this, reader);
  if (reader.kind === 'list') return readList(this, reader);
  return reader.accessor ? libraryGetField.call(this, name) : undefined;
};

let fields = 0;

/** Reads one field, without the search by name in `getField`. */
export function field<T>(name: string) {
  const index = fields++;
  return (entity: Entity): T | undefined => {
    const own = entity as unknown as Internals;
    // The checks pass plain objects.
    if (!own._class) return own.getField(name) as T | undefined;
    const reader = (own._class.direct ??= [])[index] ??= readerOf(own._class, name);
    return (reader.kind === 'plain' ? read(own, reader) : reader.kind === 'list' ? readList(own, reader) : own.getField(name)) as T | undefined;
  };
}

/** Reads one side of a vector, without an array for the others. */
export function side(name: string, axis: number) {
  const whole = field<ArrayLike<number>>(name);
  const index = fields++;
  return (entity: Entity): number | undefined => {
    const own = entity as unknown as Internals;
    if (!own._class) return whole(entity)?.[axis];
    const reader = (own._class.direct ??= [])[index] ??= readerOf(own._class, name);
    const meta = reader.kind === 'plain' ? reader.meta ??= own._class.layout.peek(reader.id) : null;
    if (!meta || meta.storage.code !== 'VECTOR') return whole(entity)?.[axis];
    return own._state.presence[meta.present] === 1 ? own._state.float32[meta.offset + axis] : undefined;
  };
}

/** Adds both properties at once, since the engine is quicker with entities of one shape. */
function touch(entity: Internals) {
  if (entity.version === undefined) {
    entity.version = 1;
    entity.kept = [];
  } else entity.version++;
}

prototype.applyFromExtractor = function (extractor) {
  touch(this);
  applyFromExtractor.call(this, extractor);
};
prototype.applyFromBatch = function (batch) {
  touch(this);
  applyFromBatch.call(this, batch);
};

let memos = 0;

/** Keeps what `derive` reads from an entity's own fields until the entity's next update. Do not modify the result. */
export function untilUpdate<T>(derive: (entity: Entity) => T) {
  const slot = memos++;
  return (entity: Entity): T => {
    const { version, kept } = entity as unknown as Internals;
    if (version === undefined || !kept) return derive(entity);
    const memo = kept[slot];
    if (memo?.version === version) return memo.value as T;
    const value = derive(entity);
    if (memo) {
      memo.version = version;
      memo.value = value;
    } else kept[slot] = { version, value };
    return value;
  };
}

/** Stays the same until the entity's next update. */
export const revision = (entity: Entity) => (entity as unknown as Internals).version ?? NaN;
