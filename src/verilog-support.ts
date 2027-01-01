export interface VerilogSymbol {
  name: string;
  kind: 'module' | 'interface' | 'package' | 'program' | 'class' | 'port' | 'signal' | 'parameter' | 'typedef' | 'function' | 'task';
  detail: string;
}

export interface VerilogSystemTask {
  name: string;
  signature: string;
  description: string;
}

export interface VerilogSnippet {
  label: string;
  detail: string;
  insertText: string;
}

export const verilogKeywords: { word: string; description: string }[] = [
  { word: 'module', description: 'Define a Verilog/SystemVerilog module.' },
  { word: 'endmodule', description: 'Close a module declaration.' },
  { word: 'macromodule', description: 'Define a macro module.' },
  { word: 'input', description: 'Declare an input port.' },
  { word: 'output', description: 'Declare an output port.' },
  { word: 'inout', description: 'Declare a bidirectional port.' },
  { word: 'wire', description: 'Declare a net.' },
  { word: 'reg', description: 'Declare a Verilog register variable.' },
  { word: 'logic', description: 'Declare a SystemVerilog 4-state variable or net.' },
  { word: 'bit', description: 'Declare a 2-state SystemVerilog variable.' },
  { word: 'signed', description: 'Declare a signed value.' },
  { word: 'unsigned', description: 'Declare an unsigned value.' },
  { word: 'integer', description: 'Declare a 32-bit signed integer.' },
  { word: 'int', description: 'Declare a SystemVerilog 2-state 32-bit integer.' },
  { word: 'shortint', description: 'Declare a 16-bit signed integer.' },
  { word: 'longint', description: 'Declare a 64-bit signed integer.' },
  { word: 'byte', description: 'Declare an 8-bit signed integer.' },
  { word: 'time', description: 'Declare a 64-bit unsigned simulation time variable.' },
  { word: 'real', description: 'Declare a floating-point variable.' },
  { word: 'string', description: 'Declare a SystemVerilog string variable.' },
  { word: 'parameter', description: 'Declare a module or class parameter.' },
  { word: 'localparam', description: 'Declare a local constant.' },
  { word: 'genvar', description: 'Declare a generate loop variable.' },
  { word: 'assign', description: 'Continuous assignment to a net.' },
  { word: 'always', description: 'Procedural block sensitive to its event list.' },
  { word: 'always_ff', description: 'SystemVerilog sequential procedural block.' },
  { word: 'always_comb', description: 'SystemVerilog combinational procedural block.' },
  { word: 'always_latch', description: 'SystemVerilog latch procedural block.' },
  { word: 'initial', description: 'Execute once at the start of simulation.' },
  { word: 'final', description: 'Execute once at the end of simulation.' },
  { word: 'begin', description: 'Start a procedural block.' },
  { word: 'end', description: 'End a procedural block.' },
  { word: 'if', description: 'Conditional statement.' },
  { word: 'else', description: 'Alternative branch of an if statement.' },
  { word: 'case', description: 'Case statement.' },
  { word: 'casez', description: 'Case statement with Z wildcards.' },
  { word: 'casex', description: 'Case statement with X/Z wildcards.' },
  { word: 'endcase', description: 'End a case statement.' },
  { word: 'default', description: 'Default case item.' },
  { word: 'unique', description: 'Enforce unique matching of a case/if construct.' },
  { word: 'priority', description: 'Enforce priority matching of a case/if construct.' },
  { word: 'for', description: 'For loop.' },
  { word: 'foreach', description: 'Iterate over an array or queue.' },
  { word: 'while', description: 'While loop.' },
  { word: 'repeat', description: 'Repeat a statement a fixed number of times.' },
  { word: 'forever', description: 'Repeat a statement indefinitely.' },
  { word: 'do', description: 'Do-while loop.' },
  { word: 'break', description: 'Exit the enclosing loop.' },
  { word: 'continue', description: 'Continue to the next loop iteration.' },
  { word: 'return', description: 'Return from a function or task.' },
  { word: 'generate', description: 'Start a generate block.' },
  { word: 'endgenerate', description: 'End a generate block.' },
  { word: 'function', description: 'Declare a function.' },
  { word: 'endfunction', description: 'End a function.' },
  { word: 'task', description: 'Declare a task.' },
  { word: 'endtask', description: 'End a task.' },
  { word: 'automatic', description: 'Declare an automatic variable or lifetime.' },
  { word: 'static', description: 'Declare a static variable or lifetime.' },
  { word: 'posedge', description: 'Positive clock edge event.' },
  { word: 'negedge', description: 'Negative clock edge event.' },
  { word: 'or', description: 'Combine events in a sensitivity list.' },
  { word: 'fork', description: 'Start concurrent threads.' },
  { word: 'join', description: 'Wait for all forked threads.' },
  { word: 'join_any', description: 'Wait for any forked thread.' },
  { word: 'join_none', description: 'Do not wait for forked threads.' },
  { word: 'wait', description: 'Wait for an expression or event.' },
  { word: 'disable', description: 'Disable a named block or task.' },
  { word: 'typedef', description: 'Declare a type alias.' },
  { word: 'enum', description: 'Declare an enumeration type.' },
  { word: 'struct', description: 'Declare a structure type.' },
  { word: 'packed', description: 'Declare a packed aggregate.' },
  { word: 'union', description: 'Declare a union type.' },
  { word: 'interface', description: 'Declare a SystemVerilog interface.' },
  { word: 'endinterface', description: 'End an interface.' },
  { word: 'modport', description: 'Declare interface directions.' },
  { word: 'package', description: 'Declare a SystemVerilog package.' },
  { word: 'endpackage', description: 'End a package.' },
  { word: 'import', description: 'Import package declarations.' },
  { word: 'export', description: 'Export package declarations.' },
  { word: 'class', description: 'Declare a SystemVerilog class.' },
  { word: 'endclass', description: 'End a class.' },
  { word: 'virtual', description: 'Declare a virtual interface or method.' },
  { word: 'extends', description: 'Inherit from a base class.' },
  { word: 'implements', description: 'Implement an interface class.' },
  { word: 'new', description: 'Class constructor.' },
  { word: 'this', description: 'Reference to the current object.' },
  { word: 'super', description: 'Reference to the base class object.' },
  { word: 'const', description: 'Declare a constant variable.' },
  { word: 'ref', description: 'Pass a variable by reference.' },
  { word: 'var', description: 'Declare a variable rather than a net.' },
  { word: 'inside', description: 'Membership test against a set of values.' },
  { word: 'assert', description: 'Immediate or concurrent assertion.' },
  { word: 'assume', description: 'Assume a property for formal verification.' },
  { word: 'cover', description: 'Cover a property or sequence.' },
  { word: 'property', description: 'Declare a concurrent property.' },
  { word: 'sequence', description: 'Declare a sequence.' },
  { word: 'endproperty', description: 'End a property declaration.' },
  { word: 'endsequence', description: 'End a sequence declaration.' },
  { word: 'tri', description: 'Declare a tri-state net.' },
  { word: 'wand', description: 'Declare a wired-AND net.' },
  { word: 'wor', description: 'Declare a wired-OR net.' },
  { word: 'supply0', description: 'Declare a constant zero net.' },
  { word: 'supply1', description: 'Declare a constant one net.' },
  { word: 'event', description: 'Declare a named event.' },
  { word: 'void', description: 'Function with no return value.' },
  { word: 'chandle', description: 'Opaque pointer type.' },
];

