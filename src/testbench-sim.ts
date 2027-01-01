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

function evalNumber(expression: string, params: Map<string, number>): number {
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
    if (params.has(token)) return params.get(token)!;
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

function parseInitialBlock(body: string, unitPs: number, params: Map<string, number>, clockEdges: Map<string, { halfPeriodPs: number }>, declared: Map<string, string>) {
  const events: { signal: string; timePs: number; valueText: string }[] = [];
  let finishTimePs: number | undefined;
  let timePs = 0;
  let index = 0;
  const token = (pattern: RegExp) => {
    const match = pattern.exec(body.slice(index));
    if (!match || match.index !== 0) return undefined;
    return match;
  };
  function skipSpace() {
    while (index < body.length && /\s/.test(body[index])) index++;
  }
  function skipUntilSemicolon() {
    let depth = 0;
    while (index < body.length) {
      const char = body[index++];
      if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
      else if (char === ';' && depth === 0) return;
    }
  }
  function skipStatement() {
    skipSpace();
    if (body.startsWith('begin', index) && !/[A-Za-z0-9_$]/.test(body[index + 5] ?? '')) {
      index += 5;
      let depth = 1;
      const re = /\b(begin|end)\b/g;
      re.lastIndex = index;
      let match;
      while ((match = re.exec(body))) {
        if (match[1] === 'begin') depth++;
        else {
          depth--;
          if (depth === 0) { index = match.index + match[0].length; return; }
        }
      }
    } else skipUntilSemicolon();
  }
  function nextEdge(kind: 'posedge' | 'negedge', signal: string) {
    const clock = clockEdges.get(signal);
    if (!clock) return;
    const period = clock.halfPeriodPs * 2;
    if (kind === 'posedge') {
      let edge = clock.halfPeriodPs;
      if (edge <= timePs) edge += Math.ceil((timePs - edge + 1) / period) * period;
      timePs = edge;
    } else {
      let edge = period;
      if (edge <= timePs) edge += Math.ceil((timePs - edge + 1) / period) * period;
      timePs = edge;
    }
  }
  function parse(stopAtEnd = false) {
    while (index < body.length) {
      skipSpace();
      if (index >= body.length) break;
      if (body[index] === ';') { index++; continue; }
      const begin = token(/\bbegin\b/);
      if (begin) { index += begin[0].length; parse(true); continue; }
      const end = token(/\bend\b/);
      if (end) {
        index += end[0].length;
        if (stopAtEnd) return;
        continue;
      }
      const forever = token(/\bforever\b/);
      if (forever) { index += forever[0].length; skipStatement(); continue; }
      const delay = token(/#/);
      if (delay) {
        index++;
        skipSpace();
        let expression = '';
        if (body[index] === '(') {
          let depth = 0;
          let endIndex = index;
          for (; endIndex < body.length; endIndex++) {
            if (body[endIndex] === '(') depth++;
            else if (body[endIndex] === ')') {
              depth--;
              if (depth === 0) break;
            }
          }
          expression = body.slice(index + 1, endIndex);
          index = endIndex + 1;
        } else {
          const match = /^(?:[A-Za-z_]\w*|\d+(?:\.\d+)?)/.exec(body.slice(index));
          if (match) expression = match[0], index += match[0].length;
        }
        timePs += Math.max(0, parseDelay(expression, unitPs, params));
        skipSpace();
        if (body[index] === ';') index++;
        continue;
      }
      const event = token(/@/);
      if (event) {
        index++;
        skipSpace();
        if (body[index] === '*') { index++; continue; }
        if (body[index] === '(') {
          const close = matchingParen(body, index);
          if (close < 0) { index = body.length; break; }
          const content = body.slice(index + 1, close);
          index = close + 1;
          const edge = /^(posedge|negedge)\s+([A-Za-z_]\w*)/.exec(content.trim());
          if (edge) nextEdge(edge[1] as 'posedge' | 'negedge', edge[2]);
        }
        skipSpace();
        if (body[index] === ';') index++;
        continue;
      }
      const repeat = token(/\brepeat\b/);
      if (repeat) {
        index += repeat[0].length;
        skipSpace();
        if (body[index] === '(') {
          const close = matchingParen(body, index);
          if (close >= 0) index = close + 1;
        }
        skipStatement();
        continue;
      }
      const skipControl = token(/\b(?:if|for|while|case|casez|casex|task|function)\b/);
      if (skipControl) {
        index += skipControl[0].length;
        skipSpace();
        if (body[index] === '(') {
          const close = matchingParen(body, index);
          if (close >= 0) index = close + 1;
        }
        skipStatement();
        continue;
      }
      const finish = token(/\$(?:finish|stop)\b/);
      if (finish) {
        finishTimePs = finishTimePs === undefined ? timePs : Math.min(finishTimePs, timePs);
        skipUntilSemicolon();
        continue;
      }
      const start = index;
      skipUntilSemicolon();
      const statement = body.slice(start, index).trim().replace(/;$/, '').trim();
      const assignment = /^(?:([A-Za-z_]\w*)\s*=\s*)?([A-Za-z_]\w*)\s*(?:<=|=)\s*(.+)$/.exec(statement);
      if (assignment) {
        const signal = assignment[2];
        const value = assignment[3].trim();
        if (/^~?\s*[A-Za-z_0-9'xhzbdo_]+$/i.test(value) && !value.startsWith('~')) events.push({ signal, timePs, valueText: value });
      }
    }
  }
  parse(false);
  return { events, finishTimePs };
}

/**
 * Parses a testbench for common clock generators and initial-block input
 * stimulus, and maps the driven testbench signals onto DUT input ports.
 */
export function parseTestbenchPlan(source: string, dutTop: string, ports: DutPort[]): TestbenchPlan {
  const text = stripCommentsAndStrings(source);
  const unitPs = parseTimescale(text);
  const params = parseParameters(text);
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
  const events: StimulusEvent[] = [];
  let maxTimePs = 0;
  let finishTimePs: number | undefined;
  for (const block of initialBlocks(text)) {
    const result = parseInitialBlock(block, unitPs, params, clockEdges, declared);
    if (result.finishTimePs !== undefined) finishTimePs = finishTimePs === undefined ? result.finishTimePs : Math.min(finishTimePs, result.finishTimePs);
    for (const event of result.events) {
      maxTimePs = Math.max(maxTimePs, event.timePs);
      const port = ports.find(port => port.name === bindingPortName(bindings, event.signal));
      if (!port || port.direction !== 'input') continue;
      if (clocksRaw.has(event.signal)) continue;
      const value = parseVerilogValue(event.valueText, port.width);
      if (value) events.push({ port: port.name, timePs: event.timePs, value });
    }
  }
  // Constant connections and declaration/initial values for DUT inputs.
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
    const initialLiteral = events.find(event => event.port === port.name && event.timePs === 0)?.value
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
