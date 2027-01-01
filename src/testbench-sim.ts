import type { Logic, Vector } from './design';

export interface DutPort {
  name: string;
  direction: 'input' | 'output' | 'inout';
  width: number;
}

export interface StimulusEvent {
  port: string;
  timePs: number;
  value: Vector;
}

export interface ClockStimulus {
  port: string;
  periodPs: number;
  halfPeriodPs: number;
  initial: Vector;
}

export interface TestbenchPlan {
  events: StimulusEvent[];
  clocks: ClockStimulus[];
  finishTimePs?: number;
  maxTimePs: number;
}

const timeUnits: Record<string, number> = { s: 1e12, ms: 1e9, us: 1e6, ns: 1e3, ps: 1, fs: 1e-3 };

function stripCommentsAndStrings(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"/g, match =>
    /[\r\n]/.test(match) ? match.replace(/[^\r\n]/g, ' ') : ' ');
}

export function parseVerilogValue(raw: string, width: number): Vector | undefined {
  let text = raw.trim().replaceAll('_', '').replace(/\s+/g, '');
  if (!text || width < 1) return undefined;
  if (/^'[01xz]$/i.test(text)) return Array.from({ length: width }, () => text[1].toLowerCase() as Logic);
  const sized = /^(?:\d+)?'s?([bodh])([0-9a-fxz]+)$/i.exec(text);
  let bits = '';
  if (sized) {
    const base = sized[1].toLowerCase();
    const digits = sized[2].toLowerCase();
    if (base === 'b') bits = [...digits].map(char => /[01xz]/.test(char) ? char : 'x').join('');
    else if (base === 'h' || base === 'o') {
      const size = base === 'h' ? 4 : 3;
      bits = [...digits].map(char => {
        if (char === 'x' || char === 'z') return char.repeat(size);
        const value = parseInt(char, base === 'h' ? 16 : 8);
        return Number.isFinite(value) ? value.toString(2).padStart(size, '0') : 'x'.repeat(size);
      }).join('');
    } else {
      try { bits = BigInt(digits.replace(/^0+(?=\d)/, '')).toString(2); } catch { return undefined; }
    }
  } else if (/^[01xz]+$/i.test(text)) bits = text.toLowerCase();
  else if (/^(?:0x)?[0-9a-f]+$/.test(text.toLowerCase())) {
    try { bits = BigInt(text.toLowerCase().replace(/^0x/, '')).toString(2); } catch { return undefined; }
  } else return undefined;
  bits = bits.padStart(width, '0');
  if (bits.length > width) bits = bits.slice(-width);
  return [...bits].reverse().map(char => char === 'z' ? 'z' : char === 'x' ? 'x' : char === '1' ? '1' : '0');
}

function parseTimescale(text: string) {
  const match = /`timescale\s+(\d+(?:\.\d+)?)\s*(s|ms|us|ns|ps|fs)/i.exec(text);
  return match ? Number(match[1]) * timeUnits[match[2].toLowerCase()] : 1000;
}

function parseParameters(text: string) {
  const params = new Map<string, number>();
  for (const match of text.matchAll(/\b(?:parameter|localparam)\s+(?:integer\s+|int\s+)?([A-Za-z_]\w*)\s*=\s*([^,;)\n]+)/g)) {
    let value = match[2].trim();
    const literal = /^(\d+)\s*'([bodh])([0-9a-f]+)$/i.exec(value);
    if (literal) {
      const base = literal[2].toLowerCase();
      value = String(parseInt(literal[3], base === 'b' ? 2 : base === 'o' ? 8 : base === 'h' ? 16 : 10));
    }
    if (/^[-+*/%()\d.\s]+$/.test(value) || /^\d+(?:\.\d+)?$/.test(value)) {
      try {
        const result = evalNumber(value, params);
        if (Number.isFinite(result)) params.set(match[1], result);
      } catch { /* Ignore non-numeric parameters. */ }
    }
  }
  return params;
}

function evalNumber(expression: string, params: ReadonlyMap<string, number | string>): number {
  const tokens = expression.match(/\d+(?:\.\d+)?|[A-Za-z_]\w*|[()+\-*/%]/g) ?? [];
  let index = 0;
  const primary = (): number => {
    const token = tokens[index++];
    if (token === '(') {
      const value = sum();
      if (tokens[index] === ')') index++;
      return value;
    }
    if (token === undefined) throw new Error('missing expression');
    if (/^\d/.test(token)) return Number(token);
    if (params.has(token)) {
      const value = params.get(token)!;
      if (typeof value === 'number') return value;
      try { return evalNumber(value, params); } catch { return Number(value); }
    }
    throw new Error('unknown parameter');
  };
  const product = (): number => {
    let value = primary();
    while (tokens[index] === '*' || tokens[index] === '/' || tokens[index] === '%') {
      const operator = tokens[index++];
      const right = primary();
      value = operator === '*' ? value * right : operator === '/' ? value / right : value % right;
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++];
      const right = product();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };
  const result = sum();
  if (index !== tokens.length) throw new Error('unsupported expression');
  return result;
}

function parseDelay(expression: string, unitPs: number, params: Map<string, number>) {
  const text = expression.trim().replace(/^\(|\)$/g, '');
  try { return evalNumber(text, params) * unitPs; }
  catch { return 0; }
}

function topLevelParts(text: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function matchingParen(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function dutConnections(text: string, dutTop: string, ports: DutPort[]) {
  const escaped = dutTop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\b${escaped}\\s*(?:#\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*)?(?:\\\\\\S+|[A-Za-z_]\\w*)\\s*\\(`, 'g');
  const match = pattern.exec(text);
  if (!match) return new Map<string, { signal?: string; literal?: string }>();
  const open = text.indexOf('(', match.index + match[0].length - 1);
  const close = matchingParen(text, open);
  if (close < 0) return new Map();
  const content = text.slice(open + 1, close);
  const bindings = new Map<string, { signal?: string; literal?: string }>();
  const named = /\.(\w+)\s*\(([^()]*)\)/g;
  let found = 0;
  for (const connection of content.matchAll(named)) {
    found++;
    const expression = connection[2].trim();
    if (/^[A-Za-z_]\w*$/.test(expression)) bindings.set(connection[1], { signal: expression });
    else bindings.set(connection[1], { literal: expression });
  }
  if (!found) {
    topLevelParts(content).forEach((raw, index) => {
      const port = ports[index];
      if (!port) return;
      const expression = raw.trim();
      if (/^[A-Za-z_]\w*$/.test(expression)) bindings.set(port.name, { signal: expression });
      else bindings.set(port.name, { literal: expression });
    });
  }
  return bindings;
}