export const verilogSystemTasks: VerilogSystemTask[] = [
  { name: '$display', signature: '$display(format, arguments...);', description: 'Print formatted text with a newline during simulation.' },
  { name: '$write', signature: '$write(format, arguments...);', description: 'Print formatted text without a newline.' },
  { name: '$strobe', signature: '$strobe(format, arguments...);', description: 'Print values at the end of the current time step.' },
  { name: '$monitor', signature: '$monitor(format, arguments...);', description: 'Monitor values whenever they change.' },
  { name: '$finish', signature: '$finish;', description: 'Finish the simulation.' },
  { name: '$stop', signature: '$stop;', description: 'Pause the simulation.' },
  { name: '$fatal', signature: '$fatal(code, message, ...);', description: 'Report a fatal error and finish.' },
  { name: '$error', signature: '$error(message, ...);', description: 'Report an error during simulation.' },
  { name: '$warning', signature: '$warning(message, ...);', description: 'Report a warning during simulation.' },
  { name: '$info', signature: '$info(message, ...);', description: 'Report an informational message.' },
  { name: '$time', signature: '$time;', description: 'Current simulation time as a 64-bit integer.' },
  { name: '$stime', signature: '$stime;', description: 'Current simulation time as a 32-bit integer.' },
  { name: '$realtime', signature: '$realtime;', description: 'Current simulation time as a real number.' },
  { name: '$random', signature: '$random(seed);', description: 'Generate a signed 32-bit pseudo-random number.' },
  { name: '$urandom', signature: '$urandom(seed);', description: 'Generate an unsigned 32-bit pseudo-random number.' },
  { name: '$urandom_range', signature: '$urandom_range(max, min);', description: 'Generate a pseudo-random integer in a range.' },
  { name: '$clog2', signature: '$clog2(value);', description: 'Ceiling of log2(value), commonly used for address widths.' },
  { name: '$bits', signature: '$bits(expression);', description: 'Number of bits in an expression or type.' },
  { name: '$size', signature: '$size(array);', description: 'Number of elements in an array.' },
  { name: '$left', signature: '$left(array);', description: 'Left bound of an array dimension.' },
  { name: '$right', signature: '$right(array);', description: 'Right bound of an array dimension.' },
  { name: '$high', signature: '$high(array);', description: 'High bound of an array dimension.' },
  { name: '$low', signature: '$low(array);', description: 'Low bound of an array dimension.' },
  { name: '$signed', signature: '$signed(expression);', description: 'Interpret an expression as signed.' },
  { name: '$unsigned', signature: '$unsigned(expression);', description: 'Interpret an expression as unsigned.' },
  { name: '$cast', signature: '$cast(type, expression);', description: 'Cast an expression to a SystemVerilog type.' },
  { name: '$itor', signature: '$itor(integer);', description: 'Convert an integer to a real number.' },
  { name: '$rtoi', signature: '$rtoi(real);', description: 'Truncate a real number to an integer.' },
  { name: '$readmemh', signature: '$readmemh(filename, memory, start, end);', description: 'Load a memory from a hexadecimal file.' },
  { name: '$readmemb', signature: '$readmemb(filename, memory, start, end);', description: 'Load a memory from a binary file.' },
  { name: '$fopen', signature: '$fopen(filename, mode);', description: 'Open a file for simulation I/O.' },
  { name: '$fclose', signature: '$fclose(descriptor);', description: 'Close a simulation file.' },
  { name: '$fwrite', signature: '$fwrite(descriptor, format, arguments...);', description: 'Write formatted text to a file.' },
  { name: '$fdisplay', signature: '$fdisplay(descriptor, format, arguments...);', description: 'Write a formatted line to a file.' },
  { name: '$sformatf', signature: '$sformatf(format, arguments...);', description: 'Format a string and return it.' },
  { name: '$test$plusargs', signature: '$test$plusargs(name);', description: 'Check whether a plusarg was provided.' },
  { name: '$value$plusargs', signature: '$value$plusargs(name, variable);', description: 'Read a plusarg value.' },
  { name: '$past', signature: '$past(expression, cycles);', description: 'Sample expression from a previous clock.' },
  { name: '$rose', signature: '$rose(expression);', description: 'Detect a rising transition.' },
  { name: '$fell', signature: '$fell(expression);', description: 'Detect a falling transition.' },
  { name: '$stable', signature: '$stable(expression);', description: 'Check that an expression stayed stable.' },
  { name: '$changed', signature: '$changed(expression);', description: 'Check that an expression changed.' },
  { name: '$onehot', signature: '$onehot(expression);', description: 'Check that exactly one bit is set.' },
  { name: '$onehot0', signature: '$onehot0(expression);', description: 'Check that at most one bit is set.' },
  { name: '$isunknown', signature: '$isunknown(expression);', description: 'Check whether any bit is X or Z.' },
  { name: '$countones', signature: '$countones(expression);', description: 'Count one bits in an expression.' },
  { name: '$dumpfile', signature: '$dumpfile(filename);', description: 'Set the VCD waveform filename.' },
  { name: '$dumpvars', signature: '$dumpvars(level, signals...);', description: 'Dump selected signals to a VCD file.' },
  { name: '$assert', signature: '$assert();', description: 'Assertion control task.' },
];

