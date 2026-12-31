export interface QuickFixMarker {
  line: number;
  column: number;
  message: string;
  code?: string;
  option?: string;
}

export interface QuickFixEdit {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  text: string;
}

export interface QuickFix {
  titleKey: 'quickFixSemicolon' | 'quickFixEndmodule' | 'quickFixDefault' | 'quickFixTimescale' | 'quickFixDeclare';
  titleValues?: Record<string, string>;
  edits: QuickFixEdit[];
  preferred?: boolean;
}

function codeLines(text: string) {
  return text.split(/\r?\n/).map(line => line.replace(/\/\/[^\r\n]*$/, '').replace(/\/\*.*?\*\//g, ' '));
}

function lineStart(line: number, column = 1): { line: number; column: number } {
  return { line, column };
}

export function quickFixesFor(text: string, marker: QuickFixMarker): QuickFix[] {
  const lines = text.split(/\r?\n/);
  const clean = codeLines(text);
  const fixes: QuickFix[] = [];
  const message = marker.message ?? '';
  const option = marker.option ?? marker.code ?? '';
  const messageLower = message.toLowerCase();
  const lineText = (line: number) => lines[line - 1] ?? '';
  const insertEndOfLine = (line: number, suffix: string): QuickFixEdit => {
    const content = lineText(line);
    let insertAt = content.length;
    const comment = content.indexOf('//');
    if (comment >= 0) insertAt = comment;
    const before = content.slice(0, insertAt).replace(/\s+$/, '');
    return {
      startLine: line, startColumn: before.length + 1,
      endLine: line, endColumn: before.length + 1,
      text: suffix,
    };
  };
  const previousNonEmpty = (from: number) => {
    for (let line = from; line >= 1; line--) if (lineText(line).trim()) return line;
    return 0;
  };

  if (/(?:expected|missing|require[sd]?)\s*['"`]?;|expected a semicolon|semicolon/i.test(message) || /semicolon/i.test(option)) {
    let target = marker.line;
    const current = lineText(target);
    if (!current.trim() || marker.column <= 1 || !current.slice(0, marker.column - 1).trim() || /;\s*(?:\/\/.*)?$/.test(current.trim())) {
      target = previousNonEmpty(Math.min(lines.length, marker.column <= 1 ? marker.line - 1 : marker.line));
    }
    if (target > 0 && !/;\s*(?:\/\/.*)?$/.test(lineText(target).trim())) {
      fixes.push({
        titleKey: 'quickFixSemicolon', preferred: true,
        edits: [insertEndOfLine(target, ';')],
      });
    }
  }

  if (/(?:expected|missing)\s*['"`]?endmodule|endmodule\s+(?:expected|required)|unexpected end of file/i.test(message) && !/\bendmodule\b/.test(clean.join('\n'))) {
    const end = text.endsWith('\n') ? '' : '\n';
    fixes.push({
      titleKey: 'quickFixEndmodule', preferred: true,
      edits: [{
        startLine: lines.length, startColumn: lineText(lines.length).length + 1,
        endLine: lines.length, endColumn: lineText(lines.length).length + 1,
        text: end + 'endmodule\n',
      }],
    });
  }

  if (/(?:case|default)/i.test(message + ' ' + option) && /(?:incomplete|missing|default|not all|full case)/i.test(message + ' ' + option)) {
    const stack: number[] = [];
    for (let line = 1; line <= Math.min(marker.line, clean.length); line++) {
      const content = clean[line - 1];
      const tokens = content.match(/\b(?:case|casez|casex|randcase|endcase)\b/g) ?? [];
      for (const token of tokens) {
        if (token === 'endcase') stack.pop();
        else stack.push(line);
      }
    }
    if (stack.length) {
      for (let line = Math.max(1, marker.line); line <= clean.length; line++) {
        if (/\bendcase\b/.test(clean[line - 1])) {
          const indent = /^\s*/.exec(lines[line - 1])?.[0] ?? '';
          fixes.push({
            titleKey: 'quickFixDefault',
            edits: [{
              startLine: line, startColumn: 1, endLine: line, endColumn: 1,
              text: indent + '    default: ;\n',
            }],
          });
          break;
        }
      }
    }
  }

  if (/timescale/i.test(message) && !/`timescale\b/.test(text)) {
    fixes.push({
      titleKey: 'quickFixTimescale',
      edits: [{ startLine: 1, startColumn: 1, endLine: 1, endColumn: 1, text: '`timescale 1ns / 1ps\n' }],
    });
  }

  const undeclared = /undeclared identifier\s+['"`]?([A-Za-z_][\w$]*)|identifier\s+['"`]?([A-Za-z_][\w$]*)['"`]?\s+(?:is\s+)?not declared/i.exec(message);
  if (undeclared) {
    const name = undeclared[1] ?? undeclared[2];
    if (name && !new RegExp(`\\b(?:wire|reg|logic|bit|input|output|inout|parameter|localparam|integer|int|byte|shortint|longint|genvar|time|real|string|tri|wand|wor|uwire)\\b[^;\\n]*\\b${name}\\b`).test(clean.join('\n'))) {
      let moduleLine = 0;
      for (let line = Math.min(marker.line, lines.length); line >= 1; line--) {
        if (/^\s*(?:module|macromodule)\b/.test(clean[line - 1])) { moduleLine = line; break; }
      }
      if (moduleLine) {
        let depth = 0;
        let headerEnd = 0;
        for (let line = moduleLine; line <= lines.length; line++) {
          for (const char of clean[line - 1]) {
            if (char === '(') depth++;
            else if (char === ')') depth = Math.max(0, depth - 1);
            else if (char === ';' && depth === 0) { headerEnd = line; break; }
          }
          if (headerEnd) break;
        }
        if (headerEnd) {
          fixes.push({
            titleKey: 'quickFixDeclare', titleValues: { name }, preferred: true,
            edits: [{
              startLine: headerEnd + 1, startColumn: 1, endLine: headerEnd + 1, endColumn: 1,
              text: `    logic ${name};\n`,
            }],
          });
        }
      }
    }
  }

  const seen = new Set<string>();
  return fixes.filter(fix => {
    const key = fix.titleKey + JSON.stringify(fix.edits);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
