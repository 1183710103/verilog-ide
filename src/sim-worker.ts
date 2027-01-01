import { errorMessage } from './i18n';
import type { Message } from './i18n';
import { Simulation } from './simulation';
import type { Design, Signal, Vector } from './design';
import type { Change, Duration, Timing } from './simulation';

export interface View {
  cursor: number;
  start: number;
  end: number;
  watched: Pick<Signal, 'id' | 'bits'>[];
}
type Mutation =
  | { type: 'deposits'; events: import('./memory').Deposit[] }
  | { type: 'load'; design: Design; timing: Timing }
  | { type: 'edit'; id: string; time: number; value: Vector; duration: Duration }
  | { type: 'delay'; cell: string; delay: number }
  | { type: 'delays'; values: Record<string, number> }
  | { type: 'clock'; id: string; period?: number }
  | { type: 'timing'; timing: Timing; resetInputs: boolean }
  | { type: 'stimulus'; events: { id: string; time: number; value: Vector }[] }
  | { type: 'vcd'; end: number; stepPs: number };
export type Request = { version: number; view: View; mutation?: Mutation };
export interface Frame {
  version: number;
  computed: number;
  cursor: number;
  values: Vector;
  storageChanges?: number[];
  memory?: ReturnType<Simulation['memoryAt']>;
  waves: Record<string, Change<Vector>[]>;
  error?: Message | string;
}
export interface VcdResult {
  type: 'vcd';
  version: number;
  content: string;
  name: string;
}

let simulation: Simulation | undefined;
let latest: Request | undefined;
let running = false;
let lastPost = -Infinity;
let postedVersion = -1;
let postedCursor = false;
const worker = self as unknown as DedicatedWorkerGlobalScope;

function frame(request: Request, error?: Message | string): Frame {
  const { version, view } = request;
  if (!simulation) return { version, cursor: view.cursor, computed: -1, values: [], waves: {}, error };
  const cursor = view.cursor;
  const computed = simulation.computed;
  const values = cursor > computed ? [] : simulation.valuesAt(cursor);
  const waves: Frame['waves'] = {};
  for (const signal of view.watched) {
    if (signal.bits) waves[signal.id] = simulation.wave(signal.bits, view.start, Math.min(computed, view.end));
  }
  return { version, computed, cursor, values, waves, error, storageChanges: simulation.storageChanges(cursor),
    memory: simulation.memoryAt(cursor) };
}

function calculate() {
  running = false;
  const request = latest;
  if (!request || !simulation) return;
  try {
    const target = Math.max(request.view.cursor, request.view.end);
    // Resolve the cursor first so the schematic can respond while the preview fills.
    const limit = Math.min(256, Math.max(1, Math.floor(80_000 / Math.max(1, simulation.design.bitCount))));
    // Coalesce cheap batches rather than waiting for a separate timer per
    // batch. Still yield on a new request's first frame and at the cursor.
    const goal = simulation.computed < request.view.cursor ? request.view.cursor : target;
    const deadline = performance.now() + 8;
    while (simulation.computed < goal) {
      const before = simulation.computed;
      simulation.advance(goal, limit);
      if (simulation.computed === before || postedVersion !== request.version || performance.now() >= deadline) break;
    }
    const cursorReady = simulation.computed >= request.view.cursor;
    if (postedVersion !== request.version || (cursorReady && !postedCursor) || simulation.computed >= target || performance.now() - lastPost > 110) {
      worker.postMessage(frame(request));
      lastPost = performance.now();
      postedVersion = request.version;
      postedCursor = cursorReady;
    }
    if (simulation.computed < target) schedule();
  } catch (error) {
    worker.postMessage(frame(request, errorMessage(error)));
  }
}

function schedule() {
  if (running) return;
  running = true;
  setTimeout(calculate, 0);
}

function vcdCode(index: number) {
  let code = '';
  let value = index + 1;
  while (value > 0) {
    code += String.fromCharCode(33 + ((value - 1) % 94));
    value = Math.floor((value - 1) / 94);
  }
  return code;
}