export const verilogDirectives = [
  { word: '`timescale', description: 'Set simulation time and precision units.' },
  { word: '`define', description: 'Define a text macro.' },
  { word: '`undef', description: 'Remove a text macro.' },
  { word: '`include', description: 'Include another source file.' },
  { word: '`ifdef', description: 'Conditional compilation if a macro is defined.' },
  { word: '`ifndef', description: 'Conditional compilation if a macro is not defined.' },
  { word: '`else', description: 'Alternative conditional compilation branch.' },
  { word: '`elsif', description: 'Else-if conditional compilation branch.' },
  { word: '`endif', description: 'End conditional compilation.' },
  { word: '`default_nettype', description: 'Set the default net type for implicit nets.' },
  { word: '`resetall', description: 'Reset compiler directives to defaults.' },
];

export const verilogSnippets: VerilogSnippet[] = [
  {
    label: 'module',
    detail: 'Module with ports',
    insertText: [
      'module ${1:name} (',
      '    input  logic ${2:clk},',
      '    input  logic ${3:reset},',
      '    output logic ${4:out}',
      ');',
      '    ${0}',
      'endmodule',
    ].join('\n'),
  },
  {
    label: 'module-ansi',
    detail: 'Compact module',
    insertText: 'module ${1:name} (${2:ports});\n    ${0}\nendmodule',
  },
  {
    label: 'always_ff',
    detail: 'Sequential always block',
    insertText: 'always_ff @(posedge ${1:clk} or posedge ${2:reset}) begin\n    if (${2:reset}) ${3:q} <= \'0;\n    else ${3:q} <= ${4:d};\nend',
  },
  {
    label: 'always_comb',
    detail: 'Combinational always block',
    insertText: 'always_comb begin\n    ${0}\nend',
  },
  {
    label: 'case',
    detail: 'Case statement',
    insertText: 'case (${1:selector})\n    ${2:value}: ${3:statement};\n    default: ${4:statement};\nendcase',
  },
  {
    label: 'if',
    detail: 'If/else block',
    insertText: 'if (${1:condition}) begin\n    ${2}\nend else begin\n    ${0}\nend',
  },
  {
    label: 'for',
    detail: 'For loop',
    insertText: 'for (int ${1:i} = 0; ${1:i} < ${2:count}; ${1:i}++) begin\n    ${0}\nend',
  },
  {
    label: 'generate',
    detail: 'Generate for loop',
    insertText: 'generate\n    for (genvar ${1:i} = 0; ${1:i} < ${2:count}; ${1:i}++) begin : gen_${3:name}\n        ${0}\n    end\nendgenerate',
  },
  {
    label: 'function',
    detail: 'Function',
    insertText: 'function automatic ${1:logic} ${2:name}(${3:input logic a});\n    ${0}\nendfunction',
  },
  {
    label: 'task',
    detail: 'Task',
    insertText: 'task automatic ${1:name}(${2});\n    ${0}\nendtask',
  },
  {
    label: 'assign',
    detail: 'Continuous assignment',
    insertText: 'assign ${1:lhs} = ${2:rhs};',
  },
  {
    label: 'parameter',
    detail: 'Parameter declaration',
    insertText: 'parameter ${1:int} ${2:WIDTH} = ${3:8}',
  },
  {
    label: 'typedef-enum',
    detail: 'Enumerated type',
    insertText: 'typedef enum logic [${1:1}:0] {\n    ${2:IDLE},\n    ${3:RUN}\n} ${4:state_t};',
  },
  {
    label: 'testbench',
    detail: 'Minimal testbench',
    insertText: [
      '`timescale 1ns / 1ps',
      'module ${1:tb};',
      '    logic ${2:clk} = 0;',
      '    logic ${3:reset} = 1;',
      '',
      '    always #5 ${2:clk} = ~${2:clk};',
      '',
      '    ${4:dut} uut (.${2:clk}(${2:clk}), .${3:reset}(${3:reset}));',
      '',
      '    initial begin',
      '        #20 ${3:reset} = 0;',
      '        #100 $finish;',
      '    end',
      'endmodule',
    ].join('\n'),
  },
  {
    label: 'timescale',
    detail: 'Timescale directive',
    insertText: '`timescale 1ns / 1ps',
  },
  {
    label: 'define',
    detail: 'Macro definition',
    insertText: '`define ${1:NAME} ${2:value}',
  },
  {
    label: 'include',
    detail: 'Include directive',
    insertText: '`include "${1:file.svh}"',
  },
];