function initialBlocks(text: string) {
  const blocks: string[] = [];
  const pattern = /\binitial\b/g;
  for (const match of text.matchAll(pattern)) {
    let index = match.index! + match[0].length;
    while (index < text.length && /\s/.test(text[index])) index++;
    if (text.startsWith('begin', index) && !/[A-Za-z0-9_$]/.test(text[index + 5] ?? '')) {
      const beginToken = /\b(begin|end)\b/g;
      beginToken.lastIndex = index;
      let depth = 0;
      let token: RegExpExecArray | null;
      let end = index;
      while ((token = beginToken.exec(text))) {
        if (token[1] === 'begin') depth++;
        else {
          depth--;
          if (depth === 0) { end = token.index + token[0].length; break; }
        }
      }
      blocks.push(text.slice(index + 5, Math.max(index + 5, end - 3)));
    } else {
      const end = text.indexOf(';', index);
      if (end >= 0) blocks.push(text.slice(index, end));
    }
  }
  return blocks;
}

interface TaskDef {
  inputs: string[];
  body: string;
}

function extractTasks(text: string) {
  const tasks = new Map<string, TaskDef>();
  for (const match of text.matchAll(/\btask\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)\s*;([\s\S]*?)\bendtask\b/g)) {
    const body = match[2];
    const inputs: string[] = [];
    for (const declaration of body.matchAll(/\binput\b([^;]*);/g)) {
      const words = declaration[1].replace(/\[[^\]]*\]/g, ' ').match(/[A-Za-z_][\w$]*/g) ?? [];
      const name = words.filter(word => !['input', 'wire', 'reg', 'logic', 'bit', 'signed', 'unsigned', 'integer', 'int'].includes(word)).at(-1);
      if (name) inputs.push(name);
    }
    tasks.set(match[1], { inputs, body });
  }
  return tasks;
}

interface InterpreterState {
  timePs: number;
  unitPs: number;
  params: Map<string, number>;
  clockEdges: Map<string, { halfPeriodPs: number }>;
  tasks: Map<string, TaskDef>;
  trackedSignals: Set<string>;
  declared: Map<string, string>;
  events: { signal: string; timePs: number; valueText: string }[];
  finishTimePs?: number;
}

type Scalar = string | number;