function buildVcd(simulation: Simulation, end: number, stepPs: number, name: string) {
  const design = simulation.design;
  const signals = design.signals.filter(signal => signal.bits && signal.bits.length);
  const used = new Map<string, number>();
  const entries = signals.map((signal, index) => {
    const base = (signal.name || 'signal').replace(/[^A-Za-z0-9_.$]/g, '_');
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return { signal, code: vcdCode(index), label: count > 1 ? base + '_' + count : base };
  });
  let out = '$version Verilog IDE generated $end\n$timescale 1ps $end\n';
  out += '$scope module ' + (design.root.replace(/[^A-Za-z0-9_$]/g, '_') || 'top') + ' $end\n';
  for (const { signal, code, label } of entries) {
    const width = signal.bits!.length;
    const ref = width > 1 ? `${label} [${width - 1}:0]` : label;
    out += `$var wire ${width} ${code} ${ref} $end\n`;
  }
  out += '$upscope $end\n$enddefinitions $end\n';
  const changes = new Map<number, string[]>();
  for (const { signal, code } of entries) {
    const width = signal.bits!.length;
    for (const item of simulation.wave(signal.bits!, 0, end)) {
      const text = width === 1 ? item.value[0] ?? 'x' : 'b' + [...item.value].reverse().join('');
      const line = width === 1 ? text + code : text + ' ' + code;
      const list = changes.get(item.time) ?? [];
      list.push(line);
      changes.set(item.time, list);
    }
  }
  const zero = changes.get(0) ?? [];
  out += '$dumpvars\n' + zero.map(line => line + '\n').join('') + '$end\n';
  for (const time of [...changes.keys()].filter(time => time > 0).sort((a, b) => a - b)) {
    out += '#' + (time * stepPs) + '\n' + changes.get(time)!.map(line => line + '\n').join('');
  }
  out += '#' + (end * stepPs) + '\n';
  return out;
}

function exportVcd(request: Request, end: number, stepPs: number) {
  if (!simulation) {
    worker.postMessage({ type: 'vcd', version: request.version, content: '', name: '' } satisfies VcdResult);
    return;
  }
  const limit = Math.min(256, Math.max(1, Math.floor(80_000 / Math.max(1, simulation.design.bitCount))));
  while (simulation.computed < end) {
    const before = simulation.computed;
    simulation.advance(end, limit);
    if (simulation.computed === before) break;
  }
  const name = ((simulation.design.root || 'waveform').replace(/[^A-Za-z0-9_.-]/g, '_') || 'waveform') + '.vcd';
  worker.postMessage({ type: 'vcd', version: request.version, content: buildVcd(simulation, end, stepPs, name), name } satisfies VcdResult);
}

worker.onmessage = ({ data }: MessageEvent<Request>) => {
  latest = data;
  const command = data.mutation;
  try {
    if (command?.type === 'vcd') { exportVcd(data, command.end, command.stepPs); return; }
    switch (command?.type) {
      case 'load': {
        const previous = simulation;
        simulation = undefined;
        simulation = new Simulation(command.design, command.timing);
        if (previous?.design.root === command.design.root) simulation.reuseInputs(previous);
        break;
      }
      case 'deposits': simulation?.replaceDeposits(command.events); break;
      case 'edit': simulation?.edit(command.id, command.time, command.value, command.duration); break;
      case 'delay': simulation?.setDelay(command.cell, command.delay); break;
      case 'delays': simulation?.setDelays(command.values); break;
      case 'clock': simulation?.setClock(command.id, command.period); break;
      case 'timing': simulation?.setTiming(command.timing, command.resetInputs); break;
      case 'stimulus': for (const event of command.events) simulation?.edit(event.id, event.time, event.value, 'end'); break;
    }
    schedule();
  } catch (error) {
    worker.postMessage(frame(data, errorMessage(error)));
  }
};