const typeKeywords = /\b(?:input|output|inout|wire|reg|logic|bit|byte|shortint|int|longint|integer|time|real|shortreal|string|tri|tri0|tri1|wand|wor|uwire|supply0|supply1|var|signed|unsigned|const)\b/g;

function stripComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"/g, match =>
    /[\r\n]/.test(match) ? match.replace(/[^\r\n]/g, ' ') : ' ');
}

function cleanType(text: string) {
  return text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(typeKeywords, ' ')
    .replace(/\b(?:automatic|static|local|protected|rand|randc)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function topLevelSplit(text: string, separator = ',') {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function declarationEnd(text: string, start: number, parameter = false) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '(') paren++;
    else if (char === '[') bracket++;
    else if (char === '{') brace++;
    else if (char === ')') {
      if (paren === 0) return index;
      paren--;
    } else if (char === ']') bracket = Math.max(0, bracket - 1);
    else if (char === '}') brace = Math.max(0, brace - 1);
    else if (paren === 0 && bracket === 0 && brace === 0) {
      if (char === ';') return index;
      if (char === ',') {
        const rest = text.slice(index + 1).trimStart();
        if (parameter ? /^(?:parameter|localparam|input|output|inout)\b/.test(rest) : /^(?:input|output|inout)\b/.test(rest)) return index;
      }
    }
  }
  return text.length;
}

