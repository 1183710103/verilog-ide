const keywords = new Set([
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'logic', 'assign',
  'always', 'initial', 'begin', 'end', 'if', 'else', 'case', 'endcase', 'for', 'while',
  'generate', 'endgenerate', 'parameter', 'localparam', 'function', 'endfunction', 'task',
  'endtask', 'and', 'or', 'xor', 'xnor', 'nand', 'nor', 'not', 'buf', 'bufif0', 'bufif1',
  'notif0', 'notif1', 'supply0', 'supply1', 'tri', 'wand', 'wor', 'genvar', 'integer',
]);

function stripComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, match => match.replace(/[^\n]/g, ' '));
}

function matchingParen(text: string, open: number) {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === '(') depth++;
    else if (text[index] === ')') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function detectNetlistModules(netlist: string) {
  const modules: string[] = [];
  const clean = stripComments(netlist);
  for (const match of clean.matchAll(/\bmodule\s+(\\\S+|[A-Za-z_][\w$]*)/g)) {
    const name = match[1].replace(/^\\/, '');
    if (!modules.includes(name)) modules.push(name);
  }
  return modules;
}

export function detectNetlistTop(netlist: string, preferred?: string) {
  const modules = detectNetlistModules(netlist);
  if (preferred && modules.includes(preferred)) return preferred;
  return modules[0];
}

interface PrimitiveInfo {
  params: Set<string>;
  ports: Map<string, { direction: 'input' | 'output' | 'inout'; width?: number }>;
}

function portWidth(type: string, port: string) {
  const t = type.toUpperCase();
  if (t === 'CARRY4' && ['DI', 'S', 'CO', 'O'].includes(port)) return 4;
  if (t === 'DSP48E1' || t === 'DSP48E2') {
    const widths: Record<string, number> = {
      A: t === 'DSP48E2' ? 30 : 30, B: 18, C: 48, D: t === 'DSP48E2' ? 27 : 25, P: 48, PCIN: 48, PCOUT: 48,
      ACOUT: 30, BCOUT: 18, CARRYOUT: 4, XOROUT: 8, CARRYINSEL: 3, INMODE: 5, OPMODE: 9, ALUMODE: 4,
    };
    return widths[port];
  }
  if (/^RAMB(18|36)E1$/.test(t)) {
    const widths: Record<string, number> = {
      ADDRARDADDR: 15, ADDRBWRADDR: 15, DIADI: 16, DIBDI: 16, DIPADIP: 2, DIPBDIP: 2,
      DOADO: 16, DOBDO: 16, DOPADOP: 2, DOPBDOP: 2, RDADDRECC: 9,
    };
    return widths[port];
  }
  if (/^LUT[1-6]$/.test(t) || /^MUXF[78]$/.test(t)) return 1;
  if (/^(FDRE|FDCE|FDPE|FDSE|LDCE|LDPE|SRL16E|SRLC32E)$/.test(t)) return 1;
  return undefined;
}

function portDirection(type: string, port: string): 'input' | 'output' | 'inout' {
  const t = type.toUpperCase();
  if (/^LUT[1-6]$/.test(t)) return /^I\d+$/.test(port) ? 'input' : 'output';
  if (/^MUXF[78]$/.test(t)) return ['I0', 'I1', 'S'].includes(port) ? 'input' : 'output';
  if (t === 'CARRY4') return ['CI', 'CYINIT', 'DI', 'S'].includes(port) ? 'input' : 'output';
  if (/^(FDRE|FDSE)$/.test(t)) return ['C', 'CE', 'R', 'S', 'D'].includes(port) ? 'input' : 'output';
  if (/^(FDCE|FDPE)$/.test(t)) return ['C', 'CE', 'CLR', 'PRE', 'D'].includes(port) ? 'input' : 'output';
  if (/^(LDCE|LDPE)$/.test(t)) return ['G', 'GE', 'CLR', 'PRE', 'D'].includes(port) ? 'input' : 'output';
  if (/^(BUFG|BUFGCE|BUFGCE_DIV|BUFGCTRL|BUFH|BUFHCE|BUFR|IBUF|IBUFDS|IBUFG|IBUFGDS|IBUFDS_GTE2|OBUF|OBUFT|OBUFDS|OBUFTDS|BUF|INV)$/.test(t)) {
    if (t.startsWith('IOBUF')) return ['I', 'T'].includes(port) ? 'input' : port === 'IO' ? 'inout' : 'output';
    if (t.startsWith('IBUF')) return ['I', 'IB', 'S']?.includes(port) ? 'input' : 'output';
    if (t.startsWith('OBUF')) return ['I', 'IB', 'T'].includes(port) ? 'input' : 'output';
    return ['I', 'CE', 'CLR', 'S', 'I0', 'I1', 'S0', 'S1', 'IGNORE0', 'IGNORE1', 'CE0', 'CE1'].includes(port) ? 'input' : 'output';
  }
  if (t === 'IOBUF' || t === 'IOBUFDS') return ['I', 'T'].includes(port) ? 'input' : port === 'IO' || port === 'IOB' ? 'inout' : 'output';
  if (t === 'VCC' || t === 'GND') return 'output';
  if (/^(DSP|RAMB|FIFO|URAM)/.test(t)) {
    if (/^(P|PCOUT|ACOUT|BCOUT|CARRYOUT|CARRYCASCOUT|MULTSIGNOUT|OVERFLOW|UNDERFLOW|PATTERN|DO|DOP|RD|CASCADE|COUNTER|ECC|SBITERR|DBITERR|INJECT|FLAGS|STATUS|DATA|SDO|SDI|Q|O|CO|XOROUT)/.test(port)) return 'output';
    return 'input';
  }
  if (/^(O|Q|CO|DO|OUT|P|Y|Z|Q[0-9]|O[0-9])/.test(port)) return 'output';
  return 'input';
}

