import type { Logic, Part, Vector } from './design';
import type { Bit } from './protocol';

export const isMemoryCell = (type: string) => /^\$mem(rd|wr|init)?(_v2)?$/.test(type);

interface Port {
  cell: number;
  type: string;
  address: Bit[];
  clock?: Bit;
  positive: boolean;
  enable: Bit[];
  data: Bit[];
}
interface WritePort extends Port {
  id: number;
  priority: number;
  overrides: string;
  init: boolean;
}
interface ReadPort extends Port {
  transparent: string;
  collision: string;
  arst?: Bit;
  srst?: Bit;
  ceOverReset: boolean;
  initial: Vector;
  asyncReset: Vector;
  syncReset: Vector;
}
export interface MemoryBank {
  owner: number;
  packed: boolean;
  width: number;
  size: number;
  start: number;
  init: string;
  reads: ReadPort[];
  writes: WritePort[];
}
export interface BankState {
  words: Map<number, Vector>;
  clocks: Vector;
  outputs: Vector[];
  lastWrites: string[];
  initialized: boolean;
}
interface Write {
  address: number;
  data: Vector;
  enable: Vector;
  port: WritePort;
}
export type MemoryEvent = { bank: number; write: Write } | { cell: number; bits: Bit[]; value: Vector };

const integer = (bits: string, fallback = 0) => bits ? parseInt(bits, 2) : fallback;
const flag = (bits: string, i: number, fallback = false) => bits === undefined ? fallback : bits.at(-1 - i) === '1';
export const memoryVector = (bits: string, start: number, width: number) =>
  Array.from({ length: width }, (_, i) => (bits?.at(-1 - start - i) ?? 'x') as Logic);

// The packed and split representations use the same read/write algorithm.
// A split MEMID is local to one instance, even for repeated submodules.
export function memoryBanks(cells: Part[]) {
  const banks: MemoryBank[] = [];
  const byCell = new Map<number, number>();
  const ids = new Map<string, number>();
  cells.forEach((part, cell) => {
    if (!isMemoryCell(part.type)) return;
    const p = part.parameters!;
    const packed = /^\$mem(_v2)?$/.test(part.type);
    const v2 = part.type.endsWith('_v2');
    const width = integer(p.WIDTH);
    const abits = integer(p.ABITS);
    const id = packed ? part.id : part.memory?.id ?? p.MEMID;
    if (!ids.has(id)) {
      ids.set(id, banks.length);
      banks.push({ owner: cell, packed, width: part.memory?.width ?? width,
        size: part.memory?.size ?? integer(p.SIZE, 2 ** abits),
        start: part.memory?.start ?? (integer(p.OFFSET) | 0), init: p.INIT ?? '', reads: [], writes: [] });
    }
    const index = ids.get(id)!;
    byCell.set(cell, index);
    const bank = banks[index];
    const pins = new Map(part.pins.map(pin => [pin.name, pin.bits]));
    const wrCount = integer(p.WR_PORTS);
    const init = part.type.startsWith('$meminit');
    function port(prefix: string, i: number): Port {
      const slice = (key: string, length: number) => pins.get(prefix + key)?.slice(i * length, (i + 1) * length) ?? [];
      const enableWidth = prefix === 'RD_' || part.type.startsWith('$memrd') ? 1 : width;
      return { cell, type: part.type, address: slice('ADDR', abits),
        clock: flag(p[prefix + 'CLK_ENABLE'], i, packed) ? slice('CLK', 1)[0] : undefined,
        positive: flag(p[prefix + 'CLK_POLARITY'], i, packed),
        enable: slice('EN', enableWidth), data: slice('DATA', init ? width * integer(p.WORDS, 1) : width) };
    }
    const mask = (bits: string = '', i: number) => packed
      ? bits.slice(Math.max(0, bits.length - (i + 1) * wrCount), Math.max(0, bits.length - i * wrCount)) : bits;
    const writers = packed ? wrCount : Number(init || part.type.startsWith('$memwr'));
    for (let i = 0; i < writers; i++) {
      const priority = integer(p.PRIORITY, i);
      bank.writes.push({ ...port(packed ? 'WR_' : '', i), init, priority,
        id: packed ? i : integer(p.PORTID, priority),
        overrides: mask(packed ? p.WR_PRIORITY_MASK : p.PRIORITY_MASK, i) });
    }
    const readers = packed ? integer(p.RD_PORTS) : Number(part.type.startsWith('$memrd'));
    for (let i = 0; i < readers; i++) {
      const prefix = packed ? 'RD_' : '';
      bank.reads.push({ ...port(prefix, i),
        transparent: v2 ? mask(p[prefix + 'TRANSPARENCY_MASK'], i) : flag(p[prefix + 'TRANSPARENT'], i) ? '*' : '',
        collision: mask(p[prefix + 'COLLISION_X_MASK'], i), arst: pins.get(prefix + 'ARST')?.[i], srst: pins.get(prefix + 'SRST')?.[i],
        ceOverReset: flag(p[prefix + 'CE_OVER_SRST'], i),
        initial: memoryVector(p[prefix + 'INIT_VALUE'], i * width, width),
        asyncReset: memoryVector(p[prefix + 'ARST_VALUE'], i * width, width),
        syncReset: memoryVector(p[prefix + 'SRST_VALUE'], i * width, width) });
    }
  });
  for (const bank of banks) {
    bank.writes.sort((a, b) => Number(b.init) - Number(a.init) || a.priority - b.priority || a.id - b.id);
  }
  return { banks, byCell };
}