/** Extracts declarations, module names and parameters for completion and hover. */
export function extractVerilogSymbols(source: string): VerilogSymbol[] {
  const text = stripComments(source);
  const symbols: VerilogSymbol[] = [];
  const seen = new Set<string>();
  const spans: [number, number][] = [];
  const add = (name: string, kind: VerilogSymbol['kind'], detail: string) => {
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || seen.has(kind + ':' + name)) return;
    seen.add(kind + ':' + name);
    symbols.push({ name, kind, detail });
  };
  const inSpan = (index: number) => spans.some(([from, to]) => index >= from && index < to);
  const typeWords = new Set(['parameter', 'localparam', 'signed', 'unsigned', 'int', 'integer', 'logic', 'bit', 'string', 'real', 'time', 'input', 'output', 'inout', 'wire', 'reg', 'byte', 'shortint', 'longint', 'shortreal', 'genvar', 'tri', 'wand', 'wor', 'uwire', 'supply0', 'supply1', 'var', 'const']);

  for (const match of text.matchAll(/\b(module|macromodule|interface|package|program|class)\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g)) {
    const kind = match[1] === 'macromodule' ? 'module' : match[1] as VerilogSymbol['kind'];
    add(match[2], kind, `${kind} ${match[2]}`);
  }

  // Parameters and localparams, including module parameter lists.
  for (const match of text.matchAll(/\b(parameter|localparam)\b/g)) {
    const start = match.index!;
    if (inSpan(start)) continue;
    const end = declarationEnd(text, start, true);
    spans.push([start, end]);
    const body = text.slice(start + match[1].length, end);
    for (const part of topLevelSplit(body)) {
      const before = part.replace(/\[[^\]]*\]/g, ' ').split('=')[0];
      const words = before.match(/[A-Za-z_][\w$]*/g) ?? [];
      const name = [...words].reverse().find(word => !typeWords.has(word));
      if (name) add(name, 'parameter', `${match[1]} ${part.replace(/=.*$/s, '').trim()}`);
    }
  }

  // Typedef names and enum members.
  for (const match of text.matchAll(/\btypedef\b/g)) {
    const start = match.index!;
    if (inSpan(start)) continue;
    const end = declarationEnd(text, start);
    spans.push([start, end]);
    const body = text.slice(start + 'typedef'.length, end).trim();
    const enumMatch = /\benum\b[^{]*\{([^}]*)\}/.exec(body);
    if (enumMatch) {
      for (const item of enumMatch[1].split(',')) {
        const name = item.trim().replace(/\[[^\]]*\]/g, '').split('=')[0].trim();
        if (/^[A-Za-z_][\w$]*$/.test(name)) add(name, 'parameter', `enum member ${name}`);
      }
    }
    const tail = body.replace(/\{[^}]*\}/g, ' ').replace(/\[[^\]]*\]/g, ' ');
    const name = tail.match(/[A-Za-z_][\w$]*/g)?.at(-1);
    if (name && !['logic', 'bit', 'int', 'enum', 'struct', 'union', 'packed', 'signed', 'unsigned'].includes(name)) add(name, 'typedef', `typedef ${name}`);
  }

  // Ports, nets, variables and generate loop variables.
  const declarationPattern = /\b(input|output|inout|wire|reg|logic|bit|byte|shortint|int|longint|integer|time|real|shortreal|string|genvar|tri|tri0|tri1|wand|wor|uwire|supply0|supply1)\b/g;
  for (const match of text.matchAll(declarationPattern)) {
    const start = match.index!;
    if (inSpan(start)) continue;
    const keyword = match[1];
    const end = declarationEnd(text, start + keyword.length);
    let content = text.slice(start + keyword.length, end);
    if (keyword !== 'input' && keyword !== 'output' && keyword !== 'inout' && /\(/.test(content.split(';')[0])) continue;
    spans.push([start, end]);
    content = content.replace(/\[[^\]]*\]/g, ' ');
    for (const part of topLevelSplit(content)) {
      const before = part.split('=')[0];
      const words = before.match(/[A-Za-z_][\w$]*/g) ?? [];
      const name = [...words].reverse().find(word => !typeWords.has(word));
      if (!name) continue;
      const kind: VerilogSymbol['kind'] = ['input', 'output', 'inout'].includes(keyword) ? 'port' : keyword === 'genvar' ? 'parameter' : 'signal';
      add(name, kind, `${keyword} ${name}`);
    }
  }

  for (const match of text.matchAll(/\b(function|task)\s+(?:automatic\s+|static\s+)?(?:[A-Za-z_][\w$]*(?:\s*\[[^\]]*\])*\s+)?([A-Za-z_][\w$]*)\s*(?:\(|;)/g)) {
    add(match[2], match[1] as 'function' | 'task', `${match[1]} ${match[2]}`);
  }
  return symbols;
}

