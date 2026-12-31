import type { Logic } from './design';

export interface VcdChange {
  time: number;
  value: Logic[];
}

export interface VcdSignal {
  id: string;
  name: string;
  path: string[];
  width: number;
  changes: VcdChange[];
}

export interface VcdData {
  timescalePs: number;
  endTime: number;
  signals: VcdSignal[];
}

function timescalePs(number: string, unit: string) {
  const value = Number(number);
  if (!Number.isFinite(value) || value <= 0) return 1000;
  const factors: Record<string, number> = { s: 1e12, ms: 1e9, us: 1e6, ns: 1e3, ps: 1, fs: 1e-3 };
  return Math.max(1, Math.round(value * (factors[unit.toLowerCase()] ?? 1000)));
}

function logicValue(char: string): Logic {
  const lower = char.toLowerCase();
  if (lower === '0' || lower === '1') return lower;
  if (lower === 'z') return 'z';
  return 'x';
}

export function parseVcd(source: string): VcdData {
  const tokens = source.replaceAll('\r', '').split(/\s+/).filter(Boolean);
  const signals: VcdSignal[] = [];
  const byCode = new Map<string, VcdSignal>();
  const scopes: string[] = [];
  let timescale = 1000;
  let currentTime = 0;
  let endTime = 0;
  let index = 0;

  const pushValue = (code: string, raw: string) => {
    const signal = byCode.get(code);
    if (!signal) return;
    let bits = raw.toLowerCase();
    if (bits.length < signal.width) bits = bits.padStart(signal.width, '0');
    else if (bits.length > signal.width) bits = bits.slice(-signal.width);
    // VCD writes vectors most-significant bit first; internal vectors are LSB first.
    const value = [...bits].reverse().map(logicValue);
    const previous = signal.changes.at(-1);
    if (previous && previous.time === currentTime) previous.value = value;
    else if (!previous || previous.value.join('') !== value.join('')) signal.changes.push({ time: currentTime, value });
  };

  while (index < tokens.length) {
    const token = tokens[index++];
    if (token === '$timescale') {
      const parts: string[] = [];
      while (index < tokens.length && tokens[index] !== '$end') parts.push(tokens[index++]);
      if (tokens[index] === '$end') index++;
      const match = /(\d+(?:\.\d+)?)\s*(s|ms|us|ns|ps|fs)/i.exec(parts.join(' '));
      timescale = match ? timescalePs(match[1], match[2]) : 1000;
      continue;
    }
    if (token === '$scope') {
      index++; // scope type (module, begin, fork, ...)
      const name = tokens[index++] ?? '';
      if (name) scopes.push(name);
      while (index < tokens.length && tokens[index] !== '$end') index++;
      if (tokens[index] === '$end') index++;
      continue;
    }
    if (token === '$upscope') {
      scopes.pop();
      while (index < tokens.length && tokens[index] !== '$end') index++;
      if (tokens[index] === '$end') index++;
      continue;
    }
    if (token === '$var') {
      index++; // variable type
      const width = Math.max(1, Number(tokens[index++]) || 1);
      const code = tokens[index++] ?? '';
      const ref = tokens[index++] ?? '';
      while (index < tokens.length && tokens[index] !== '$end') index++;
      if (tokens[index] === '$end') index++;
      if (!code || byCode.has(code)) continue;
      const signal: VcdSignal = {
        id: code, name: [...scopes, ref].join('.'), path: [...scopes], width, changes: [],
      };
      signals.push(signal);
      byCode.set(code, signal);
      continue;
    }
    if (token === '$end') continue;
    if (token.startsWith('$')) {
      // $dumpvars / $dumpall / $dumpon / $dumpoff contain value changes before $end.
      if (['$dumpvars', '$dumpall', '$dumpon', '$dumpoff'].includes(token)) continue;
      while (index < tokens.length && tokens[index] !== '$end') index++;
      if (tokens[index] === '$end') index++;
      continue;
    }
    if (token.startsWith('#')) {
      const time = Number(token.slice(1));
      if (Number.isFinite(time)) { currentTime = Math.max(0, Math.floor(time)); endTime = Math.max(endTime, currentTime); }
      continue;
    }
    if (token[0] === 'b' || token[0] === 'B') {
      const bits = token.slice(1);
      const code = tokens[index++] ?? '';
      pushValue(code, bits);
      continue;
    }
    if (token[0] === 'r' || token[0] === 'R') {
      index++;
      continue;
    }
    if (/^[01xXzZ]/.test(token) && token.length > 1) {
      pushValue(token.slice(1), token[0]);
    }
  }
  for (const signal of signals) {
    if (!signal.changes.length) signal.changes.push({ time: 0, value: Array.from({ length: signal.width }, () => 'x') });
    else if (signal.changes[0].time > 0) signal.changes.unshift({ time: 0, value: Array.from({ length: signal.width }, () => 'x') });
  }
  return { timescalePs: timescale, endTime: Math.max(1, endTime), signals };
}