function numericValue(value: Scalar | undefined, state: InterpreterState): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value;
  if (/^-?\d+(?:\.\d+)?$/.test(value.trim())) return Number(value.trim());
  const bits = parseVerilogValue(value, 128);
  if (!bits) return undefined;
  if (bits.some(bit => bit !== '0' && bit !== '1')) return undefined;
  let result = 0n;
  for (let i = bits.length - 1; i >= 0; i--) result = result * 2n + (bits[i] === '1' ? 1n : 0n);
  return Number(result);
}

function conditionTrue(expression: string, env: Map<string, Scalar>, state: InterpreterState): boolean {
  let text = expression.trim();
  while (text.startsWith('(') && text.endsWith(')') && matchingParen(text, 0) === text.length - 1) text = text.slice(1, -1).trim();
  const splitTop = (operators: string[]) => {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        for (const operator of operators) {
          if (text.startsWith(operator, i) && !(operator.length === 1 && (text[i - 1] === operator || text[i + 1] === operator))) {
            return [text.slice(0, i), operator, text.slice(i + operator.length)] as const;
          }
        }
      }
    }
    return undefined;
  };
  const or = splitTop(['||']);
  if (or) return conditionTrue(or[0], env, state) || conditionTrue(or[2], env, state);
  const and = splitTop(['&&']);
  if (and) {
    const left = conditionTrue(and[0], env, state);
    if (!left) return false;
    return conditionTrue(and[2], env, state);
  }
  const compare = (() => {
    for (const operator of ['===', '!==', '==', '!=', '<=', '>=', '<', '>']) {
      const found = splitTop([operator]);
      if (found) return found;
    }
    return undefined;
  })();
  if (compare) {
    const left = compareValue(compare[0], env, state);
    const right = compareValue(compare[2], env, state);
    if (left === undefined || right === undefined) return true;
    switch (compare[1]) {
      case '===': case '==': return left === right;
      case '!==': case '!=': return left !== right;
      case '<=': return left <= right;
      case '>=': return left >= right;
      case '<': return left < right;
      case '>': return left > right;
    }
  }
  const value = compareValue(text, env, state);
  return value === undefined ? true : value !== 0;
}

function compareValue(expression: string, env: Map<string, Scalar>, state: InterpreterState) {
  const text = expression.trim();
  if (env.has(text)) return numericValue(env.get(text), state);
  if (state.params.has(text)) return state.params.get(text);
  try {
    const combined = new Map<string, Scalar>(state.params);
    for (const [key, value] of env) {
      if (typeof value === 'number' || /^-?\d+(?:\.\d+)?$/.test(value.trim())) combined.set(key, numericValue(value, state)!);
    }
    return evalNumber(text, combined);
  } catch { return undefined; }
}

function splitArguments(text: string) {
  return topLevelParts(text).map(part => part.trim()).filter(Boolean);
}