/** Determines whether an offset is inside a comment or string literal. */
export function isInsideCommentOrString(text: string, offset: number) {
  let block = false;
  let string = false;
  for (let index = 0; index < offset; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (block) {
      if (char === '*' && next === '/') { block = false; index++; }
      continue;
    }
    if (string) {
      if (char === '\\') { index++; continue; }
      if (char === '"') string = false;
      continue;
    }
    if (char === '/' && next === '*') { block = true; index++; continue; }
    if (char === '/' && next === '/') {
      while (index < offset && text[index] !== '\n') index++;
      continue;
    }
    if (char === '"') string = true;
  }
  return block || string;
}

export interface ModuleInterface {
  name: string;
  ports: { name: string; direction: 'input' | 'output' | 'inout' | ''; declaration: string }[];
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

/** Extracts module names and their port order for instantiation completion. */
export function extractModuleInterfaces(source: string): ModuleInterface[] {
  const text = stripComments(source);
  const modules: ModuleInterface[] = [];
  for (const match of text.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g)) {
    const name = match[1];
    let cursor = match.index! + match[0].length;
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    if (text[cursor] === '#') {
      const paramOpen = text.indexOf('(', cursor);
      const paramClose = paramOpen >= 0 ? matchingParen(text, paramOpen) : -1;
      if (paramClose >= 0) cursor = paramClose + 1;
    }
    const open = text.indexOf('(', cursor);
    if (open < 0) { modules.push({ name, ports: [] }); continue; }
    const close = matchingParen(text, open);
    if (close < 0) { modules.push({ name, ports: [] }); continue; }
    const header = text.slice(open + 1, close);
    const ports: ModuleInterface['ports'] = [];
    let direction: ModuleInterface['ports'][number]['direction'] = '';
    for (const rawPart of topLevelSplit(header)) {
      const part = rawPart.trim();
      if (!part) continue;
      const eq = part.indexOf('=');
      const declaration = (eq >= 0 ? part.slice(0, eq) : part).trim();
      const dirMatch = /\b(input|output|inout)\b/.exec(declaration);
      if (dirMatch) direction = dirMatch[1] as 'input' | 'output' | 'inout';
      const words = declaration.replace(/\[[^\]]*\]/g, ' ').match(/[A-Za-z_][\w$]*/g) ?? [];
      const ignore = new Set(['input', 'output', 'inout', 'wire', 'reg', 'logic', 'bit', 'signed', 'unsigned', 'var', 'const', 'tri', 'integer', 'int', 'byte', 'shortint', 'longint', 'type']);
      const portName = [...words].reverse().find(word => !ignore.has(word));
      if (portName) ports.push({ name: portName, direction, declaration: declaration.replace(/\s+/g, ' ') });
    }
    modules.push({ name, ports });
  }
  return modules;
}