function word(bank: MemoryBank, state: BankState, index: number) {
  return state.words.get(index) ?? memoryVector(bank.init, index * bank.width, bank.width);
}

// Words are immutable across simulation checkpoints.
export function applyWrite(bank: MemoryBank, state: BankState, write: Write) {
  const { address, data, enable } = write;
  if (address < 0 || address >= bank.size) return;
  const prev = word(bank, state, address);
  const next = prev.slice();
  for (let i = 0; i < bank.width; i++) if (enable[i] === '1') next[i] = data[i];
  if (next.every((bit, lane) => bit === prev[lane])) return;
  state.words.set(address, next);
  return next;
}

export function evaluateBank(bank: MemoryBank, state: BankState, read: (bit: Bit) => Logic,
  store: (write: Write) => void, emit: (output: ReadPort, value: Vector) => void) {
  const clocks: Vector = [];
  function active(port: Port) {
    if (port.clock === undefined) return true;
    const previous = state.clocks[clocks.length];
    const current = read(port.clock);
    clocks.push(current);
    return port.positive ? previous === '0' && current === '1' : previous === '1' && current === '0';
  }
  function address(port: Port) {
    const bits = port.address.map(read);
    if (bits.some(b => b !== '0' && b !== '1')) return NaN;
    const value = parseInt(bits.reverse().join('') || '0', 2);
    const relative = value - bank.start;
    return relative >= bank.size && bank.start < 0 ? relative - 2 ** bits.length : relative;
  }
  const writes: Write[] = [];
  let asyncChanged = false;
  for (const [index, port] of bank.writes.entries()) {
    if (!active(port) || (port.init && state.initialized)) continue;
    const first = address(port);
    const mask = port.enable.map(read);
    if (port.clock === undefined && !port.init) {
      const signature = first + ':' + mask.join('') + ':' + port.data.map(read).join('');
      if (state.lastWrites[index] !== signature) asyncChanged = true;
      state.lastWrites[index] = signature;
    }
    if (!Number.isFinite(first)) continue;
    for (let i = 0; i < port.data.length; i += bank.width) {
      const enable = port.init ? (mask.length ? mask.slice() : Array<Logic>(bank.width).fill('1')) : mask.slice(i, i + bank.width);
      if (!enable.includes('1')) continue;
      const write = { port, address: first + i / bank.width, enable, data: port.data.slice(i, i + bank.width).map(read) };
      if (port.init) store(write);
      else writes.push(write);
    }
  }
  // Suppress only the conflicting bits of a lower-priority write.
  for (const write of writes) for (const other of writes) {
    if (other.address !== write.address || !flag(other.port.overrides, write.port.id)) continue;
    for (let i = 0; i < bank.width; i++) if (other.enable[i] === '1') write.enable[i] = '0';
  }
  const reads = bank.reads.map(port => ({ port, enabled: active(port), first: address(port) }));
  function load(port: ReadPort, first: number) {
    const data: Vector = [];
    for (let offset = 0; offset < port.data.length; offset += bank.width) {
      const index = first + offset / bank.width;
      const value = index >= 0 && index < bank.size ? word(bank, state, index) : undefined;
      for (let i = 0; i < bank.width; i++) data.push(value?.[i] ?? 'x');
      if (port.clock === undefined) continue;
      for (const write of writes) {
        if (write.address !== index) continue;
        const collision = flag(port.collision, write.port.id);
        if (!collision && port.transparent !== '*' && !flag(port.transparent, write.port.id)) continue;
        for (let i = 0; i < bank.width; i++) {
          if (write.enable[i] === '1') data[offset + i] = collision ? 'x' : write.data[i];
        }
      }
    }
    return data;
  }
  // Synchronous ports sample before writes, asynchronous ports see the new words.
  // The legacy transparent port reads after the edge even when RD_EN is low.
  const sampled = reads.map(({ port, first, enabled }) =>
    port.clock !== undefined && enabled && (port.transparent === '*' || read(port.enable[0]) === '1')
      ? load(port, first) : undefined);
  // All active ports participate in masking, even a stable, higher-priority
  // async writer. Do not requeue async writes when a delayed write settles.
  for (const write of writes) if (asyncChanged || write.port.clock !== undefined) store(write);
  reads.forEach(({ port, first, enabled }, i) => {
    const previous = state.outputs[i];
    let value = port.clock === undefined ? load(port, first) : sampled[i] ?? previous ?? port.initial;
    if (enabled && port.srst !== undefined && read(port.srst) === '1' &&
        (!port.ceOverReset || read(port.enable[0]) === '1')) value = port.syncReset;
    if (port.arst !== undefined && read(port.arst) === '1') value = port.asyncReset;
    if (!previous || value.some((bit, lane) => bit !== previous[lane])) {
      state.outputs[i] = value;
      emit(port, value);
    }
  });
  state.clocks = clocks;
  state.initialized = true;
}