function runInterpreted(body: string, state: InterpreterState, env: Map<string, Scalar>) {
  let index = 0;
  const skipSpace = () => { while (index < body.length && /\s/.test(body[index])) index++; };
  const atWord = (pattern: RegExp) => {
    const match = pattern.exec(body.slice(index));
    return match && match.index === 0 ? match : null;
  };
  const skipStatement = () => {
    skipSpace();
    if (atWord(/\b(?:if|for|while|repeat)\b/)) {
      const keyword = /^(if|for|while|repeat)/.exec(body.slice(index))![1];
      index += keyword.length;
      skipSpace();
      if (body[index] === '(') readParen();
      skipStatement();
      if (keyword === 'if') {
        skipSpace();
        if (atWord(/\belse\b/)) {
          index += 4;
          skipStatement();
        }
      }
      return;
    }
    if (atWord(/\b(?:case|casez|casex)\b/)) {
      const keyword = /^(case|casez|casex)/.exec(body.slice(index))![1];
      index += keyword.length;
      skipSpace();
      if (body[index] === '(') readParen();
      const re = /\b(case|casez|casex|endcase)\b/g;
      re.lastIndex = index;
      let depth = 1;
      let match: RegExpExecArray | null;
      while ((match = re.exec(body))) {
        if (match[1] === 'endcase') depth--;
        else depth++;
        if (depth === 0) { index = match.index + match[0].length; return; }
      }
      index = body.length;
      return;
    }
    if (body.startsWith('begin', index) && !/[A-Za-z0-9_$]/.test(body[index + 5] ?? '')) {
      index += 5;
      const re = /\b(begin|end)\b/g;
      re.lastIndex = index;
      let depth = 1;
      let match: RegExpExecArray | null;
      while ((match = re.exec(body))) {
        if (match[1] === 'begin') depth++;
        else if (--depth === 0) { index = match.index + match[0].length; return; }
      }
      index = body.length;
      return;
    }
    let depth = 0;
    while (index < body.length) {
      const char = body[index++];
      if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
      else if (char === ';' && depth === 0) return;
    }
  };
  const statementText = () => {
    skipSpace();
    const start = index;
    skipStatement();
    return body.slice(start, index);
  };
  const readParen = () => {
    skipSpace();
    if (body[index] !== '(') return '';
    const close = matchingParen(body, index);
    if (close < 0) { const value = body.slice(index + 1); index = body.length; return value; }
    const value = body.slice(index + 1, close);
    index = close + 1;
    return value;
  };
  const delayValue = (expression: string) => {
    try {
      const combined = new Map<string, Scalar>(state.params);
      for (const [key, value] of env) if (typeof value === 'number' || /^-?\d+(?:\.\d+)?$/.test(value.trim())) combined.set(key, numericValue(value, state)!);
      return evalNumber(expression.trim().replace(/^\(|\)$/g, ''), combined) * state.unitPs;
    } catch { return 0; }
  };
  const assign = (signal: string, expression: string) => {
    let value: Scalar | undefined;
    const trimmed = expression.trim();
    if (env.has(trimmed)) value = env.get(trimmed);
    else if (/^[A-Za-z_]\w*$/.test(trimmed) && state.params.has(trimmed)) value = state.params.get(trimmed);
    else if (/^[A-Za-z_][\w$]*\s*'?[bodh]?[0-9a-fxz_]+$/i.test(trimmed) || /^\d+'?[bodhs]?[bodh]?[0-9a-fxz_]+$/i.test(trimmed) || /^'[01xz]$/i.test(trimmed)) value = trimmed;
    else {
      try {
        const combined = new Map<string, Scalar>(state.params);
        for (const [key, item] of env) if (typeof item === 'number' || /^-?\d+(?:\.\d+)?$/.test(item.trim())) combined.set(key, numericValue(item, state)!);
        value = evalNumber(trimmed, combined);
      } catch { value = undefined; }
    }
    if (value === undefined) return;
    env.set(signal, value);
    if (state.trackedSignals.has(signal)) {
      const text = typeof value === 'number' ? String(value) : value;
      state.events.push({ signal, timePs: Math.max(0, state.timePs), valueText: text });
    }
  };
  const nextEdge = (kind: 'posedge' | 'negedge', signal: string) => {
    const clock = state.clockEdges.get(signal);
    if (!clock) return;
    const period = clock.halfPeriodPs * 2;
    if (kind === 'posedge') {
      let edge = clock.halfPeriodPs;
      if (edge <= state.timePs) edge += Math.ceil((state.timePs - edge + 1) / period) * period;
      state.timePs = edge;
    } else {
      let edge = period;
      if (edge <= state.timePs) edge += Math.ceil((state.timePs - edge + 1) / period) * period;
      state.timePs = edge;
    }
  };
  const parse = (stopAtEnd = false, depthLimit = 0) => {
    if (depthLimit > 40) return;
    while (index < body.length) {
      skipSpace();
      if (index >= body.length) break;
      if (body[index] === ';') { index++; continue; }
      if (atWord(/\bbegin\b/)) { index += 5; parse(true, depthLimit + 1); continue; }
      if (atWord(/\bend\b/)) { index += 3; if (stopAtEnd) return; continue; }
      if (atWord(/\bforever\b/)) { index += 7; skipStatement(); continue; }
      if (body[index] === '#') {
        index++;
        skipSpace();
        let expression = '';
        if (body[index] === '(') expression = readParen();
        else {
          const match = /^(?:[A-Za-z_]\w*|\d+(?:\.\d+)?)/.exec(body.slice(index));
          if (match) { expression = match[0]; index += match[0].length; }
        }
        state.timePs += Math.max(0, delayValue(expression));
        skipSpace();
        if (body[index] === ';') index++;
        continue;
      }
      if (body[index] === '@') {
        index++;
        skipSpace();
        if (body[index] === '*') { index++; continue; }
        if (body[index] === '(') {
          const content = readParen();
          const edge = /^(posedge|negedge)\s+([A-Za-z_]\w*)/.exec(content.trim());
          if (edge) nextEdge(edge[1] as 'posedge' | 'negedge', edge[2]);
        }
        skipSpace();
        if (body[index] === ';') index++;
        continue;
      }
      if (atWord(/\brepeat\b/)) {
        index += 6;
        skipSpace();
        const countText = readParen();
        const count = Math.max(0, Math.min(1000, numericValue(delayCount(countText), state) ?? 1));
        const statement = statementText();
        for (let i = 0; i < count; i++) {
          const saved = body;
          // Re-run the repeated statement in a nested interpreter on the same state/env.
          const nested = { index: 0 };
          runStatement(statement, state, env, statement.slice(0, statement.length));
        }
        continue;
      }
      if (atWord(/\bwhile\b/)) {
        index += 5;
        const condition = readParen();
        const statement = statementText();
        let guard = 0;
        while (guard++ < 512 && conditionTrue(condition, env, state)) {
          runStatement(statement, state, env);
        }
        continue;
      }
      if (atWord(/\b(?:if|for|case|casez|casex)\b/)) {
        const keyword = /^(if|for|case|casez|casex)/.exec(body.slice(index))![1];
        index += keyword.length;
        skipSpace();
        if (body[index] === '(') { readParen(); }
        skipStatement();
        skipSpace();
        if (atWord(/\belse\b/)) { index += 4; skipStatement(); }
        continue;
      }
      if (body.startsWith('$finish', index) || body.startsWith('$stop', index)) {
        state.finishTimePs = state.finishTimePs === undefined ? state.timePs : Math.min(state.finishTimePs, state.timePs);
        skipStatement();
        continue;
      }
      const taskCall = /^([A-Za-z_]\w*)\s*\(/.exec(body.slice(index));
      if (taskCall && state.tasks.has(taskCall[1])) {
        const task = state.tasks.get(taskCall[1])!;
        index += taskCall[1].length;
        const argumentsText = readParen();
        const args = splitArguments(argumentsText);
        const values = args.map(arg => {
          const trimmed = arg.trim();
          if (env.has(trimmed)) return env.get(trimmed)!;
          if (/^\d+'?[bodh]?[0-9a-fxz_]+$/i.test(trimmed) || /^'[01xz]$/i.test(trimmed)) return trimmed;
          try {
            const combined = new Map<string, Scalar>(state.params);
            for (const [key, value] of env) if (typeof value === 'number' || /^-?\d+(?:\.\d+)?$/.test(value.trim())) combined.set(key, numericValue(value, state)!);
            return evalNumber(trimmed, combined);
          } catch { return trimmed; }
        });
        task.inputs.forEach((name, argIndex) => { if (values[argIndex] !== undefined) env.set(name, values[argIndex]); });
        skipSpace();
        if (body[index] === ';') index++;
        runInterpreted(task.body, state, env);
        continue;
      }
      const start = index;
      skipStatement();
      const statement = body.slice(start, index).trim().replace(/;$/, '').trim();
      const assignment = /^([A-Za-z_]\w*)\s*(?:<=|=)\s*(.+)$/s.exec(statement);
      if (assignment) assign(assignment[1], assignment[2].trim());
    }
  };
  const delayCount = (expression: string): Scalar => {
    try {
      const combined = new Map<string, Scalar>(state.params);
      for (const [key, value] of env) if (typeof value === 'number' || /^-?\d+(?:\.\d+)?$/.test(value.trim())) combined.set(key, numericValue(value, state)!);
      return evalNumber(expression.trim(), combined);
    } catch { return 1; }
  };
  const runStatement = (statement: string, state: InterpreterState, env: Map<string, Scalar>, _whole?: string) => {
    runInterpreted(statement, state, env);
  };
  parse(false, 0);
}

export type SignalBinding = { signal?: string; literal?: string };
export type TestbenchBindings = Map<string, SignalBinding>;

/** Returns how each DUT port is connected inside the testbench. */
export function parseTestbenchBindings(source: string, dutTop: string, ports: DutPort[]): TestbenchBindings {
  return dutConnections(stripCommentsAndStrings(source), dutTop, ports);
}

interface VcdTimeline {
  width: number;
  changes: { timePs: number; bits: string }[];
}

interface ParsedVcd {
  timescalePs: number;
  maxTimePs: number;
  signals: Map<string, VcdTimeline>;
}

function parseVcdTimeScale(text: string) {
  const match = /(\d+(?:\.\d+)?)\s*(s|ms|us|ns|ps|fs)/i.exec(text);
  return match ? Number(match[1]) * timeUnits[match[2].toLowerCase()] : 1;
}

function vcdBits(raw: string, width: number) {
  let bits = raw.toLowerCase().replace(/[^01xz]/g, '0');
  if (bits.length > width) bits = bits.slice(-width);
  return bits.padStart(width, '0');
}

function parseVcd(text: string, scopeName?: string): ParsedVcd {
  const headerMatch = /\$enddefinitions[^\n]*\n?/.exec(text);
  const header = text.slice(0, headerMatch?.index ?? Math.min(text.length, 65536));
  const body = headerMatch ? text.slice(headerMatch.index + headerMatch[0].length) : '';
  const timescaleMatch = /\$timescale\s+([\s\S]*?)\s*\$end/.exec(header);
  const timescalePs = timescaleMatch ? parseVcdTimeScale(timescaleMatch[1]) : 1;
  const variables: { name: string; width: number; id: string; scope: string }[] = [];
  const scopes: string[] = [];
  for (const line of header.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('$scope')) {
      const match = /^\$scope\s+\S+\s+(\S+)/.exec(trimmed);
      scopes.push(match?.[1] ?? '');
    } else if (trimmed.startsWith('$upscope')) {
      scopes.pop();
    } else if (trimmed.startsWith('$var')) {
      const match = /^\$var\s+\S+\s+(\d+)\s+(\S+)\s+(\S+)/.exec(trimmed);
      if (match) variables.push({ width: Number(match[1]), id: match[2], name: match[3], scope: scopes.join('.') });
    }
  }
  const selected = scopeName ? variables.filter(item => !item.scope || item.scope === scopeName || item.scope.endsWith('.' + scopeName)) : variables;
  const vars = selected.length ? selected : variables;
  const byId = new Map<string, typeof vars>();
  const signals = new Map<string, VcdTimeline>();
  for (const variable of vars) {
    const list = byId.get(variable.id) ?? [];
    list.push(variable);
    byId.set(variable.id, list);
    if (!signals.has(variable.name)) signals.set(variable.name, { width: variable.width, changes: [] });
  }
  let timePs = 0;
  let maxTimePs = 0;
  const record = (raw: string, id: string) => {
    const entries = byId.get(id);
    if (!entries) return;
    const bits = raw.toLowerCase();
    for (const variable of entries) {
      const timeline = signals.get(variable.name);
      if (!timeline) continue;
      const normalized = vcdBits(bits, timeline.width);
      const last = timeline.changes[timeline.changes.length - 1];
      if (last && last.timePs === timePs) {
        last.bits = normalized;
      } else if (!last || last.bits !== normalized) {
        timeline.changes.push({ timePs, bits: normalized });
      }
    }
  };
  const tokens = body.match(/#\d+|\$[A-Za-z_]+|[bB][01xzXZ]+|[01xzXZ]\S+|\S+/g) ?? [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.startsWith('#')) {
      timePs = Math.round(Number(token.slice(1)) * timescalePs);
      maxTimePs = Math.max(maxTimePs, timePs);
      continue;
    }
    if (token.startsWith('$')) {
      if (token === '$comment') {
        while (++index < tokens.length && tokens[index] !== '$end') { /* Skip comment text. */ }
      }
      continue;
    }
    if (/^[bB][01xzXZ]+$/.test(token)) {
      const id = tokens[++index];
      if (id) record(token.slice(1), id);
      continue;
    }
    if (/^[01xzXZ]\S+$/.test(token)) record(token[0], token.slice(1));
  }
  return { timescalePs, maxTimePs, signals };
}

