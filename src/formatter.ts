const openers = new Set([
  'begin', 'module', 'macromodule', 'case', 'casez', 'casex', 'randcase', 'generate',
  'function', 'task', 'class', 'interface', 'package', 'program', 'fork', 'specify',
  'primitive', 'table', 'property', 'sequence', 'clocking', 'checker', 'config', 'covergroup',
]);

const closers = new Set([
  'end', 'endmodule', 'endcase', 'endgenerate', 'endfunction', 'endtask', 'endclass',
  'endinterface', 'endpackage', 'endprogram', 'join', 'join_any', 'join_none', 'endspecify',
  'endprimitive', 'endtable', 'endproperty', 'endsequence', 'endclocking', 'endchecker',
  'endconfig', 'endgroup',
]);

/** Removes comments and string literals while keeping code tokens on the line. */
function codePart(line: string, state: { block: boolean }) {
  let result = '';
  let index = 0;
  while (index < line.length) {
    if (state.block) {
      const close = line.indexOf('*/', index);
      if (close < 0) return result;
      state.block = false;
      index = close + 2;
      continue;
    }
    const pair = line.slice(index, index + 2);
    if (pair === '//') break;
    if (pair === '/*') { state.block = true; index += 2; continue; }
    if (line[index] === '"') {
      index++;
      while (index < line.length) {
        if (line[index] === '\\') { index += 2; continue; }
        if (line[index] === '"') { index++; break; }
        index++;
      }
      result += ' ';
      continue;
    }
    // Attribute blocks such as (* keep *) should not affect code keywords.
    if (pair === '(*') {
      const close = line.indexOf('*)', index + 2);
      if (close >= 0) { index = close + 2; result += ' '; continue; }
    }
    result += line[index++];
  }
  return result;
}

function normalizeSpacing(line: string) {
  const slots: string[] = [];
  const masked = line.replace(/"(?:\\.|[^"\\])*"|\/\/.*$|\/\*[\s\S]*?\*\/|\[[^\]]*\]/g, match => {
    const index = slots.push(match) - 1;
    return `\u0000${index}\u0000`;
  });
  let text = masked;
  text = text.replace(/\s*,\s*/g, ', ');
  text = text.replace(/\s*;\s*/g, '; ');
  text = text.replace(/\s+([)\]])/g, '$1');
  text = text.replace(/\b(if|for|while|case|casez|casex|foreach|repeat)\s*\(/g, '$1 (');
  text = text.replace(/\b(always_ff|always_comb|always_latch|always)\s*@/g, '$1 @');
  text = text.replace(/(?<![=!<>+\-*/%&|^~])\s*=\s*(?![=>])/g, ' = ');
  text = text.replace(/\s*(===|!==|==\?|!=\?|==|!=|<=|>=|&&|\|\|)\s*/g, ' $1 ');
  text = text.replace(/(?<=[\w)\]}])\s*([+\-*/%])\s*(?=[\w(${])/g, ' $1 ');
  text = text.replace(/\)\s*(begin)\b/g, ') $1');
  text = text.replace(/\s+/g, ' ').trim();
  return text.replace(/\u0000(\d+)\u0000/g, (_match, index) => slots[Number(index)]);
}

/**
 * Formats Verilog/SystemVerilog with deterministic block indentation while
 * preserving comments, strings and preprocessor directives.
 */
export function formatVerilog(source: string): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const output: string[] = [];
  const state = { block: false };
  let indent = 0;
  let blank = false;
  let parenDepth = 0;
  let continuationIndent = 0;

  for (const raw of lines) {
    const trimmed = raw.replace(/^\t+/, match => '    '.repeat(match.length)).replace(/\t/g, '    ').trim();
    if (!trimmed) {
      if (output.length && !blank) { output.push(''); blank = true; }
      continue;
    }
    // Preprocessor lines stay at column zero; their contents are not Verilog code.
    if (!state.block && trimmed.startsWith('`')) {
      output.push(trimmed);
      blank = false;
      continue;
    }
    const code = codePart(trimmed, state);
    const tokens = code.match(/[A-Za-z_$][\w$]*/g) ?? [];
    let leadingClosers = 0;
    for (const token of tokens) {
      if (closers.has(token)) leadingClosers++;
      else break;
    }
    const closesParenFirst = parenDepth > 0 && /^[)\]}]/.test(code.trim());
    const lineIndent = parenDepth > 0
      ? Math.max(0, continuationIndent - (closesParenFirst ? 1 : 0))
      : Math.max(0, indent - leadingClosers);
    const isImportLike = /^(?:extern|import|export)\b/.test(code.trim());
    let opens = 0;
    let closes = 0;
    for (const token of tokens) {
      if (openers.has(token)) opens++;
      else if (closers.has(token)) closes++;
    }
    if (isImportLike) opens = 0;
    indent = Math.max(0, indent + opens - closes);
    if (parenDepth === 0) {
      let delta = 0;
      for (const char of code) {
        if (char === '(') delta++;
        else if (char === ')') delta = Math.max(0, delta - 1);
      }
      if (delta > 0) continuationIndent = lineIndent + 1;
      parenDepth = delta;
    } else {
      for (const char of code) {
        if (char === '(') parenDepth++;
        else if (char === ')') parenDepth = Math.max(0, parenDepth - 1);
      }
    }
    output.push(' '.repeat(lineIndent * 4) + normalizeSpacing(trimmed));
    blank = false;
  }
  while (output.length && output[output.length - 1] === '') output.pop();
  return output.length ? output.join(eol) + eol : '';
}