export function xilinxStubVerilog(netlist: string) {
  const clean = stripComments(netlist);
  const defined = new Set(detectNetlistModules(netlist));
  const primitives = new Map<string, PrimitiveInfo>();
  const usedSpans: [number, number][] = [];
  const covered = (index: number) => usedSpans.some(([from, to]) => index >= from && index < to);
  const record = (type: string, portText: string, paramText = '') => {
    if (defined.has(type) || keywords.has(type.toLowerCase())) return;
    let info = primitives.get(type);
    if (!info) { info = { params: new Set(), ports: new Map() }; primitives.set(type, info); }
    for (const match of paramText.matchAll(/\.(\w+)\s*\(/g)) info.params.add(match[1]);
    let found = 0;
    for (const match of portText.matchAll(/\.(\w+)\s*\(/g)) {
      const port = match[1];
      found++;
      if (!info.ports.has(port)) info.ports.set(port, { direction: portDirection(type, port), width: portWidth(type, port) });
    }
    if (!found) {
      // Positional connections: count top-level commas and create generic pins.
      let depth = 0;
      let count = 1;
      for (const char of portText) {
        if (char === '(' || char === '[' || char === '{') depth++;
        else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
        else if (char === ',' && depth === 0) count++;
      }
      for (let index = 0; index < count; index++) {
        const port = 'P' + index;
        if (!info.ports.has(port)) info.ports.set(port, { direction: index === count - 1 ? 'output' : 'input' });
      }
    }
  };
  // Instances with parameter overrides.
  for (const match of clean.matchAll(/(?<![\w$.\\])([A-Z][A-Za-z0-9_$]*)\s*#\s*\(/g)) {
    const type = match[1];
    if (covered(match.index!)) continue;
    const paramOpen = clean.indexOf('(', match.index! + type.length);
    const paramClose = matchingParen(clean, paramOpen);
    if (paramClose < 0) continue;
    const afterParams = clean.slice(paramClose + 1).match(/^\s*(\\\S+|[A-Za-z_][\w$]*)\s*\(/);
    if (!afterParams) continue;
    const portOpen = paramClose + 1 + afterParams[0].length - 1;
    const portClose = matchingParen(clean, portOpen);
    if (portClose < 0) continue;
    usedSpans.push([match.index!, portClose + 1]);
    record(type, clean.slice(portOpen + 1, portClose), clean.slice(paramOpen + 1, paramClose));
  }
  // Instances without parameter overrides.
  for (const match of clean.matchAll(/(?<![\w$.\\])([A-Z][A-Za-z0-9_$]*)\s+(\\\S+|[A-Za-z_][\w$]*)\s*\(/g)) {
    if (covered(match.index!)) continue;
    const open = clean.indexOf('(', match.index! + match[1].length);
    const close = matchingParen(clean, open);
    if (close < 0) continue;
    usedSpans.push([match.index!, close + 1]);
    record(match[1], clean.slice(open + 1, close));
  }
  let out = '';
  for (const [type, info] of primitives) {
    const params = [...info.params];
    if (/^LUT[1-6]$/.test(type) && !params.includes('INIT')) params.unshift('INIT');
    const parameterLines = params.map((name, index) => {
      if (name === 'INIT' && /^LUT[1-6]$/.test(type)) {
        const bits = 2 ** Number(type.slice(3));
        return `  parameter [${bits - 1}:0] INIT = ${bits}'h0`;
      }
      return `  parameter ${name} = 0`;
    });
    const ports = [...info.ports].map(([name, port]) =>
      `  ${port.direction}${port.width && port.width > 1 ? ` [${port.width - 1}:0]` : ''} ${name}`);
    out += '(* blackbox *)\nmodule ' + type;
    if (parameterLines.length) out += ' #(\n' + parameterLines.join(',\n') + '\n)';
    out += ' (\n' + ports.join(',\n') + '\n);\nendmodule\n\n';
  }
  return out;
}