function clockHalfPeriodFromTimeline(timeline: VcdTimeline, width: number) {
  if (width !== 1) return undefined;
  const changes = timeline.changes.filter(change => /^[01]$/.test(change.bits));
  if (changes.length < 5 || changes.length !== timeline.changes.length) return undefined;
  for (let index = 1; index < changes.length; index++) if (changes[index].bits === changes[index - 1].bits) return undefined;
  const transitions = changes.filter(change => change.timePs > 0);
  if (transitions.length < 4) return undefined;
  const half = transitions[1].timePs - transitions[0].timePs;
  if (half <= 0) return undefined;
  for (let index = 2; index < transitions.length; index++) {
    if (transitions[index].timePs - transitions[index - 1].timePs !== half) return undefined;
  }
  return half;
}

/** Convert a VCD capture of a testbench into stimulus events for the DUT inputs. */
export function parseTestbenchVcd(
  vcd: string,
  bindings: TestbenchBindings,
  ports: DutPort[],
  options: { finishTimePs?: number; scope?: string; staticPlan?: TestbenchPlan } = {},
): TestbenchPlan | undefined {
  const parsed = parseVcd(vcd, options.scope);
  if (!parsed.signals.size) return undefined;
  const clocks: ClockStimulus[] = [];
  const clockPorts = new Set<string>();
  const staticClocks = new Map((options.staticPlan?.clocks ?? []).map(clock => [clock.port, clock]));
  for (const port of ports) {
    if (port.direction !== 'input') continue;
    const binding = bindings.get(port.name);
    const timeline = binding?.signal ? parsed.signals.get(binding.signal) : undefined;
    const staticClock = staticClocks.get(port.name);
    const halfFromVcd = timeline ? clockHalfPeriodFromTimeline(timeline, port.width) : undefined;
    const half = halfFromVcd ?? (staticClock ? staticClock.halfPeriodPs : undefined);
    if (!half || half <= 0) continue;
    let initial = staticClock?.initial;
    const first = timeline?.changes[0];
    if (first) {
      const bits = parseVcdBitsForPort(first.bits, port.width);
      if (bits) initial = bits;
    }
    clocks.push({
      port: port.name,
      periodPs: half * 2,
      halfPeriodPs: half,
      initial: initial ?? Array.from({ length: port.width }, () => '0' as Logic),
    });
    clockPorts.add(port.name);
  }
  const events: StimulusEvent[] = [];
  for (const port of ports) {
    if (port.direction !== 'input' || clockPorts.has(port.name)) continue;
    const binding = bindings.get(port.name);
    if (!binding) continue;
    if (binding.literal !== undefined) {
      const value = parseVerilogValue(binding.literal, port.width);
      if (value) events.push({ port: port.name, timePs: 0, value });
      continue;
    }
    const timeline = binding.signal ? parsed.signals.get(binding.signal) : undefined;
    if (!timeline) continue;
    for (const change of timeline.changes) {
      const value = parseVcdBitsForPort(change.bits, port.width);
      if (value) events.push({ port: port.name, timePs: change.timePs, value });
    }
  }
  const finishTimePs = options.finishTimePs ?? (parsed.maxTimePs > 0 ? parsed.maxTimePs : undefined);
  const maxTimePs = Math.max(events.reduce((max, event) => Math.max(max, event.timePs), 0), finishTimePs ?? 0);
  if (!events.length && !clocks.length && finishTimePs === undefined) return undefined;
  const unique = new Map<string, StimulusEvent>();
  for (const event of events.sort((a, b) => a.timePs - b.timePs)) unique.set(`${event.port}@${event.timePs}`, event);
  return { events: [...unique.values()], clocks, finishTimePs, maxTimePs };
}

