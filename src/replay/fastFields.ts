import { Entity } from '@deademx/deadlock';

interface Meta { id: number }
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
}
interface Internals {
  _class: Class;
  _getIsPresent(meta: Meta): boolean;
  _read(meta: Meta): unknown;
  applyFromExtractor(extractor: unknown): void;
  applyFromBatch(batch: unknown): void;
  getField(name: string): unknown;
  cached?: unknown[];
}
/** A field's place in its class. `meta` stays null until an entity of the class has had the field. */
interface Reader { kind: 'plain' | 'list' | 'other'; id: number; meta: Meta | null; accessor: Accessor | null; items: Reader[] }

const prototype = Entity.prototype as unknown as Internals;
export const { getField: libraryGetField } = prototype;
const { applyFromExtractor, applyFromBatch } = prototype;

function compile(owner: Class, name: string): Reader {
  const accessor = owner.getFieldAccessor(name);
  const code = accessor?._elementIndex === null ? accessor.field.model.code : '';
  const kind = code === 'SCALAR' ? 'plain' : code === 'ARRAY_VARIABLE' ? 'list' : 'other';
  return { kind, id: accessor?.fieldPath.id ?? -1, meta: null, accessor, items: [] };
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
    items.push({ kind: 'plain', id, meta: null, accessor: null, items: [] });
  }
  const list = new Array(count);
  for (let i = 0; i < count; i++) list[i] = read(entity, items[i]);
  return list;
}

// A match takes over 100 million reads, and the library allocates a closure and a cursor for each.
prototype.getField = function (name) {
  const readers = this._class.readers ??= new Map();
  let reader = readers.get(name);
  if (!reader) readers.set(name, reader = compile(this._class, name));
  if (reader.kind === 'plain') return read(this, reader);
  if (reader.kind === 'list') return readList(this, reader);
  return reader.accessor ? libraryGetField.call(this, name) : undefined;
};

prototype.applyFromExtractor = function (extractor) {
  if (this.cached?.length !== 0) this.cached = [];
  applyFromExtractor.call(this, extractor);
};
prototype.applyFromBatch = function (batch) {
  this.cached = [];
  applyFromBatch.call(this, batch);
};

let memos = 0;

/** Keeps what `derive` reads from an entity's own fields until the entity's next update. Do not modify the result. */
export function untilUpdate<T>(derive: (entity: Entity) => T) {
  const slot = memos++;
  return (entity: Entity): T => {
    const { cached } = entity as unknown as Internals;
    if (!cached) return derive(entity);
    const kept = (cached[slot] ??= { value: derive(entity) }) as { value: T };
    return kept.value;
  };
}