function parseVcdBitsForPort(bits: string, width: number): Vector | undefined {
  if (!bits || width < 1) return undefined;
  const normalized = vcdBits(bits, width);
  return [...normalized].reverse().map(char => (char === 'z' ? 'z' : char === 'x' ? 'x' : char === '1' ? '1' : '0')) as Logic[];
}

/**
 * Parses a testbench for common clock generators and initial-block input
 * stimulus, and maps the driven testbench signals onto DUT input ports.
 */
export function parseTestbenchPlan(source: string, dutTop: string, ports: DutPort[]): TestbenchPlan {
  const text = stripCommentsAndStrings(source);
  const unitPs = parseTimescale(text);
  const params = parseParameters(text);
  const tasks = extractTasks(text);
  const clocksRaw = new Map<string, number>();
  const clockPatterns = [
    /\b(?:always|forever)\s*#\s*(\([^)]*\)|[A-Za-z_]\w*|\d+(?:\.\d+)?)\s*([A-Za-z_]\w*)\s*=\s*~\s*\2\s*;/g,
    /\balways\s+begin\s*#\s*(\([^)]*\)|[A-Za-z_]\w*|\d+(?:\.\d+)?)\s*([A-Za-z_]\w*)\s*=\s*(?:1'b)?0\s*;\s*#\s*(\([^)]*\)|[A-Za-z_]\w*|\d+(?:\.\d+)?)\s*\2\s*=\s*(?:1'b)?1\s*;\s*end/g,
  ];
  for (const pattern of clockPatterns) {
    for (const match of text.matchAll(pattern)) {
      const half = Math.max(0, parseDelay(match[1], unitPs, params));
      if (half > 0 && !clocksRaw.has(match[2])) clocksRaw.set(match[2], half);
    }
  }
  const declared = new Map<string, string>();
  for (const match of text.matchAll(/\b(?:reg|logic|bit|wire|integer|int)\b([^;]*);/g)) {
    for (const part of topLevelParts(match[1])) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const name = part.slice(0, eq).match(/[A-Za-z_]\w*/g)?.at(-1);
      const value = part.slice(eq + 1).trim();
      if (name && value) declared.set(name, value);
    }
  }
  const clockEdges = new Map<string, { halfPeriodPs: number }>();
  for (const [signal, half] of clocksRaw) clockEdges.set(signal, { halfPeriodPs: half });
  const bindings = dutConnections(text, dutTop, ports);
  const trackedSignals = new Set<string>();
  for (const binding of bindings.values()) if (binding.signal) trackedSignals.add(binding.signal);
  const baseEnv = new Map<string, Scalar>();
  for (const [name, value] of declared) baseEnv.set(name, value);
  const allEvents: { signal: string; timePs: number; valueText: string }[] = [];
  let finishTimePs: number | undefined;
  let maxTimePs = 0;
  const blocks = initialBlocks(text);
  for (const block of blocks) {
    const state: InterpreterState = {
      timePs: 0, unitPs, params, clockEdges, tasks, trackedSignals, declared, events: [],
    };
    const env = new Map(baseEnv);
    runInterpreted(block, state, env);
    for (const event of state.events) allEvents.push(event);
    if (state.finishTimePs !== undefined) finishTimePs = finishTimePs === undefined ? state.finishTimePs : Math.min(finishTimePs, state.finishTimePs);
  }
  const events: StimulusEvent[] = [];
  for (const event of allEvents) {
    maxTimePs = Math.max(maxTimePs, event.timePs);
    const port = ports.find(port => port.name === bindingPortName(bindings, event.signal));
    if (!port || port.direction !== 'input' || clocksRaw.has(event.signal)) continue;
    const value = parseVerilogValue(event.valueText, port.width);
    if (value) events.push({ port: port.name, timePs: event.timePs, value });
  }
  for (const port of ports) {
    if (port.direction !== 'input') continue;
    const binding = bindings.get(port.name);
    if (!binding) continue;
    if (binding.literal !== undefined) {
      const value = parseVerilogValue(binding.literal, port.width);
      if (value) events.push({ port: port.name, timePs: 0, value });
      continue;
    }
    const signal = binding.signal!;
    if (clocksRaw.has(signal)) continue;
    if (!events.some(event => event.port === port.name && event.timePs === 0)) {
      const literal = declared.get(signal);
      if (literal) {
        const value = parseVerilogValue(literal, port.width);
        if (value) events.push({ port: port.name, timePs: 0, value });
      }
    }
  }
  const clocks: ClockStimulus[] = [];
  for (const [signal, halfPeriodPs] of clocksRaw) {
    const portName = bindingPortName(bindings, signal);
    const port = ports.find(item => item.name === portName);
    if (!port || port.direction !== 'input') continue;
    const initialEvent = allEvents.find(event => event.signal === signal && event.timePs === 0);
    const initialLiteral = (initialEvent ? parseVerilogValue(initialEvent.valueText, port.width) : undefined)
      ?? (declared.get(signal) ? parseVerilogValue(declared.get(signal)!, port.width) : undefined)
      ?? Array.from({ length: port.width }, () => '0' as Logic);
    clocks.push({ port: port.name, periodPs: halfPeriodPs * 2, halfPeriodPs, initial: initialLiteral });
  }
  maxTimePs = Math.max(maxTimePs, finishTimePs ?? 0);
  const eventMap = new Map<string, StimulusEvent>();
  for (const event of events) eventMap.set(`${event.port}@${event.timePs}`, event);
  return {
    events: [...eventMap.values()].sort((a, b) => a.timePs - b.timePs),
    clocks,
    finishTimePs,
    maxTimePs,
  };
}

function bindingPortName(bindings: Map<string, { signal?: string; literal?: string }>, signal: string) {
  for (const [port, binding] of bindings) if (binding.signal === signal) return port;
  return signal;
}

export function simulateClockEdges(plan: TestbenchPlan, endPs: number) {
  const events: StimulusEvent[] = [];
  for (const clock of plan.clocks) {
    if (clock.halfPeriodPs <= 0 || clock.periodPs <= 0) continue;
    let value = clock.initial.slice();
    for (let time = clock.halfPeriodPs; time <= endPs; time += clock.halfPeriodPs) {
      value = value.map(bit => bit === '1' ? '0' : '1');
      events.push({ port: clock.port, timePs: time, value: [...value] });
    }
  }
  return events;
}
