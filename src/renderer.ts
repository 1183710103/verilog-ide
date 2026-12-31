import { diagnosticMessage } from './diagnostic-message';
import { bindTabs } from './tabs';
import { bindDiagnostics } from './diagnostics';
import { memoryEditor } from './memory-editor';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main.js';
import './style.css';
import { errorMessage, getLocale, isEnglish, localeStorageKey, message, setLocale, startupLocale, t, translate } from './i18n';
import type { Message, MessageKey } from './i18n';
import { compile, formatValue, parseValue, radixShort } from './design';
import type { Design, Logic, Part, Radix, Scope, Signal, Vector } from './design';
import type { BuildOptions, Desktop, Diagnostic, OpenResult, ProjectConfig, Source, VivadoResult } from './protocol';
import { Schematic } from './schematic';
import { bindPaletteEditor } from './palette-editor';
import type { Frame, Request, VcdResult } from './sim-worker';
import { defaultDelay } from './simulation';
import { criticalPath } from './critical-path';
import type { Duration } from './simulation';
import { Waveform } from './wave';
import { bindModulePath, createTab, fileKind, moduleRanges } from './source-editor';
import { formatVerilog } from './formatter';
import { parseVcd } from './vcd';
import { isTestbenchSource } from './testbench';
import { detectTopModules } from './top-module';
import { extractVerilogSymbols, isInsideCommentOrString, verilogDirectives, verilogKeywords, verilogSnippets, verilogSystemTasks } from './verilog-support';
import { quickFixesFor } from './quick-fixes';
import { bindSynthesisSettings } from './synthesis-settings';
import { bindWorkspace } from './workspace';

declare global {
  interface Window { desktop: Desktop; }
}
Object.assign(globalThis, { MonacoEnvironment: { getWorker: () => new Worker('./editor-worker.js') } });

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const input = (id: string) => el<HTMLInputElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const dialog = (id: string) => el<HTMLDialogElement>(id);
const on = (id: string, event: string, handler: () => void) => el(id).addEventListener(event, handler);
const workspace = bindWorkspace(el('workspace'), el('transport'));
const languageControl = button('interface-language');
const languageMenu = el('language-options');
const languageChoices = languageMenu.querySelectorAll('button');
let selectedMode: BuildOptions['mode'] = 'rtl';
const settings = bindSynthesisSettings(() => selectedMode, mode => {
  setModeTab(mode);
  persistSoon();
  inputsChanged();
}, () => {
  queueLint();
  persistSoon();
});
type SimulatorBackend = 'internal' | 'iverilog' | 'vivado';
const simulatorKey = 'verilog-ide-simulator-backend';
const simulatorSelect = select('simulator-backend');
let simulatorBackend: SimulatorBackend = 'internal';
try {
  const savedBackend = localStorage.getItem(simulatorKey);
  if (savedBackend === 'internal' || savedBackend === 'iverilog' || savedBackend === 'vivado') simulatorBackend = savedBackend;
} catch { /* Use built-in simulator by default. */ }
simulatorSelect.value = simulatorBackend;
simulatorSelect.onchange = () => {
  simulatorBackend = simulatorSelect.value as SimulatorBackend;
  try { localStorage.setItem(simulatorKey, simulatorBackend); } catch { /* Session only. */ }
  renderTabs();
  queueLint();
};

const sample = `module counter (
    input  logic       clk,
    input  logic       reset,
    input  logic       enable,
    input  logic [3:0] data_in,
    input  logic       drive,
    output logic [3:0] count,
    output wire  [3:0] data_out
);
    logic [3:0] next_count;
    assign next_count = count + 4'd1;

    always_ff @(posedge clk or posedge reset)
        if (reset) count <= 4'd0;
        else if (enable) count <= next_count;

    assign data_out = drive ? data_in : 4'bzzzz;
endmodule
`;

monaco.editor.defineTheme('workbench', {
  base: 'vs-dark', inherit: true,
  rules: [
    { token: 'keyword', foreground: 'C4A2FF' },
    ...['input', 'output', 'inout', 'wire', 'logic', 'reg', 'bit', 'int', 'integer', 'signed', 'unsigned', 'tri']
      .map(name => ({ token: 'keyword.' + name, foreground: '89BCFF' })),
    { token: 'number', foreground: 'F7BD83' },
    { token: 'identifier', foreground: 'E6EDF6' },
    { token: 'comment', foreground: '85AA9F' },
    { token: 'string', foreground: 'E9C28F' },
  ],
  colors: {
    'editor.background': '#10151e', 'editor.foreground': '#e6edf6',
    'editorLineNumber.foreground': '#7f91a8', 'editorLineNumber.activeForeground': '#e6edf6',
    'editor.lineHighlightBackground': '#1c293a', 'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#54e0be', 'editor.selectionBackground': '#284865',
    'editorBracketMatch.background': '#283b5166', 'editorBracketMatch.border': '#57708a',
  },
});
monaco.editor.defineTheme('workbench-light', {
  base: 'vs', inherit: true,
  rules: [
    { token: 'keyword', foreground: '7C3AED' },
    ...['input', 'output', 'inout', 'wire', 'logic', 'reg', 'bit', 'int', 'integer', 'signed', 'unsigned', 'tri']
      .map(name => ({ token: 'keyword.' + name, foreground: '1D4ED8' })),
    { token: 'number', foreground: 'B45309' },
    { token: 'identifier', foreground: '162232' },
    { token: 'comment', foreground: '5F7F74' },
    { token: 'string', foreground: '9A5B13' },
  ],
  colors: {
    'editor.background': '#ffffff', 'editor.foreground': '#162232',
    'editorLineNumber.foreground': '#6b7c93', 'editorLineNumber.activeForeground': '#162232',
    'editor.lineHighlightBackground': '#f0f5fb', 'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#087f6d', 'editor.selectionBackground': '#b9d9f5',
    'editorBracketMatch.background': '#d8e9f7', 'editorBracketMatch.border': '#7a9bbd',
  },
});
const themeKey = 'verilog-ide-theme';
let currentTheme: 'dark' | 'light' = 'dark';
try { if (localStorage.getItem(themeKey) === 'light') currentTheme = 'light'; } catch { /* Default dark. */ }
function applyTheme(theme: 'dark' | 'light') {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  monaco.editor.setTheme(theme === 'light' ? 'workbench-light' : 'workbench');
  try { localStorage.setItem(themeKey, theme); } catch { /* Session theme. */ }
}
applyTheme(currentTheme);
const editor = monaco.editor.create(el('editor'), {
  model: null, theme: currentTheme === 'light' ? 'workbench-light' : 'workbench', automaticLayout: true, fontSize: 13, lineHeight: 22,
  minimap: { enabled: false }, lineNumbersMinChars: 3, renderLineHighlight: 'all', glyphMargin: true,
  matchBrackets: 'near', guides: { indentation: false },
  fontFamily: 'Consolas, Liberation Mono, monospace', padding: { top: 9 }, scrollBeyondLastLine: false,
});
bindModulePath(editor, el('source-module'));
editor.onMouseDown(event => {
  if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
  const line = event.target.position?.lineNumber;
  const model = editor.getModel();
  const file = model ? [...files.values()].find(item => item.model === model) : undefined;
  if (file && line) toggleBreakpoint(file.source.id, line);
});
editor.addAction({
  id: 'workbench.toggleBreakpoint', label: t('toggleBreakpoint'),
  keybindings: [monaco.KeyCode.F9],
  run: target => {
    const position = target.getPosition();
    const model = target.getModel();
    const file = model ? [...files.values()].find(item => item.model === model) : undefined;
    if (file && position) toggleBreakpoint(file.source.id, position.lineNumber);
  },
});

const completionKinds: Record<string, monaco.languages.CompletionItemKind> = {
  module: monaco.languages.CompletionItemKind.Module,
  interface: monaco.languages.CompletionItemKind.Interface,
  package: monaco.languages.CompletionItemKind.Module,
  program: monaco.languages.CompletionItemKind.Module,
  class: monaco.languages.CompletionItemKind.Class,
  port: monaco.languages.CompletionItemKind.Variable,
  signal: monaco.languages.CompletionItemKind.Variable,
  parameter: monaco.languages.CompletionItemKind.Constant,
  typedef: monaco.languages.CompletionItemKind.TypeParameter,
  function: monaco.languages.CompletionItemKind.Function,
  task: monaco.languages.CompletionItemKind.Method,
};
function tokenAt(model: monaco.editor.ITextModel, position: monaco.Position) {
  const line = model.getLineContent(position.lineNumber);
  const column = position.column - 1;
  const pattern = /[$`A-Za-z_][\w$]*/g;
  for (const match of line.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (column >= start && column <= end) {
      return { token: match[0], range: { startLineNumber: position.lineNumber, startColumn: start + 1, endLineNumber: position.lineNumber, endColumn: end + 1 } };
    }
  }
  return undefined;
}
const systemTaskByName = new Map(verilogSystemTasks.map(task => [task.name, task]));
const directiveByName = new Map(verilogDirectives.map(item => [item.word, item]));
const keywordByName = new Map(verilogKeywords.map(item => [item.word, item]));

monaco.languages.registerCompletionItemProvider('verilog', {
  triggerCharacters: ['$', '`', '.'],
  provideCompletionItems(model, position) {
    const offset = model.getOffsetAt(position);
    if (isInsideCommentOrString(model.getValue(), offset)) return { suggestions: [] };
    const lineText = model.getLineContent(position.lineNumber);
    const before = lineText.slice(0, position.column - 1);
    const prefix = before.match(/[$`A-Za-z_][\w$]*$/)?.[0] ?? '';
    const startColumn = position.column - prefix.length;
    const range = { startLineNumber: position.lineNumber, startColumn, endLineNumber: position.lineNumber, endColumn: position.column };
    const suggestions: monaco.languages.CompletionItem[] = [];
    const seen = new Set<string>();
    const add = (item: monaco.languages.CompletionItem) => {
      const key = item.label + ':' + item.kind;
      if (seen.has(key)) return;
      seen.add(key);
      suggestions.push(item);
      return item;
    };
    const includeSystem = !prefix || prefix.startsWith('$');
    const includeDirectives = !prefix || prefix.startsWith('`');
    const includeLanguage = !prefix || !prefix.startsWith('$') && !prefix.startsWith('`');

    if (includeLanguage) {
      const symbols = new Map<string, ReturnType<typeof extractVerilogSymbols>[number]>();
      for (const symbol of extractVerilogSymbols(model.getValue())) symbols.set(symbol.name, symbol);
      for (const file of files.values()) {
        for (const symbol of extractVerilogSymbols(file.model.getValue())) {
          if (['module', 'interface', 'package', 'program', 'class'].includes(symbol.kind) && !symbols.has(symbol.name)) symbols.set(symbol.name, symbol);
        }
      }
      for (const symbol of symbols.values()) {
        if (symbol.kind === 'module' || symbol.kind === 'interface' || symbol.kind === 'package' || symbol.kind === 'program' || symbol.kind === 'class') continue;
        add({
          label: symbol.name, kind: completionKinds[symbol.kind] ?? monaco.languages.CompletionItemKind.Variable,
          insertText: symbol.name, detail: symbol.detail, sortText: '0_' + symbol.name,
          documentation: { value: '```verilog\n' + symbol.detail + '\n```' },
          range,
        });
      }
      for (const symbol of symbols.values()) {
        if (!['module', 'interface', 'package', 'program', 'class'].includes(symbol.kind)) continue;
        add({
          label: symbol.name, kind: completionKinds[symbol.kind] ?? monaco.languages.CompletionItemKind.Module,
          insertText: symbol.name, detail: symbol.detail, sortText: '1_' + symbol.name,
          documentation: { value: '```verilog\n' + symbol.detail + '\n```' },
          range,
        });
      }
      for (const snippet of verilogSnippets) {
        add({
          label: snippet.label, kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: snippet.insertText, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          detail: snippet.detail, sortText: '2_' + snippet.label,
          documentation: { value: snippet.detail + '\n\n```verilog\n' + snippet.insertText.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\}/g, '') + '\n```' },
          range,
        });
      }
      for (const keyword of verilogKeywords) {
        add({
          label: keyword.word, kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: keyword.word, detail: 'Verilog keyword', sortText: '3_' + keyword.word,
          documentation: { value: keyword.description }, range,
        });
      }
    }
    if (includeDirectives) {
      for (const directive of verilogDirectives) {
        add({
          label: directive.word, kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: directive.word, detail: 'Compiler directive', sortText: '2_' + directive.word,
          documentation: { value: directive.description }, range,
        });
      }
    }
    if (includeSystem) {
      for (const task of verilogSystemTasks) {
        add({
          label: task.name, kind: monaco.languages.CompletionItemKind.Function,
          insertText: task.name, detail: task.signature, sortText: '1_' + task.name,
          documentation: { value: '```verilog\n' + task.signature + '\n```\n\n' + task.description }, range,
        });
      }
    }
    return { suggestions };
  },
});

monaco.languages.registerHoverProvider('verilog', {
  async provideHover(model, position) {
    const offset = model.getOffsetAt(position);
    if (isInsideCommentOrString(model.getValue(), offset)) return null;
    const found = tokenAt(model, position);
    if (!found) return null;
    const contents: monaco.IMarkdownString[] = [];
    const live = await hoverValueAt(found.token, model, position);
    if (live) contents.push({ value: '**`' + found.token + '` = `' + live.value + '`**' + (live.path ? '  \n' + live.path : '') });
    const task = systemTaskByName.get(found.token);
    if (task) contents.push({ value: '```verilog\n' + task.signature + '\n```' }, { value: task.description });
    const directive = directiveByName.get(found.token);
    if (directive) contents.push({ value: '**' + directive.word + '** — ' + directive.description });
    const keyword = keywordByName.get(found.token);
    if (keyword) contents.push({ value: '**' + keyword.word + '** — ' + keyword.description });
    if (!task && !directive && !keyword) {
      const symbols = [...extractVerilogSymbols(model.getValue()), ...Array.from(files.values()).flatMap(file => extractVerilogSymbols(file.model.getValue()))];
      const symbol = symbols.find(item => item.name === found.token);
      if (symbol) contents.push({ value: '```verilog\n' + symbol.detail + '\n```' });
    }
    return contents.length ? { range: found.range, contents } : null;
  },
});

monaco.languages.registerSignatureHelpProvider('verilog', {
  signatureHelpTriggerCharacters: ['(', ','],
  provideSignatureHelp(model, position) {
    const offset = model.getOffsetAt(position);
    if (isInsideCommentOrString(model.getValue(), offset)) return null;
    const text = model.getValue().slice(0, offset);
    let depth = 0;
    let start = -1;
    for (let index = text.length - 1; index >= 0; index--) {
      const char = text[index];
      if (char === ')') depth++;
      else if (char === '(') {
        if (depth === 0) { start = index; break; }
        depth--;
      }
    }
    if (start < 0) return null;
    const name = text.slice(0, start).match(/([$`A-Za-z_][\w$]*)\s*$/)?.[1];
    const task = name ? systemTaskByName.get(name) : undefined;
    if (!task || !name) return null;
    const argsText = text.slice(start + 1);
    let activeParameter = 0;
    let parens = 0;
    for (const char of argsText) {
      if (char === '(' || char === '[' || char === '{') parens++;
      else if (char === ')' || char === ']' || char === '}') parens--;
      else if (char === ',' && parens === 0) activeParameter++;
    }
    const parameters = task.signature.replace(/^[^(]*\(/, '').replace(/\)\s*;?$/, '').split(',')
      .filter(Boolean).map(label => ({ label: label.trim() }));
    if (parameters.length) activeParameter = Math.min(activeParameter, parameters.length - 1);
    return { value: { signatures: [{ label: task.signature, documentation: task.description, parameters }], activeSignature: 0, activeParameter }, dispose() {} };
  },
});

monaco.languages.registerDocumentFormattingEditProvider('verilog', {
  provideDocumentFormattingEdits(model) {
    const formatted = formatVerilog(model.getValue());
    if (formatted === model.getValue()) return [];
    return [{ range: model.getFullModelRange(), text: formatted }];
  },
});

monaco.languages.registerCodeActionProvider('verilog', {
  provideCodeActions(model: monaco.editor.ITextModel, _range: monaco.Range, context: monaco.languages.CodeActionContext) {
    const actions: monaco.languages.CodeAction[] = [];
    const seen = new Set<string>();
    for (const marker of context.markers) {
      if (!marker.message) continue;
      const fixes = quickFixesFor(model.getValue(), {
        line: marker.startLineNumber, column: marker.startColumn,
        message: marker.message, code: typeof marker.code === 'string' ? marker.code : marker.code?.value,
      });
      for (const fix of fixes) {
        const key = fix.titleKey + JSON.stringify(fix.titleValues ?? {}) + JSON.stringify(fix.edits);
        if (seen.has(key)) continue;
        seen.add(key);
        const title = t(fix.titleKey, fix.titleValues ?? {});
        actions.push({
          title, kind: 'quickfix', isPreferred: fix.preferred,
          diagnostics: [marker],
          edit: {
            edits: fix.edits.map(edit => ({
              resource: model.uri,
              versionId: model.getVersionId(),
              textEdit: {
                range: new monaco.Range(edit.startLine, edit.startColumn, edit.endLine, edit.endColumn),
                text: edit.text,
              },
            })),
          },
        });
      }
    }
    return { actions, dispose() {} };
  },
}, { providedCodeActionKinds: ['quickfix'] });

// Monaco already contributes Cut, Copy and Paste to its editor context menu.
for (const [command, label, order] of [
  ['undo', 'undo', -2], ['redo', 'redo', -1], ['deleteRight', 'delete', 5], ['editor.action.selectAll', 'selectAll', 6],
] as const) {
  editor.addAction({
    id: 'workbench.' + command, label: t(label), contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: order,
    run: target => { target.focus(); target.trigger('contextMenu', command, null); },
  });
}
interface FileTab {
  source: Source;
  model: monaco.editor.ITextModel;
  saved: string;
  dirty: boolean;
  enabled: boolean;
  breakpointDecorations: string[];
  tab: ReturnType<typeof createTab>;
  view?: monaco.editor.ICodeEditorViewState | null;
}

interface SourceBreakpoint {
  id: number;
  fileId?: string;
  file: string;
  line: number;
  condition?: string;
}
let breakpoints: SourceBreakpoint[] = [];
let nextBreakpointId = 0;
function breakpointFile(bp: SourceBreakpoint) {
  if (bp.fileId) {
    const file = files.get(bp.fileId);
    if (file) return file.source.path ?? file.source.name;
  }
  return bp.file;
}
function refreshBreakpointDecorations(file: FileTab) {
  const lines = [...new Set(breakpoints.filter(bp => bp.fileId === file.source.id).map(bp => bp.line))].sort((a, b) => a - b);
  const decorations = lines.map(line => ({
    range: new monaco.Range(line, 1, line, 1),
    options: {
      glyphMarginClassName: 'breakpoint-glyph',
      glyphMarginHoverMessage: { value: t('breakpointAtLine', { line }) },
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    },
  }));
  file.breakpointDecorations = file.model.deltaDecorations(file.breakpointDecorations ?? [], decorations);
}
function refreshAllBreakpointDecorations() {
  for (const file of files.values()) {
    if (file.breakpointDecorations.length || breakpoints.some(bp => bp.fileId === file.source.id)) {
      refreshBreakpointDecorations(file);
    }
  }
}
function toggleBreakpoint(fileId: string, line: number) {
  const file = files.get(fileId);
  if (!file || line < 1) return;
  const index = breakpoints.findIndex(bp => bp.fileId === fileId && bp.line === line);
  if (index >= 0) {
    breakpoints.splice(index, 1);
    status(message('breakpointRemovedLine', { line }));
  } else {
    breakpoints.push({ id: ++nextBreakpointId, fileId, file: file.source.path ?? file.source.name, line });
    status(message('breakpointAddedLine', { line }));
  }
  refreshBreakpointDecorations(file);
  if (inspector === 'debug') renderDebugBreakpoints();
  if (debugSession) void syncDebugBreakpoints();
}
function findOpenFileForBreakpoint(path: string) {
  const normalized = normalizePath(path);
  const base = basename(path).toLowerCase();
  return [...files.values()].find(file => {
    const candidate = file.source.path ?? file.source.name;
    return normalizePath(candidate) === normalized || basename(candidate).toLowerCase() === base;
  });
}
const files = new Map<string, FileTab>();
let active: string;
let projectRoot: string | undefined;
let selectedTreePath: string | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const collapsedTrees = new Set<string>();
const warnedExternal = new Map<string, number>();
let pendingSimulation: Record<string, unknown> | undefined;
let revision = 0;
let lintGeneration = 0;
let lintDiagnostics: Diagnostic[] = [];
let synthesisDiagnostics: Diagnostic[] = [];
let lintTimer: ReturnType<typeof setTimeout>;
let lintBusy = false;
let lintQueued = false;
let synthesisBusy = false;
let synthesisQueued = false;
let logMode: 'lint' | 'synth' = 'lint';
let design: Design | undefined;
let externalSimulation = false;
let externalFrame: Frame | undefined;
const signalsById = new Map<string, Signal>();
let scopes: string[] = [];
let watched = new Set<string>();
const probes = new Map<string, Signal>();
const displayRadices = new Map<string, Radix>();
let chipType = '';
type Inspector = 'signals' | 'parts' | 'memory' | 'debug';
let inspector: Inspector = 'signals';
const selectInspector = bindTabs({ signals: 'show-signals', parts: 'show-parts', memory: 'show-memory', debug: 'show-debug' }, showInspector);
const palette = bindPaletteEditor(draw);
const clockOverrides = new Map<string, number>();
const cellDelays = new Map<string, number>();

const worker = new Worker('./sim-worker.js');
let version = 0;
let frame: Frame | undefined;
let pendingFrame: Frame | undefined;
let framePaint = 0;
let simulationError: Message | string = '';
let cursor = 0;
let viewStart = 0;
let stepPs = 50;
let period = 20;
let end = 2000;
let viewSpan = end;
const nsAt = (tick: number) => tick * stepPs / 1000;
const simTiming = () => ({ period, end });
const speed = input('speed');
const playbackProgress = el<HTMLProgressElement>('playback-progress');
function readPlaybackRate() {
  // Each half of the track spans one decade: 1 → 10 → 100 ns/s.
  const rate = Number((10 ** (speed.valueAsNumber / 50)).toFixed(2));
  const label = rate + ' ns/s';
  speed.style.setProperty('--fill', speed.value + '%');
  el('speed-label').textContent = label;
  speed.setAttribute('aria-valuetext', label);
  return rate;
}
let playbackRate = readPlaybackRate();
speed.oninput = () => { playbackRate = readPlaybackRate(); };
let playing = false;
let playTimer: ReturnType<typeof setInterval> | undefined;
let buildRevision = -1;
let builtMode: BuildOptions['mode'] | undefined;
const watchedSignals = () => [...watched].flatMap(id => probes.get(id) ?? signalsById.get(id) ?? []);
const radixFor = (signal: Signal): Radix => displayRadices.get(signal.id) ?? (signal.width === 1 ? 'bin' : 'hex');
const viewEnd = () => Math.min(end, viewStart + viewSpan);
const schematic = new Schematic(el('schematic'), handlePart,
  (signal, x, y, aliases) => signalMenu(signal, x, y, false, aliases),
  ratio => {
    for (const id of ['diagram-out', 'diagram-in', 'diagram-fit']) button(id).disabled = ratio === undefined;
    el('diagram-scale').textContent = ratio === undefined ? '—' : ratio < .01 ? '<1%' : Math.round(ratio * 100) + '%';
  },
);
const waveform = new Waveform(el('wave'), el('wave-scroll'), handleWave, zoomWave, openRadixMenu, signal => {
  setWatched(signal, false);
  renderInspector();
});

const radixLabels: Record<Radix, MessageKey> = { bin: 'binary', hex: 'hex', uint: 'unsigned', int: 'signed' };
function setDisplayRadix(signal: Signal, format: Radix) {
  displayRadices.set(signal.id, format);
  draw();
  renderInspector();
}
function openRadixMenu(signal: Signal, x: number, y: number) { signalMenu(signal, x, y, true); }

function setWatched(signal: Signal, watch: boolean) {
  if (watch) {
    if (!signalsById.has(signal.id)) probes.set(signal.id, signal);
    watched.add(signal.id);
  } else watched.delete(signal.id);
  draw();
  request();
}

function signalMenu(signal: Signal, x: number, y: number, radixOnly = false, aliases?: Signal[]) {
  if (!signal.bits) return;
  const menu = el('signal-menu');
  if (aliases && aliases.length > 1) {
    const variable = document.createElement('select');
    variable.setAttribute('aria-label', t('chooseWireSignal'));
    for (const alias of aliases) variable.add(new Option(alias.name, alias.id));
    variable.value = signal.id;
    variable.onchange = () => signalMenu(aliases.find(s => s.id === variable.value)!, x, y, radixOnly, aliases);
    menu.replaceChildren(variable);
  } else {
    const title = document.createElement('div');
    title.className = 'signal-menu-title';
    title.textContent = signal.name;
    menu.replaceChildren(title);
  }
  const action = (label: string, run: () => void, checked?: boolean) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemradio');
    if (checked !== undefined) item.setAttribute('aria-checked', String(checked));
    item.onclick = () => { menu.hidden = true; run(); };
    menu.append(item);
  };
  const added = watched.has(signal.id);
  if (!radixOnly) action(added ? t('unwatch') : t('watch'), () => {
    setWatched(signal, !added);
    renderInspector();
    if (!added) el('wave-scroll').scrollTop = el('wave-scroll').scrollHeight;
  });
  for (const [format, label] of Object.entries(radixLabels) as [Radix, MessageKey][]) action(t(label), () => {
    setDisplayRadix(signal, format);
  }, radixFor(signal) === format);
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
  menu.querySelector('button')?.focus();
}

document.addEventListener('pointerdown', event => {
  const menu = el('signal-menu');
  if (!menu.contains(event.target as Node)) menu.hidden = true;
});
document.addEventListener('keydown', event => {
  const menu = el('signal-menu');
  if (menu.hidden) return;
  if (event.key === 'Escape') menu.hidden = true;
  if (event.target instanceof HTMLSelectElement) return;
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const items = [...menu.querySelectorAll('button')];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
});

let statusContent: Message | string = message('ready');
function status(content: Message | string, error = false) {
  statusContent = content;
  el('status').textContent = el('status').title = translate(content);
  const key = typeof content === 'string' ? undefined : content.key;
  const success = key === 'synthDone' || key === 'savedFile' || key === 'ready';
  el('notice').dataset.tone = error ? 'error' : success ? 'success' : 'info';
}

function snapshotFor(list: FileTab[]) {
  return list.map(({ source, model }) => ({ ...source, text: model.getValue() }));
}
function snapshot() { return snapshotFor(enabledFiles()); }
function enabledFiles() { return [...files.values()].filter(file => file.enabled); }
function isTestbenchFile(file: FileTab) { return isTestbenchSource(file.source.name, file.model.getValue()); }
function synthesisFiles() { return enabledFiles().filter(file => !isTestbenchFile(file)); }
function synthesisSnapshot() { return snapshotFor(synthesisFiles()); }
function lintFiles() { return simulatorBackend === 'internal' ? synthesisFiles() : enabledFiles(); }
function addFile(source: Source) {
  const existing = [...files.values()].find(file => source.path && file.source.path === source.path);
  if (existing) return existing.source.id;
  const language = 'verilog';
  const model = monaco.editor.createModel(source.text, language, monaco.Uri.from({ scheme: 'hdl', path: '/' + source.id + '/' + source.name }));
  // Monaco treats module/endmodule as brackets. Keep their keyword colors in each file.
  model.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } });
  const file: FileTab = {
    source, model, saved: model.getValue(), dirty: false, enabled: true, breakpointDecorations: [],
    tab: createTab(source, () => switchTab(source.id), () => closeTab(file)),
  };
  files.set(source.id, file);
  el('tabs').append(file.tab.group);
  model.onDidChangeContent(() => {
    const dirty = model.getValueLength() !== file.saved.length || model.getValue() !== file.saved;
    if (dirty !== file.dirty) {
      file.dirty = dirty;
      file.tab.update(source.id === active, dirty);
    }
    inputsChanged();
  });
  return source.id;
}
function switchTab(id: string) {
  const next = files.get(id);
  if (!next) return;
  const current = files.get(active);
  if (current) current.view = editor.saveViewState();
  active = id;
  editor.setModel(next.model);
  if (next.view) editor.restoreViewState(next.view);
  renderTabs();
  next.tab.group.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function renderTabs() {
  for (const file of files.values()) file.tab.update(file.source.id === active, file.dirty);
  const topInput = input('top');
  if (topInput) {
    const detected = detectDesignTop();
    topInput.placeholder = detected ? `${t('autoTop')} · ${detected}` : t('autoTop');
  }
  if (document.getElementById('debug-top')) populateTopSelect('debug-top', false);
  if (document.getElementById('tb-top')) populateTopSelect('tb-top', false);
  renderTree();
  const current = files.get(active);
  el('source-language').hidden = el('source-path').hidden = !current;
  if (!current) return;
  const { name, path } = current.source;
  const kind = fileKind(name);
  el('source-filename').textContent = name;
  el('source-filename').title = path ?? name;
  el('source-language').textContent = kind === 'HDL' ? kind : kind.startsWith('S') ? 'SystemVerilog' : 'Verilog';
}
function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => { persistAll(); }, 400);
}
function persistAll() {
  try {
    localStorage.setItem('verilog-ide-settings-v1', JSON.stringify(settings.serialize()));
    localStorage.setItem('verilog-ide-session-v1', JSON.stringify({
      paths: [...files.values()].flatMap(file => file.source.path ? [file.source.path] : []),
      projectRoot,
      activeFile: files.get(active)?.source.path,
    }));
  } catch { /* Storage can be unavailable in private or restricted sessions. */ }
  const root = projectRoot;
  if (!root) return;
  const config: ProjectConfig = {
    version: 1,
    openFiles: [...files.values()].flatMap(file => file.source.path ? [file.source.path] : []),
    disabledFiles: [...files.values()].filter(file => !file.enabled).flatMap(file => file.source.path ? [file.source.path] : []),
    activeFile: files.get(active)?.source.path,
    settings: settings.serialize(),
    simulation: {
      stepPs, period, end, watched: [...watched],
      delays: Object.fromEntries(cellDelays), clocks: Object.fromEntries(clockOverrides),
      view: { start: viewStart, span: viewSpan },
    },
  };
  void window.desktop.saveProject(root, config).catch(() => { /* Project folder may be read-only. */ });
}
function disposeFile(file: FileTab) {
  if (breakpoints.some(bp => bp.fileId === file.source.id)) {
    breakpoints = breakpoints.filter(bp => bp.fileId !== file.source.id);
    if (debugSession) void syncDebugBreakpoints();
  }
  files.delete(file.source.id);
  file.tab.group.remove();
  file.model.dispose();
}
function closeTab(file: FileTab) {
  if (file.dirty && !window.confirm(t('discardFile', { name: file.source.name }))) return;
  const id = file.source.id;
  const before = [...files.keys()];
  disposeFile(file);
  if (active === id) {
    const index = before.indexOf(id);
    const next = before[index + 1] ?? before[index - 1];
    if (next) switchTab(next);
    else { active = ''; editor.setModel(null); renderTabs(); }
  }
  inputsChanged();
  persistSoon();
}
function renderSynthesisStatus() {
  const stale = !!design && buildRevision !== revision;
  const state = el('build-state');
  state.hidden = !!design && !stale;
  state.textContent = state.title = state.hidden ? '' : t(stale ? 'staleSynthesis' : 'unsynthesized');
  state.classList.toggle('stale', stale);
  el('scope-status').hidden = el('build-level').hidden = !design;
  el('build-level').textContent = design ? t(builtMode === 'gate' ? 'gate' : 'rtl') : '';
}

function renderPlaybackStatus() {
  const unavailable = !design || !!simulationError;
  button('play').disabled = button('rewind').disabled = unavailable;
  button('step').disabled = button('cycle').disabled = unavailable || playing;
  button('play').classList.toggle('playing', playing);
  const label = el('play-label');
  const action = t(playing ? 'pause' : 'run');
  if (label.textContent !== action) label.textContent = action;

  const group = el('simulation-state');
  group.hidden = !design;
  if (!design) return;
  const position = frame?.cursor ?? cursor;
  const state = simulationError ? 'unavailable' : playing ? 'running' : position >= end ? 'ended' : 'paused';
  if (group.dataset.state !== state || group.lang !== getLocale()) {
    const labels = { unavailable: 'simUnavailable', running: 'simRunning', ended: 'simEnded', paused: 'simPaused' } as const;
    group.dataset.state = state;
    group.lang = getLocale();
    el('simulation-label').textContent = t(labels[state]);
  }
}

function inputsChanged() {
  revision++;
  if (synthesisDiagnostics.length || lintDiagnostics.length) {
    synthesisDiagnostics = [];
    lintDiagnostics = [];
    refreshDiagnostics();
  }
  if (design && buildRevision !== revision) renderSynthesisStatus();
  queueLint();
}
async function save(as = false) {
  const file = files.get(active);
  if (!file) return;
  const text = file.model.getValue();
  try {
    const path = await window.desktop.save({ ...file.source, text }, as);
    if (!path || file.model.isDisposed()) return;
    file.source.path = path;
    file.source.name = path.split(/[\\/]/).at(-1)!;
    file.saved = text;
    file.dirty = file.model.getValue() !== text;
    await refreshFileStat(file);
    renderTabs();
    inputsChanged();
    persistSoon();
    status(message('savedFile', { name: file.source.name }));
  } catch (error) { status(errorMessage(error), true); }
}

let lintContent: Message | string = '';
function lintStatus(content: Message | string) {
  lintContent = content;
  const indicator = el('lint-status');
  const key = typeof content === 'string' ? '' : content.key;
  indicator.textContent = indicator.title = translate(content);
  indicator.classList.toggle('passed', key === 'lintPassed');
  indicator.classList.toggle('error', key === 'lintErrors' || key === 'lintFailed');
}
function queueLint() {
  ++lintGeneration;
  clearTimeout(lintTimer);
  lintQueued = false;
  if (lintDiagnostics.length) {
    lintDiagnostics = [];
    refreshDiagnostics();
  }
  if (!files.size) {
    lintStatus('');
    return;
  }
  if (!lintFiles().length) {
    lintStatus(message(files.size ? 'allFilesExcluded' : 'lintOff'));
    return;
  }
  if (!settings.liveLint) {
    lintStatus(message('lintOff'));
    return;
  }
  logMode = 'lint';
  lintStatus(message('lintPending'));
  lintTimer = setTimeout(() => { void lint(); }, 420);
}

async function lint() {
  if (!settings.liveLint) return;
  if (lintBusy) { lintQueued = true; return; }
  lintBusy = true;
  const generation = lintGeneration;
  lintStatus(message('lintRunning'));
  try {
    const result = await window.desktop.hdl(snapshotFor(lintFiles()), currentSynthesisOptions({ lint: settings.lint }), true);
    if (generation !== lintGeneration) return;
    lintDiagnostics = result.diagnostics;
    refreshDiagnostics();
    const errors = lintDiagnostics.filter(item => item.severity === 'error').length;
    lintStatus(errors ? message('lintErrors', { count: errors }) : !result.ok ? message('lintFailed')
      : result.diagnostics.length ? message('lintDiagnostics', { count: result.diagnostics.length }) : message('lintPassed'));
    if (logMode === 'lint') problems.setOutput(result);
  } catch (error) {
    if (generation === lintGeneration) { lintStatus(message('lintFailed')); status(errorMessage(error), true); }
  } finally {
    lintBusy = false;
    if (lintQueued) { lintQueued = false; void lint(); }
  }
}

const problems = bindDiagnostics(id => files.get(id)?.source.name ?? id, item => {
  if (!files.has(item.id)) return;
  switchTab(item.id);
  const position = { lineNumber: item.line, column: item.column };
  editor.setPosition(position);
  editor.revealPositionInCenter(position);
  editor.focus();
});

const markerSeverity = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  note: monaco.MarkerSeverity.Info,
};
function updateMarkers(diagnostics: Diagnostic[]) {
  const byFile = new Map<string, monaco.editor.IMarkerData[]>();
  for (const item of diagnostics) {
    const { id, line, column, severity } = item;
    if (!id) continue;
    const message = diagnosticMessage(item);
    const markers = byFile.get(id) ?? [];
    const word = files.get(id)?.model.getWordAtPosition({ lineNumber: line, column });
    markers.push({
      startLineNumber: line, endLineNumber: line, startColumn: column,
      endColumn: word?.endColumn ?? column + 1, message, severity: markerSeverity[severity],
      code: item.option ?? item.code, source: 'verilog-ide',
    });
    byFile.set(id, markers);
  }
  for (const [id, file] of files) monaco.editor.setModelMarkers(file.model, 'hdl', byFile.get(id) ?? []);
}

function refreshDiagnostics() {
  // Yosys infers columns from caret lines, so match repeated messages one
  // occurrence at a time and prefer slang's precise locations and codes.
  const key = (item: Diagnostic) =>
    JSON.stringify([item.id, item.line, item.severity, diagnosticMessage(item, 'en')]);
  const remaining = new Map<string, number>();
  for (const item of lintDiagnostics) {
    const k = key(item);
    remaining.set(k, (remaining.get(k) ?? 0) + 1);
  }
  const combined = [...lintDiagnostics];
  for (const item of synthesisDiagnostics) {
    const k = key(item);
    const count = remaining.get(k) ?? 0;
    if (count) remaining.set(k, count - 1);
    else combined.push(item);
  }
  updateMarkers(combined);
  problems.update(combined);
}

const memory = memoryEditor({
  pause: stop, ns: nsAt,
  go(time) {
    if (time > end) return false;
    stop();
    seek(time);
    return true;
  },
  ready: initial => !synthesisBusy && (initial || (!simulationError && frame?.version === version &&
    frame.cursor === cursor && frame.computed >= cursor)),
  deposit(events) { request({type:'deposits', events}); },
  apply(images) {
    if (synthesisBusy || buildRevision !== revision || builtMode !== selectedMode) { status(message('memoryStale'),true); return; }
    void synthesize(images);
  },
});
let activeSynthesisJob: string | undefined;
function detectedTops(list: FileTab[]) {
  return detectTopModules(list.map(file => ({ name: file.source.name, text: file.model.getValue() })));
}
function detectTestbenchTop() {
  return detectedTops(enabledFiles()).testbenchTop;
}
function detectDesignTop() {
  return detectedTops(synthesisFiles()).designTop;
}
function resolvedDesignTop() {
  return settings.options.top || detectDesignTop();
}
function currentSynthesisOptions(extra: Partial<BuildOptions> = {}): BuildOptions {
  return { ...settings.options, ...extra, top: resolvedDesignTop() ?? '' };
}
function populateTopSelect(id: 'debug-top' | 'tb-top', autoSelect = false) {
  const element = select(id);
  const info = detectedTops(enabledFiles());
  const previous = element.value;
  const groups: HTMLOptGroupElement[] = [];
  const tbSet = new Set(info.testbenchModules);
  const tbGroup = document.createElement('optgroup');
  tbGroup.label = t('testbenchModules');
  const designGroup = document.createElement('optgroup');
  designGroup.label = t('designModules');
  for (const module of info.modules) {
    const option = document.createElement('option');
    option.value = module;
    option.textContent = module;
    (tbSet.has(module) ? tbGroup : designGroup).append(option);
  }
  if (tbGroup.children.length) groups.push(tbGroup);
  if (designGroup.children.length) groups.push(designGroup);
  element.replaceChildren(...groups);
  const preferred = settings.vivadoTools.simTop || info.testbenchTop || info.designTop || info.modules[0] || '';
  const keep = !autoSelect && info.modules.includes(previous);
  element.value = keep ? previous : (info.modules.includes(preferred) ? preferred : info.modules[0] ?? '');
}

async function runExternalBehavioral(backend: 'iverilog' | 'vivado', baseDesign?: Design) {
  const top = settings.vivadoTools.simTop?.trim() || detectTestbenchTop() || resolvedDesignTop();
  if (!top) { status(message('missingSimTop'), true); return; }
  const simulator = t(backend === 'iverilog' ? 'simulatorIcarus' : 'simulatorVivado');
  status(message('externalSimRunning', { simulator }));
  const jobId = crypto.randomUUID();
  activeSynthesisJob = jobId;
  const result = await window.desktop.testbench(snapshot(), {
    backend, top, standard: settings.options.standard, includes: settings.options.includes,
    defines: settings.options.defines, parameters: settings.options.parameters,
    plusargs: [], timeoutMs: 5 * 60 * 1000, tools: settings.tools,
  }, jobId);
  problems.setOutput(result);
  if (result.logMessage && typeof result.logMessage !== 'string' && result.logMessage.key === 'jobCancelled') {
    status(message('synthCancelled'));
    return;
  }
  if (!result.ok) {
    problems.show('log');
    status(message('testbenchFailed'), true);
    return;
  }
  const name = result.vcdFileName ?? `${top}.vcd`;
  if (!result.vcd) {
    problems.show('log');
    status(message('externalSimNoVcd', { simulator }), true);
    return;
  }
  displayVcd(result.vcd, name, baseDesign);
  status(message('externalSimDone', { simulator, name }));
}

async function synthesize(images?: BuildOptions['images']) {
  if (!enabledFiles().length) { status(message('allFilesExcluded'), true); return; }
  const backend = simulatorBackend;
  if (!synthesisFiles().length) {
    if (backend !== 'internal') { await runExternalBehavioral(backend, undefined); return; }
    status(message('noSynthesizableFiles'), true);
    return;
  }
  if (!images && memory.changed() && !window.confirm(t('memoryReset'))) {
    if (builtMode) setModeTab(builtMode);
    return;
  }
  if (synthesisBusy) { synthesisQueued = true; return; }
  const currentOptions = currentSynthesisOptions();
  if (images) currentOptions.images = images;
  const started = revision;
  const jobId = crypto.randomUUID();
  activeSynthesisJob = jobId;
  synthesisBusy = true;
  const synthLabel = button('synthesize').querySelector<HTMLElement>('[data-i18n]');
  if (synthLabel) synthLabel.textContent = t('cancel');
  el('schematic').setAttribute('aria-busy', 'true');
  logMode = 'synth';
  status(message('synthRunning'));
  try {
    const result = await window.desktop.hdl(synthesisSnapshot(), currentOptions, false, jobId);
    if (synthesisQueued) return;
    if (started !== revision) { status(message('synthInputsChanged')); return; }
    if (!result.ok && result.logMessage && typeof result.logMessage !== 'string' && result.logMessage.key === 'jobCancelled') {
      problems.setOutput(result);
      status(message('synthCancelled'));
      return;
    }
    problems.setOutput(result);
    synthesisDiagnostics = result.diagnostics;
    refreshDiagnostics();
    if (!result.ok || !result.netlist || !result.top) {
      problems.show(result.diagnostics.length ? 'diagnostics' : 'log');
      status(message('synthFailed'), true);
      return;
    }
    const nextDesign = compile(result.netlist, result.top, result.sourceNetlist);
    const sameTop = nextDesign.root === design?.root && !simulationError;
    stop();
    externalSimulation = false;
    externalFrame = undefined;
    design = nextDesign;
    resetSignalTree(nextDesign);
    if (images) cursor = viewStart = 0;
    memory.load(design.memories ?? [], images);
    for (const id of probes.keys()) displayRadices.delete(id);
    probes.clear();
    buildRevision = revision;
    builtMode = currentOptions.mode;
    scopes = [design.root];
    if (sameTop) watched = new Set([...watched].filter(id => signalsById.get(id)?.bits));
    else {
      watched = new Set(design.signals.filter(signal => signal.direction && (signal.editable || !signal.name.includes('.'))).slice(0, 16).map(signal => signal.id));
      cursor = viewStart = 0; viewSpan = end;
      clockOverrides.clear(); cellDelays.clear();
      displayRadices.clear();
    }
    let applySimulation = false;
    if (pendingSimulation) {
      const saved = pendingSimulation as { watched?: unknown; delays?: Record<string, unknown>; clocks?: Record<string, unknown>; view?: { start?: unknown; span?: unknown } };
      if (Array.isArray(saved.watched)) {
        const valid = saved.watched.filter((id): id is string => typeof id === 'string' && !!signalsById.get(id)?.bits);
        if (valid.length) watched = new Set(valid);
      }
      if (saved.delays && typeof saved.delays === 'object') {
        cellDelays.clear();
        const types = new Set(design.cells.map(cell => cell.type));
        for (const [type, value] of Object.entries(saved.delays)) if (types.has(type) && typeof value === 'number') cellDelays.set(type, value);
      }
      if (saved.clocks && typeof saved.clocks === 'object') {
        clockOverrides.clear();
        for (const [id, value] of Object.entries(saved.clocks)) if (signalsById.has(id) && typeof value === 'number') clockOverrides.set(id, value);
      }
      if (saved.view && Number.isSafeInteger(saved.view.start) && Number.isSafeInteger(saved.view.span)) {
        viewSpan = Math.max(1, Math.min(end, saved.view.span as number));
        viewStart = Math.max(0, Math.min(end - viewSpan, saved.view.start as number));
      }
      pendingSimulation = undefined;
      applySimulation = true;
    }
    frame = undefined;
    chipType = ''; simulationError = '';
    renderSynthesisStatus();
    renderInspector();
    showScope();
    updateNavigation();
    draw();
    if (backend !== 'internal') {
      pendingSimulation = undefined;
      await runExternalBehavioral(backend, nextDesign);
      return;
    }
    request({ type: 'load', design, timing: simTiming() });
    if (applySimulation) {
      if (cellDelays.size) request({ type: 'delays', values: Object.fromEntries(cellDelays) });
      for (const [id, value] of clockOverrides) request({ type: 'clock', id, period: value });
    }
    status(message('synthDone', { count: design.cells.length }));
  } catch (error) {
    if (synthesisQueued) return;
    const detail = errorMessage(error);
    problems.setOutput(typeof detail === 'string' ? { log: detail } : { log: '', logMessage: detail });
    problems.show('log');
    status(detail, true);
  } finally {
    synthesisBusy = false;
    activeSynthesisJob = undefined;
    if (synthLabel) synthLabel.textContent = t('synthesize');
    button('synthesize').disabled = false;
    if (synthesisQueued) {
      synthesisQueued = false;
      void synthesize();
    } else {
      // A saved template can target a different level from the stale diagram.
      // Keep it selected so the user can fix and rerun a failed custom script.
      if (builtMode && buildRevision === revision && selectedMode !== builtMode) setModeTab(builtMode);
      el('schematic').setAttribute('aria-busy', 'false');
    }
  }
}

const signalGlyphs = {
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6h5',
  input: 'M15 3h6v18h-6M3 12h12m-5-5 5 5-5 5',
  output: 'M9 3H3v18h6M9 12h12m-5-5 5 5-5 5',
  module: 'm12 2 5 3-5 3-5-3zM7 5v6l5 3 5-3V5m-5 3v6M7 10l-5 3 5 3 5-3 5 3 5-3-5-3M2 13v6l5 3 5-3 5 3 5-3v-6M7 16v6m5-8v5m5-3v6',
} as const;

function signalIcon(kind: keyof typeof signalGlyphs) {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('class', kind === 'module' ? 'module-icon' : 'signal-icon ' + kind);
  icon.setAttribute('viewBox', '0 0 24 24');
  if (kind === 'module') icon.setAttribute('aria-hidden', 'true');
  else {
    icon.setAttribute('role', 'img');
    icon.setAttribute('aria-label', t(kind));
    const title = document.createElementNS(namespace, 'title');
    title.textContent = t(`${kind}Signal`);
    icon.append(title);
  }
  const shape = document.createElementNS(namespace, 'path');
  shape.setAttribute('d', signalGlyphs[kind]);
  icon.append(shape);
  return icon;
}

const signalValues = new Map<Signal, HTMLSpanElement>();

function updateSignalValues() {
  if (inspector !== 'signals') return;
  for (const [signal, label] of signalValues) {
    const bits = frame && shownValue(signal, frame.cursor);
    const text = bits ? formatValue(bits, radixFor(signal)) : '—';
    if (label.textContent !== text) label.textContent = label.title = text;
  }
}

interface SignalGroup {
  path: string;
  name: string;
  signals: Signal[];
  children: SignalGroup[];
  expanded: boolean;
}

let signalRoot: SignalGroup | undefined;
let searchRoot: SignalGroup | undefined;
let lastFilter = '';

function resetSignalTree(next: Design) {
  signalValues.clear();
  signalsById.clear();
  for (const signal of next.signals) signalsById.set(signal.id, signal);
  el('signals').replaceChildren();
  // IDs encode path segments, including instance names that contain dots.
  const groups = new Map<string, SignalGroup>();
  for (const scope of next.scopes) {
    const path: string[] = JSON.parse(scope.id);
    const group: SignalGroup = {
      path: scope.label, name: path.pop()!, children: [], expanded: scope.id === next.root,
      // Scope IDs also include declarations optimized out of the diagram.
      signals: scope.signalIds.map(id => signalsById.get(id)!),
    };
    groups.set(scope.id, group);
    groups.get(JSON.stringify(path))?.children.push(group);
  }
  signalRoot = groups.get(next.root);
  searchRoot = undefined;
  lastFilter = '';
}

function filterGroup(group: SignalGroup, filter: string): SignalGroup[] {
  const signals = group.path.toLowerCase().includes(filter) ? group.signals
    : group.signals.filter(s => s.name.toLowerCase().includes(filter));
  const children = group.children.flatMap(child => filterGroup(child, filter));
  return signals.length || children.length ? [{ ...group, signals, children, expanded: true }] : [];
}

function signalCount(group: SignalGroup): number {
  return group.children.reduce((sum, child) => sum + signalCount(child), group.signals.length);
}

function renderSignalTree(focus?: SignalGroup) {
  signalValues.clear();
  const list = el('signals');
  let target: HTMLButtonElement | undefined;
  function branch(group: SignalGroup, depth: number) {
    const item = document.createElement('li');
    item.className = 'signal-group';
    item.style.setProperty('--indent', Math.min(depth * 10, 36) + 'px');
    const toggle = document.createElement('button');
    toggle.className = 'scope-toggle';
    toggle.title = group.path;
    const name = document.createElement('span');
    name.className = 'group-name';
    name.textContent = group.name;
    const count = document.createElement('span');
    count.className = 'group-count';
    count.textContent = String(group.signals.length);
    toggle.append(signalIcon('module'), name, count);
    toggle.setAttribute('aria-expanded', String(group.expanded));
    toggle.onclick = () => {
      group.expanded = !group.expanded;
      renderSignalTree(group);
    };
    if (focus === group) target = toggle;
    item.append(toggle);
    if (group.expanded) {
      const rows = document.createElement('ul');
      for (const signal of group.signals) rows.append(signalRow(signal));
      for (const child of group.children) rows.append(branch(child, depth + 1));
      item.append(rows);
    }
    return item;
  }
  const root = lastFilter ? searchRoot : signalRoot;
  list.replaceChildren(...(root ? [branch(root, 0)] : []));
  el('no-signals').hidden = !lastFilter || !!root;
  updateSignalValues();
  target?.focus({ preventScroll: true });
}

function signalRow(signal: Signal) {
  const li = document.createElement('li');
  li.className = 'signal-row';
  const control = document.createElement('button');
  control.disabled = !signal.bits;
  control.className = 'signal-control';
  if (!signal.bits) control.title = t('unobservable');
  const name = document.createElement('span');
  name.className = 'signal-name';
  name.title = signal.name;
  name.textContent = JSON.parse(signal.id).at(-1);
  const value = document.createElement('span');
  value.className = 'signal-value';
  value.textContent = '—';
  if (signal.bits) signalValues.set(signal, value);
  const tag = document.createElement('span');
  tag.className = 'tag';
  const kind = signal.clock ? 'clock' : signal.direction;
  if (kind === 'clock' || kind === 'input' || kind === 'output') control.append(signalIcon(kind));
  const watchMark = document.createElement('span');
  watchMark.className = 'watch-mark';
  if (signal.bits) watchMark.title = t('watchToggle');
  watchMark.setAttribute('aria-hidden', 'true');
  tag.textContent = String(signal.width);
  if (kind === 'inout') name.title = signal.name + ' · ' + t('bidirectional');
  control.prepend(watchMark);
  control.append(name, tag, value);
  const updateWatch = () => {
    const active = watched.has(signal.id);
    control.setAttribute('aria-pressed', String(active));
    watchMark.dataset.state = signal.bits ? (active ? 'added' : 'available') : 'unavailable';
  };
  updateWatch();
  control.onclick = () => { setWatched(signal, !watched.has(signal.id)); updateWatch(); };
  li.append(control);
  if (signal.bits) {
    const display = document.createElement('button');
    display.type = 'button';
    display.className = 'radix-chip';
    display.textContent = radixShort[radixFor(signal)];
    display.setAttribute('aria-label', t('signalRadix', { name: signal.name }));
    display.onclick = () => {
      const rect = display.getBoundingClientRect();
      openRadixMenu(signal, rect.left, rect.bottom);
    };
    li.append(display);
  }
  return li;
}

function showInspector(tab: Inspector) {
  inspector = tab;
  selectInspector(tab);
  renderInspector();
}

function renderInspector() {
  const count = el('inspector-count');
  count.title = t(inspector === 'parts' ? 'totalParts' : inspector === 'signals' ? 'signals' : 'memories');
  if (inspector === 'memory') {
    count.textContent = String(design?.memories?.length ?? 0);
    return;
  }
  if (inspector === 'debug') {
    count.textContent = debugSession ? '●' : '—';
    count.title = debugSession ? t('debugStarted') : t('debugTab');
    renderDebugBreakpoints();
    renderDebugWatch();
    setDebugControls();
    return;
  }
  if (inspector === 'signals') {
    const filter = input('signal-filter').value.trim().toLowerCase();
    if (filter !== lastFilter) {
      lastFilter = filter;
      searchRoot = filter && signalRoot ? filterGroup(signalRoot, filter)[0] : undefined;
    }
    const matches = searchRoot ? signalCount(searchRoot) : 0;
    count.textContent = String(filter ? matches : design?.signals.length ?? 0);
    renderSignalTree();
    return;
  }

  // Rows group by type, but the badge counts every instance in the design.
  const cells = design?.cells ?? [];
  count.textContent = String(cells.length);
  button('zero-delays').disabled = button('reset-delays').disabled = !cells.length;
  const partCounts = new Map<string, number>();
  for (const cell of cells) partCounts.set(cell.type, (partCounts.get(cell.type) ?? 0) + 1);
  el('parts').replaceChildren(...[...partCounts].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => {
    const li = document.createElement('li');
    li.className = 'part-row';
    const control = document.createElement('button');
    control.title = type;
    const label = document.createElement('span');
    label.className = 'part-name'; label.textContent = type;
    const quantity = document.createElement('span');
    quantity.className = 'part-quantity';
    quantity.textContent = String(count);
    control.append(label, quantity);
    control.setAttribute('aria-pressed', String(chipType === type));
    control.onclick = () => {
      chipType = chipType === type ? '' : type;
      const existing = design?.scopes.find(scope => scope.id === scopes.at(-1));
      const containing = chipType && !existing?.parts.some(part => part.type === chipType) && design?.scopes.find(scope => scope.parts.some(part => part.type === chipType));
      if (containing) {
        const path = JSON.parse(containing.id) as string[];
        scopes = path.map((_, index) => JSON.stringify(path.slice(0, index + 1)));
        showScope();
      }
      renderInspector(); draw();
    };
    const delay = document.createElement('input');
    delay.type = 'number'; delay.min = '0'; delay.max = '10000'; delay.step = '1';
    delay.value = String(cellDelays.get(type) ?? defaultDelay(type));
    delay.setAttribute('aria-label', t('componentDelay', { type }));
    delay.onchange = () => {
      if (!delay.checkValidity() || delay.value === '') { delay.reportValidity(); delay.value = String(cellDelays.get(type) ?? defaultDelay(type)); return; }
      cellDelays.set(type, delay.valueAsNumber);
      refreshCriticalPath();
      simulationError = '';
      request({ type: 'delay', cell: type, delay: delay.valueAsNumber });
    };
    li.append(control, delay);
    return li;
  }));
}

function showScope() {
  if (!design) return;
  const path = el('scope-path');
  const icon = el('source-path').querySelector('.path-box')!.cloneNode(true);
  path.replaceChildren(icon, ...scopes.map((id, index) => {
    const element = document.createElement(index === scopes.length - 1 ? 'span' : 'button');
    element.textContent = (JSON.parse(id) as string[]).at(-1)!;
    element.title = element.textContent;
    if (element instanceof HTMLButtonElement) element.onclick = () => { scopes = scopes.slice(0, index + 1); showScope(); };
    else element.setAttribute('aria-current', 'location');
    return element;
  }));
  path.scrollLeft = path.scrollWidth;
  const scope = design.scopes.find(item => item.id === scopes.at(-1))!;
  el('scope-name').textContent = el('scope-name').title = scope.label;
  schematic.show(scope, scope.signalIds.map(id => signalsById.get(id)!), design.scopes);
  refreshCriticalPath();
}

function formatDelay(ticks: number) {
  const ps = ticks * stepPs;
  return ps >= 1000 ? ps / 1000 + ' ns' : ps + ' ps';
}

// Only scope, netlist and cell delay changes require a new timing graph.
let analysis: ReturnType<typeof criticalPath> | undefined;
function refreshCriticalPath() {
  const scope = design?.scopes.find(item => item.id === scopes.at(-1));
  analysis = design && scope ? criticalPath(design, scope, cellDelays) : undefined;
  if (analysis) schematic.setArrivals(analysis.arrivals, formatDelay);
  renderCriticalPath();
}

function renderCriticalPath() {
  const toggle = button('critical-path');
  const label = el('critical-delay');
  toggle.disabled = !design;
  label.hidden = !design || toggle.getAttribute('aria-pressed') !== 'true';
  const result = analysis;
  if (!result || label.hidden) { schematic.setCriticalPath(); return; }
  if ('path' in result) {
    const { ticks, steps } = result.path;
    label.textContent = t('criticalPath') + ' · ' + formatDelay(ticks);
    label.title = t('pathTicks', { count: ticks }) + '\n' + steps.join(' → ');
    schematic.setCriticalPath(result.path);
  } else {
    label.textContent = label.title = translate(result.message);
    if (result.feedback) {
      const detail = document.createElement('span');
      detail.className = 'feedback-detail';
      detail.textContent = t('feedbackLoop', { path: result.feedback.loop.join(' → ') }) + '\n'
        + t('feedbackEndpoint', { name: result.feedback.endpoint });
      label.title += '\n' + detail.textContent;
      label.append(detail);
    }
    schematic.setCriticalPath();
  }
}

function downloadFile(name: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function bindWorker() {
  worker.onmessage = ({ data }: MessageEvent<Frame | VcdResult>) => {
    if ('type' in data && data.type === 'vcd') {
      if (data.version !== version) return;
      if (!data.content) { status(message('vcdFailed'), true); return; }
      downloadFile(data.name, data.content);
      status(message('vcdExported', { name: data.name }));
      return;
    }
    const frameData = data as Frame;
    if (frameData.version !== version) return;
    pendingFrame = frameData;
    if (framePaint) return;
    framePaint = requestAnimationFrame(() => {
      framePaint = 0;
      if (!pendingFrame || pendingFrame.version !== version) return;
      frame = pendingFrame;
      updateSignalValues();
      pendingFrame = undefined;
      if (frame.error) { stop(); simulationError = frame.error; status(frame.error, true); }
      draw();
    });
  };
  worker.onerror = event => {
    stop();
    simulationError = event.message || message('simWorkerFailed');
    renderPlaybackStatus();
    status(simulationError, true);
  };
}

function request(mutation?: Request['mutation']) {
  if (!design || externalSimulation) return;
  const data: Request = { version: ++version, mutation, view: {
    cursor, start: viewStart, end: viewEnd(), watched: watchedSignals().map(({ id, bits }) => ({ id, bits })),
  } };
  worker.postMessage(data);
}
function draw() {
  memory.update(frame);
  const displayCursor = frame?.cursor ?? cursor;
  const values = frame?.values ?? [];
  schematic.update(values, palette, radixFor, chipType);
  waveform.update({ signals: watchedSignals(), start: viewStart, end: viewEnd(), cursor: displayCursor, stepPs, frame, palette, radixFor });
  const now = String(nsAt(displayCursor));
  const total = ` / ${nsAt(end)} ns`;
  el('current-time').textContent = now;
  el('total-time').textContent = total;
  el('simulation-time').textContent = now + total;
  const progress = displayCursor / end;
  playbackProgress.value = progress;
  el('range-cursor').style.left = (100 * progress) + '%';
  renderPlaybackStatus();
  el('preview').textContent = !design ? '' : simulationError ? t('simUnavailable') : (frame?.computed ?? -1) < viewEnd()
    ? t('computing', { time: Math.max(0, nsAt(frame?.computed ?? 0)) })
    : t('computed', { time: nsAt(Math.min(end, frame!.computed)) });
}

function updateNavigation() {
  const band = el('range-window');
  band.style.left = (100 * viewStart / end) + '%';
  band.style.width = (100 * viewSpan / end) + '%';
  for (const [control, position, min, max] of [
    [band, viewStart, 0, end - viewSpan], [el('range-start'), viewStart, 0, viewEnd() - 1],
    [el('range-end'), viewEnd(), viewStart + 1, end],
  ] as const) {
    control.setAttribute('aria-valuemin', String(nsAt(min)));
    control.setAttribute('aria-valuemax', String(nsAt(max)));
    control.setAttribute('aria-valuenow', String(nsAt(position)));
    control.setAttribute('aria-valuetext', nsAt(position) + ' ns');
  }
  el('range-label').textContent = `${nsAt(viewStart)}–${nsAt(viewEnd())} ns`;
}
function setView(start: number, span: number) {
  viewSpan = Math.max(1, Math.min(end, Math.round(span)));
  viewStart = Math.max(0, Math.min(end - viewSpan, Math.round(start)));
  updateNavigation();
  frame = frame && { ...frame, waves: externalSimulation ? frame.waves : {} };
  draw();
  request();
}
function bindWaveRange() {
  const track = el('wave-range');
  let drag: { handle: string; x: number; start: number; finish: number } | undefined;
  const adjust = (handle: string, start: number, finish: number, delta: number) => {
    if (handle === 'range-start') {
      const next = Math.max(0, Math.min(finish - 1, start + delta));
      setView(next, finish - next);
    } else if (handle === 'range-end') setView(start, Math.max(1, Math.min(end - start, finish + delta - start)));
    else setView(start + delta, finish - start);
  };
  track.onpointerdown = event => {
    if (event.button !== 0) return;
    const handle = (event.target as HTMLElement).id;
    if (handle === track.id) return;
    drag = { handle, x: event.clientX, start: viewStart, finish: viewEnd() };
    track.setPointerCapture(event.pointerId);
  };
  track.onpointermove = event => {
    if (!drag || !track.hasPointerCapture(event.pointerId)) return;
    adjust(drag.handle, drag.start, drag.finish, Math.round((event.clientX - drag.x) * end / Math.max(1, track.clientWidth)));
  };
  track.onlostpointercapture = () => { drag = undefined; };
  track.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    adjust((event.target as HTMLElement).id, viewStart, viewEnd(), (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? period : 1));
  };
}
function zoomWave(scale: number, anchor?: number) {
  const focal = anchor ?? (cursor >= viewStart && cursor <= viewEnd() ? cursor : Math.round((viewStart + viewEnd()) / 2));
  const next = Math.max(1, Math.min(end, Math.round(viewSpan * scale)));
  if (next !== viewSpan) setView(focal - (focal - viewStart) * next / viewSpan, next);
}
function focusCursor() {
  if (button('follow').getAttribute('aria-pressed') !== 'true' || (cursor >= viewStart && cursor < viewEnd())) return;
  viewStart = Math.max(0, Math.min(end - viewSpan, cursor - Math.floor(viewSpan * .2)));
  updateNavigation();
}
function seek(time: number) {
  cursor = Math.max(0, Math.min(end, time));
  focusCursor();
  if (externalSimulation && design && externalFrame) {
    frame = { ...externalFrame, cursor, values: sampleExternalValues(design, externalFrame, cursor) };
    updateSignalValues();
    draw();
    return;
  }
  request();
}
function stop() {
  playing = false;
  clearInterval(playTimer);
  renderPlaybackStatus();
}
function toggleRun() {
  if (playing) { stop(); return; }
  if (!design || simulationError) return;
  if (cursor >= end) seek(0);
  playing = true;
  renderPlaybackStatus();
  let last = performance.now();
  let accruedPs = 0;
  playTimer = setInterval(() => {
    const now = performance.now();
    accruedPs += (now - last) * playbackRate;
    last = now;
    if (frame?.cursor !== cursor || frame.computed < cursor) return;
    if (cursor >= end) { stop(); return; }
    const ticks = Math.floor(accruedPs / stepPs);
    if (ticks) {
      accruedPs -= ticks * stepPs;
      seek(cursor + ticks);
    }
  }, 30);
}

function shownValue(signal: Signal, time: number) {
  if (!frame || frame.computed < time) return undefined;
  const bits = signal.bits ?? [];
  if (frame.cursor === time && (frame.values.length || bits.every(bit => typeof bit !== 'number'))) {
    return bits.map(bit => typeof bit === 'number' ? frame!.values[bit] : bit);
  }
  return frame.waves[signal.id]?.findLast(change => change.time <= time)?.value;
}
function editStart(time: number, duration: Duration) {
  return duration === 'period' ? time - time % period : time;
}
function submitEdit(signal: Signal, time: number, value: Vector, duration: Duration) {
  const start = editStart(time, duration);
  cursor = Math.min(cursor, start);
  focusCursor();
  simulationError = '';
  request({ type: 'edit', id: signal.id, time, value, duration });
  status(message('stimulusUpdated', { name: signal.name, time: nsAt(start) }));
}
function handlePart(part: Part, alternate: boolean) {
  if (part.child && alternate && memory.openScope(part.child)) {
    workspace.revealInspector();
    showInspector('memory');
    return;
  }
  if (part.child) { scopes.push(part.child); showScope(); return; }
  const signal = part.signal ? signalsById.get(part.signal) : undefined;
  if (!signal?.editable || simulationError) return;
  if (signal.clock) { showClock(signal); return; }
  const time = cursor;
  const value = shownValue(signal, time);
  if (signal.width === 1 && !alternate && value) submitEdit(signal, time, [value[0] === '1' ? '0' : '1'], 'end');
  else showValue(signal, time, 'end', true, value);
}
function handleWave(time: number, signal?: Signal, alternate = false) {
  if (!design || simulationError || playing) return;
  if (!signal?.editable || signal.clock) { if (!alternate) seek(time); return; }
  const duration = select('duration').value as Duration;
  const value = shownValue(signal, time);
  if (!alternate && signal.width === 1 && value) submitEdit(signal, time, [value[0] === '1' ? '0' : '1'], duration);
  else showValue(signal, time, duration, false, value);
}

let editing: { signal: Signal; time: number; diagram: boolean; changedRadix: boolean } | undefined;
let valueBase: Radix = 'bin';
const stimulusInput = input('value-input');
const durationControl = select('value-duration');

function previewStimulus() {
  if (!editing) return;
  el('value-error').textContent = '';
  try {
    const bits = parseValue(stimulusInput.value, editing.signal.width, valueBase);
    el('value-binary').textContent = formatValue(bits, 'bin');
  } catch {
    el('value-binary').textContent = '—';
  }
}

function previewDuration() {
  if (!editing) return;
  const duration = durationControl.value as Duration;
  const start = editStart(editing.time, duration);
  const stop = duration === 'end' ? end : Math.min(end, start + (duration === 'period' ? period : 1));
  el('value-range').textContent = (start === stop ? nsAt(start) : nsAt(start) + '–' + nsAt(stop)) + ' ns';
}

function showValue(signal: Signal, time: number, duration: Duration, diagram: boolean, value?: Vector) {
  editing = { signal, time, diagram, changedRadix: false };
  el('value-name').title = el('value-name').textContent = signal.name;
  el('value-width').textContent = signal.width + ' bit';
  el('value-time').textContent = nsAt(time) + ' ns';
  durationControl.disabled = diagram;
  durationControl.value = duration;
  valueBase = value?.some(bit => bit === 'x' || bit === 'z') ? 'bin' : radixFor(signal);
  select('value-radix').value = valueBase;
  stimulusInput.value = value ? formatValue(value, valueBase) : '';
  previewStimulus();
  previewDuration();
  dialog('value-dialog').showModal();
  stimulusInput.focus();
  stimulusInput.select();
}
stimulusInput.oninput = previewStimulus;
durationControl.onchange = previewDuration;
function convertStimulus(bits: Vector, radix: Radix) {
  const text = formatValue(bits, radix);
  if (radix === 'bin' || !/[XZ]/.test(text)) return text;
  // A mixed nibble may collapse to X in hex, and decimal cannot encode mixed states.
  if (radix === 'hex' && formatValue(parseValue(text, bits.length, radix), 'bin') === formatValue(bits, 'bin')) return text;
  return undefined;
}

on('value-radix', 'change', () => {
  if (!editing) return;
  const next = select('value-radix').value as Radix;
  try {
    const bits = parseValue(stimulusInput.value, editing.signal.width, valueBase);
    const converted = convertStimulus(bits, next);
    if (converted === undefined) {
      select('value-radix').value = 'bin';
      valueBase = 'bin';
      stimulusInput.value = formatValue(bits, 'bin');
      previewStimulus();
      el('value-error').textContent = t('showingBinary');
      return;
    }
    stimulusInput.value = converted;
  } catch { /* Keep unfinished input while selecting a new radix. */ }
  editing.changedRadix = true;
  valueBase = next;
  previewStimulus();
});
el<HTMLFormElement>('value-form').onsubmit = event => {
  event.preventDefault();
  if (!editing) return;
  try {
    const { signal, time, diagram } = editing;
    const value = parseValue(stimulusInput.value, signal.width, valueBase);
    if (editing.changedRadix) setDisplayRadix(signal, valueBase);
    submitEdit(signal, time, value, diagram ? 'end' : durationControl.value as Duration);
    dialog('value-dialog').close();
  } catch (error) { el('value-error').textContent = translate(errorMessage(error)); }
};

const followGlobal = input('clock-follow');
const clockPeriod = input('clock-period');
let clockTarget: Signal | undefined;
let independentPeriod = '';

function previewClock() {
  const mhz = 1000 / clockPeriod.valueAsNumber;
  el('clock-frequency').textContent = Number.isFinite(mhz) && mhz > 0 ? Number(mhz.toPrecision(6)) + ' MHz' : '—';
  el('clock-error').textContent = '';
}
function displayClockMode() {
  clockPeriod.disabled = followGlobal.checked;
  clockPeriod.value = followGlobal.checked ? String(nsAt(period)) : independentPeriod;
  previewClock();
}
function showClock(signal: Signal) {
  clockTarget = signal;
  el('clock-name').title = el('clock-name').textContent = signal.name;
  const ticks = clockOverrides.get(signal.id);
  followGlobal.checked = ticks === undefined;
  independentPeriod = String(nsAt(ticks ?? period));
  const multiple = nsAt(2);
  clockPeriod.min = clockPeriod.step = String(multiple);
  el('clock-hint').textContent = t('clockHint', { step: stepPs, multiple });
  displayClockMode();
  dialog('clock-dialog').showModal();
}
clockPeriod.oninput = () => {
  independentPeriod = clockPeriod.value;
  previewClock();
};
followGlobal.onchange = displayClockMode;
el<HTMLFormElement>('clock-form').onsubmit = event => {
  event.preventDefault();
  if (!clockTarget) return;
  const value = followGlobal.checked ? undefined : Math.round(clockPeriod.valueAsNumber * 1000) / stepPs;
  if (value !== undefined && (!clockPeriod.validity.valid || !Number.isSafeInteger(value) || value < 2 || value % 2)) {
    el('clock-error').textContent = t('invalidClock');
    clockPeriod.focus();
    return;
  }
  if (value === undefined) clockOverrides.delete(clockTarget.id);
  else clockOverrides.set(clockTarget.id, value);
  simulationError = '';
  request({ type: 'clock', id: clockTarget.id, period: value });
  status(message('clockUpdated'));
  dialog('clock-dialog').close();
};

function discardUnchangedDemo() {
  const demo = files.get('demo');
  if (demo && !demo.dirty) disposeFile(demo);
}

const recentKey = 'verilog-ide-recent-v1';
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const normalizePath = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '');
function relativePath(path: string) {
  if (!projectRoot) return basename(path);
  const root = normalizePath(projectRoot) + '/';
  const normalized = normalizePath(path);
  return normalized.startsWith(root) ? normalized.slice(root.length) : normalized;
}
function absolutePath(relative: string) {
  const base = normalizePath(projectRoot ?? '');
  return base + '/' + relative.replace(/^[\\/]+/, '');
}
function readRecent(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(recentKey) ?? '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}
function addRecent(path: string) {
  if (!path) return;
  const next = [path, ...readRecent().filter(item => item !== path)].slice(0, 8);
  try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* Session only. */ }
  renderRecent();
}
function renderRecent() {
  const host = el('recent-list');
  const items = readRecent();
  host.replaceChildren(...items.map(path => {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = basename(path);
    item.title = path;
    item.onclick = () => {
      el('file-menu').hidePopover();
      void openFromPaths([path]);
    };
    return item;
  }));
}

function askEntry(titleKey: MessageKey, initial = '', noteKey?: MessageKey): Promise<string | undefined> {
  const d = dialog('file-dialog');
  el('file-dialog-title').textContent = t(titleKey);
  el('file-dialog-note').textContent = noteKey ? t(noteKey) : '';
  const field = input('file-dialog-input');
  field.value = initial;
  d.returnValue = '';
  return new Promise(resolve => {
    const done = () => {
      d.removeEventListener('close', done);
      const value = field.value.trim().replaceAll('\\', '/');
      resolve(d.returnValue === 'confirm' && value ? value : undefined);
    };
    d.addEventListener('close', done);
    d.showModal();
    field.focus();
    field.select();
  });
}

function treeFilePath() {
  const selected = selectedTreePath ?? files.get(active)?.source.path;
  return selected;
}

async function refreshFileStat(file: FileTab) {
  if (!file.source.path) return;
  const stats = await window.desktop.statFiles([file.source.path]);
  const info = stats[file.source.path];
  if (info) file.source.mtimeMs = info.mtimeMs;
}

function setTreeVisible(visible: boolean) {
  el('file-tree').hidden = !visible;
  button('toggle-tree').setAttribute('aria-pressed', String(visible));
}
on('toggle-tree', 'click', () => setTreeVisible(el('file-tree').hidden));

function renderTree() {
  const host = el('tree-list');
  const rootName = el('tree-root-name');
  const tree = el('file-tree');
  const values = [...files.values()];
  if (projectRoot) {
    tree.dataset.project = '1';
    rootName.textContent = basename(projectRoot);
    rootName.title = projectRoot;
  } else {
    delete tree.dataset.project;
    rootName.textContent = t('files');
    rootName.title = '';
  }
  const selectedPath = selectedTreePath ?? files.get(active)?.source.path;
  const entries: { rel: string; path?: string; name: string; dir: boolean; depth: number; file?: FileTab }[] = [];
  if (projectRoot) {
    const dirs = new Set<string>();
    const fileEntries = values.flatMap(file => file.source.path ? [{ rel: relativePath(file.source.path), path: file.source.path, file }] : []);
    for (const entry of fileEntries) {
      const parts = entry.rel.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    const all: typeof entries = [
      ...[...dirs].map(rel => ({ rel, name: basename(rel), dir: true, depth: rel.split('/').length - 1, path: absolutePath(rel) })),
      ...fileEntries.map(entry => ({ ...entry, name: basename(entry.rel), dir: false, depth: entry.rel.split('/').length - 1 })),
    ];
    all.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }) || Number(a.dir ? 0 : 1) - Number(b.dir ? 0 : 1));
    const hiddenDirs = [...collapsedTrees];
    for (const item of all) {
      if (hiddenDirs.some(dir => item.rel === dir || item.rel.startsWith(dir + '/'))) continue;
      entries.push(item);
    }
  } else {
    for (const file of values.sort((a, b) => a.source.name.localeCompare(b.source.name))) {
      entries.push({ rel: file.source.path ?? file.source.name, path: file.source.path, name: file.source.name, dir: false, depth: 0, file });
    }
  }
  host.replaceChildren(...entries.map(entry => {
    const row = document.createElement('div');
    row.className = 'tree-row';
    row.setAttribute('role', 'treeitem');
    row.dataset.kind = entry.dir ? 'dir' : 'file';
    if (entry.path) row.dataset.path = entry.path;
    row.setAttribute('aria-selected', String(entry.path === selectedPath));
    row.style.paddingLeft = (6 + entry.depth * 12) + 'px';
    const icon = document.createElement('span');
    icon.className = 'tree-icon';
    icon.textContent = entry.dir ? (collapsedTrees.has(entry.rel) ? '▸' : '▾') : '';
    if (!entry.dir && entry.file) {
      const autoExcluded = simulatorBackend === 'internal' && isTestbenchFile(entry.file);
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = entry.file.enabled && !autoExcluded;
      checkbox.disabled = autoExcluded;
      checkbox.title = autoExcluded ? t('autoExcludedTb') : t('toggleIncluded');
      checkbox.setAttribute('aria-label', (autoExcluded ? t('autoExcludedTb') : t('toggleIncluded')) + ' ' + entry.name);
      checkbox.onclick = event => event.stopPropagation();
      checkbox.onchange = () => {
        entry.file!.enabled = checkbox.checked;
        inputsChanged();
        persistSoon();
        status(message(entry.file!.enabled ? 'includedFile' : 'excludedFile', { name: entry.name }));
        renderTree();
      };
      row.append(checkbox);
    }
    row.append(icon);
    const name = document.createElement('span');
    const autoExcluded = !entry.dir && !!entry.file && simulatorBackend === 'internal' && isTestbenchFile(entry.file);
    name.className = 'tree-name' + (!entry.dir && entry.file && (!entry.file.enabled || autoExcluded) ? ' tree-excluded' : '');
    name.textContent = entry.name;
    name.title = entry.rel;
    row.append(name);
    row.onclick = () => {
      selectedTreePath = entry.path;
      if (entry.dir) {
        if (collapsedTrees.has(entry.rel)) collapsedTrees.delete(entry.rel);
        else collapsedTrees.add(entry.rel);
      } else if (entry.file) {
        switchTab(entry.file.source.id);
      }
      renderTree();
    };
    return row;
  }));
}

on('tree-new-file', 'click', () => {
  if (!projectRoot) { button('new').click(); return; }
  void (async () => {
    const selected = treeFilePath();
    const isFile = selected ? [...files.values()].some(file => file.source.path === selected) : false;
    const base = selected ? (isFile ? relativePath(selected).split('/').slice(0, -1).join('/') : relativePath(selected)) : '';
    const defaultValue = (base ? base + '/' : '') + 'design.sv';
    const value = await askEntry('newFileTitle', defaultValue, 'folderNameHint');
    if (!value) return;
    const path = absolutePath(value.endsWith('.v') || value.endsWith('.sv') || value.endsWith('.vh') || value.endsWith('.svh') ? value : value + '.sv');
    try {
      await window.desktop.createFile(path, '');
      const stats = await window.desktop.statFiles([path]);
      const source: Source = { id: crypto.randomUUID(), name: basename(path), path, text: '', mtimeMs: stats[path]?.mtimeMs };
      const id = addFile(source);
      switchTab(id);
      selectedTreePath = path;
      inputsChanged();
      persistSoon();
      status(message('fileCreated', { name: basename(path) }));
    } catch (error) { status(message('fileOperationFailed', { message: translate(errorMessage(error)) }), true); }
  })();
});
on('tree-new-folder', 'click', () => {
  if (!projectRoot) return;
  void (async () => {
    const selected = treeFilePath();
    const isFile = selected ? [...files.values()].some(file => file.source.path === selected) : false;
    const base = selected && !isFile ? relativePath(selected) : selected ? relativePath(selected).split('/').slice(0, -1).join('/') : '';
    const value = await askEntry('newFolderTitle', (base ? base + '/' : '') + 'rtl', 'folderNameHint');
    if (!value) return;
    try {
      await window.desktop.createDirectory(absolutePath(value));
      status(message('fileCreated', { name: value }));
    } catch (error) { status(message('fileOperationFailed', { message: translate(errorMessage(error)) }), true); }
  })();
});
on('tree-rename', 'click', () => {
  if (!projectRoot) return;
  const selected = treeFilePath();
  if (!selected) return;
  void (async () => {
    const oldRel = relativePath(selected);
    const value = await askEntry('renameTitle', oldRel, 'folderNameHint');
    if (!value || value === oldRel) return;
    const next = absolutePath(value);
    try {
      await window.desktop.renamePath(selected, next);
      const prefix = normalizePath(selected) + '/';
      const normalizedNext = normalizePath(next);
      for (const file of files.values()) {
        const path = file.source.path;
        if (!path) continue;
        if (normalizePath(path) === normalizePath(selected)) {
          file.source.path = next;
          file.source.name = basename(next);
        } else if (normalizePath(path).startsWith(prefix)) {
          file.source.path = normalizedNext + '/' + normalizePath(path).slice(prefix.length);
          file.source.name = basename(file.source.path);
        }
      }
      if (selectedTreePath === selected) selectedTreePath = next;
      renderTabs();
      inputsChanged();
      persistSoon();
      status(message('fileRenamed', { name: basename(next) }));
    } catch (error) { status(message('fileOperationFailed', { message: translate(errorMessage(error)) }), true); }
  })();
});
on('tree-delete', 'click', () => {
  if (!projectRoot) return;
  const selected = treeFilePath();
  if (!selected) return;
  if (!window.confirm(t('deleteConfirm', { name: basename(selected) }))) return;
  void (async () => {
    try {
      await window.desktop.deletePath(selected);
      const prefix = normalizePath(selected) + '/';
      const candidates = [...files.values()].filter(file => file.source.path &&
        (normalizePath(file.source.path) === normalizePath(selected) || normalizePath(file.source.path).startsWith(prefix)));
      const wasActive = candidates.some(file => file.source.id === active);
      const index = [...files.keys()].indexOf(active);
      for (const file of candidates) disposeFile(file);
      if (wasActive) {
        const keys = [...files.keys()];
        const next = keys[Math.min(index, keys.length - 1)];
        if (next) switchTab(next);
        else { active = ''; editor.setModel(null); renderTabs(); }
      }
      if (selectedTreePath === selected) selectedTreePath = undefined;
      inputsChanged();
      persistSoon();
      renderTabs();
      status(message('fileDeleted', { name: basename(selected) }));
    } catch (error) { status(message('fileOperationFailed', { message: translate(errorMessage(error)) }), true); }
  })();
});

function restoreSettings(state: unknown) {
  if (!settings.restore(state)) return;
  const mode = settings.options.mode;
  if (typeof selectMode === 'function' && mode !== selectedMode) setModeTab(mode);
}
function restoreSimulationConfig(raw: unknown) {
  if (!raw || typeof raw !== 'object') return;
  pendingSimulation = raw as Record<string, unknown>;
  const data = raw as { stepPs?: unknown; period?: unknown; end?: unknown; view?: { start?: unknown; span?: unknown } };
  if (Number.isSafeInteger(data.stepPs) && (data.stepPs as number) > 0) stepPs = data.stepPs as number;
  if (Number.isSafeInteger(data.period) && (data.period as number) >= 2 && (data.period as number) % 2 === 0) period = data.period as number;
  if (Number.isSafeInteger(data.end) && (data.end as number) >= 1 && (data.end as number) <= 100_000) end = data.end as number;
  if (data.view && Number.isSafeInteger(data.view.start) && Number.isSafeInteger(data.view.span)) {
    viewSpan = Math.max(1, Math.min(end, data.view.span as number));
    viewStart = Math.max(0, Math.min(end - viewSpan, data.view.start as number));
  } else {
    viewStart = 0; viewSpan = end;
  }
  input('step-size').value = String(stepPs);
  input('period').value = String(period * stepPs / 1000);
  input('end').value = String(end * stepPs / 1000);
  updateNavigation();
}

function openSources(sources: Source[], config?: ProjectConfig) {
  if (!sources.length) return;
  discardUnchangedDemo();
  const ids = sources.map(addFile);
  if (config?.disabledFiles?.length) {
    const disabled = new Set(config.disabledFiles.map(normalizePath));
    for (const file of files.values()) if (file.source.path) file.enabled = !disabled.has(normalizePath(file.source.path));
  }
  const selected = config?.activeFile ? [...files.values()].find(file => file.source.path && normalizePath(file.source.path) === normalizePath(config.activeFile!)) : undefined;
  switchTab(selected?.source.id ?? ids[ids.length - 1]);
  if (config?.settings) restoreSettings(config.settings);
  if (config?.simulation) restoreSimulationConfig(config.simulation);
  inputsChanged();
  persistSoon();
}

async function handleOpenResult(result: OpenResult, asProject = false) {
  if (asProject && result.root) {
    if (projectRoot && normalizePath(projectRoot) !== normalizePath(result.root)) {
      const dirty = [...files.values()].filter(file => file.dirty).length;
      if (dirty && !window.confirm(t('discardProject', { count: dirty }))) return;
      for (const file of [...files.values()]) disposeFile(file);
      active = ''; editor.setModel(null); projectRoot = undefined; selectedTreePath = undefined;
      collapsedTrees.clear();
    }
    projectRoot = result.root;
    let config: ProjectConfig | undefined;
    try { config = await window.desktop.loadProject(result.root); } catch { /* Optional config. */ }
    if (!config?.settings) settings.resetProjectFields();
    openSources(result.sources, config);
    if (result.sources.length) {
      setTreeVisible(true);
      workspace.revealEditor();
      addRecent(result.root);
    }
  } else {
    openSources(result.sources);
    if (result.sources.length) workspace.revealEditor();
    for (const source of result.sources) if (source.path) addRecent(source.path);
  }
  if (result.failed.length) status(message('openFilesFailed', { paths: result.failed.join(', ') }), true);
  else if (!result.sources.length) status(message(asProject || result.root ? 'folderEmpty' : 'openFilesFailed', { paths: '' }));
}

async function openFromPaths(paths: string[]) {
  try {
    const result = await window.desktop.openPaths(paths);
    const root = result.root;
    await handleOpenResult(result, !!root);
    return result;
  } catch (error) {
    status(errorMessage(error), true);
    return undefined;
  }
}

function openFolderDialog() {
  void window.desktop.openFolder().then(result => {
    if (!result) return;
    return handleOpenResult(result, true);
  }).catch(error => status(errorMessage(error), true));
}
function openFileDialog() {
  void window.desktop.open().then(sources => {
    if (sources.length) {
      openSources(sources);
      workspace.revealEditor();
      for (const source of sources) if (source.path) addRecent(source.path);
    }
  }).catch(error => status(errorMessage(error), true));
}

bindWorker();
on('new', 'click', () => {
  discardUnchangedDemo();
  let index = files.size;
  while ([...files.values()].some(file => file.source.name === `design${index}.sv`)) index++;
  switchTab(addFile({ id: crypto.randomUUID(), name: `design${index}.sv`, text: '' }));
  inputsChanged();
  persistSoon();
});
on('open', 'click', openFileDialog);
on('open-folder', 'click', openFolderDialog);
on('save', 'click', () => { void save(); });
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void save(); });
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS, () => { void save(true); });

function jumpTo(file: FileTab, line: number, column = 1) {
  switchTab(file.source.id);
  const position = { lineNumber: Math.max(1, Math.min(line, file.model.getLineCount())), column };
  editor.setPosition(position);
  editor.revealLineInCenter(position.lineNumber);
  editor.focus();
}
editor.addAction({
  id: 'workbench.gotoDefinition', label: t('goToDefinition'),
  keybindings: [monaco.KeyCode.F12],
  contextMenuGroupId: 'navigation', contextMenuOrder: 1,
  run: () => {
    const model = editor.getModel();
    const position = editor.getPosition();
    if (!model || !position) return;
    const word = model.getWordAtPosition(position)?.word;
    if (!word) return;
    const candidates = [...files.values()].sort((a, b) => Number(b.enabled) - Number(a.enabled));
    for (const file of candidates) {
      const range = moduleRanges(file.model.getValue()).find(item => item.name === word);
      if (!range) continue;
      jumpTo(file, file.model.getPositionAt(range.nameOffset).lineNumber);
      return;
    }
    status(message('definitionNotFound', { name: word }));
  },
});

const searchDialog = dialog('search-dialog');
const searchInput = input('search-input');
const searchResults = el('search-results');
let searchMode: 'open' | 'find' = 'open';
let searchMatches: { file: FileTab; line: number; column: number; preview: string }[] = [];
function openSearch(mode: 'open' | 'find') {
  searchMode = mode;
  el('search-title').textContent = t(mode === 'open' ? 'quickOpenTitle' : 'projectSearchTitle');
  searchInput.placeholder = t('searchPlaceholder');
  searchInput.value = '';
  searchResults.replaceChildren();
  el('search-count').textContent = '';
  searchDialog.showModal();
  searchInput.focus();
  updateSearch();
}
function updateSearch() {
  const query = searchInput.value.trim();
  searchResults.replaceChildren();
  searchMatches = [];
  if (searchMode === 'open') {
    const items = [...files.values()].filter(file => !query || relativePath(file.source.path ?? file.source.name).toLowerCase().includes(query.toLowerCase()) || file.source.name.toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => relativePath(a.source.path ?? a.source.name).localeCompare(relativePath(b.source.path ?? b.source.name), undefined, { numeric: true, sensitivity: 'base' }));
    el('search-count').textContent = items.length ? String(items.length) : '';
    for (const file of items) {
      const button = document.createElement('button');
      button.type = 'button'; button.setAttribute('role', 'option');
      const name = document.createElement('span'); name.textContent = file.source.name;
      const path = document.createElement('span'); path.className = 'result-preview'; path.textContent = relativePath(file.source.path ?? file.source.name);
      button.append(name, path);
      button.onclick = () => { searchDialog.close(); jumpTo(file, 1); };
      searchResults.append(button);
    }
    if (!items.length) { const empty = document.createElement('div'); empty.className = 'result-empty'; empty.textContent = t('searchNoResults'); searchResults.append(empty); }
    return;
  }
  if (!query) { el('search-count').textContent = ''; return; }
  const lower = query.toLowerCase();
  for (const file of files.values()) {
    const lines = file.model.getValue().split(/\r?\n/);
    for (let index = 0; index < lines.length && searchMatches.length < 300; index++) {
      const column = lines[index].toLowerCase().indexOf(lower);
      if (column < 0) continue;
      searchMatches.push({ file, line: index + 1, column: column + 1, preview: lines[index].trim() });
    }
  }
  el('search-count').textContent = t('searchCount', { count: searchMatches.length });
  for (const match of searchMatches) {
    const button = document.createElement('button');
    button.type = 'button'; button.setAttribute('role', 'option');
    const fileLabel = document.createElement('span'); fileLabel.className = 'result-file'; fileLabel.textContent = basename(match.file.source.name);
    const lineLabel = document.createElement('span'); lineLabel.className = 'result-line'; lineLabel.textContent = String(match.line);
    const preview = document.createElement('span'); preview.className = 'result-preview'; preview.textContent = match.preview;
    button.append(fileLabel, lineLabel, preview);
    button.onclick = () => { searchDialog.close(); jumpTo(match.file, match.line, match.column); };
    searchResults.append(button);
  }
  if (!searchMatches.length) { const empty = document.createElement('div'); empty.className = 'result-empty'; empty.textContent = t('searchNoResults'); searchResults.append(empty); }
}
searchInput.oninput = updateSearch;
el('search-form').onsubmit = event => {
  event.preventDefault();
  searchResults.querySelector<HTMLButtonElement>('button')?.click();
};
searchInput.onkeydown = event => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const buttons = [...searchResults.querySelectorAll<HTMLButtonElement>('button')];
  if (!buttons.length) return;
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index <= 0 ? buttons.length - 1 : index - 1);
  buttons[next].focus();
};

function sampleExternalValues(target: Design, frameData: Frame, time: number) {
  const values: Vector = Array.from({ length: target.bitCount }, () => 'x' as Logic);
  for (const signal of target.signals) {
    if (!signal.bits) continue;
    const change = frameData.waves[signal.id]?.findLast(item => item.time <= time);
    if (!change) continue;
    signal.bits.forEach((bit, index) => { if (typeof bit === 'number') values[bit] = change.value[index] ?? 'x'; });
  }
  return values;
}

function displayVcd(text: string, fileName: string, baseDesign?: Design) {
  const data = parseVcd(text);
  if (!data.signals.length) { status(message('vcdEmpty'), true); return; }
  const offset = baseDesign ? baseDesign.bitCount : 0;
  const signals: Signal[] = [];
  const waves: Frame['waves'] = {};
  let addedBits = 0;
  const vcdRootSegment = `VCD · ${fileName}`;
  const vcdRootId = JSON.stringify([vcdRootSegment]);
  const vcdScopes = new Map<string, Scope>();
  const rootScope: Scope = { id: vcdRootId, label: vcdRootSegment, parts: [], signalIds: [] };
  vcdScopes.set(vcdRootId, rootScope);
  function vcdScope(path: string[]) {
    let segments = [vcdRootSegment, ...path];
    let id = JSON.stringify(segments);
    let scope = vcdScopes.get(id);
    if (scope) return scope;
    const parentId = JSON.stringify(segments.slice(0, -1));
    let parent = vcdScopes.get(parentId);
    if (!parent) { parent = vcdScope(path.slice(0, -1)); vcdScopes.set(JSON.stringify([vcdRootSegment, ...path.slice(0, -1)]), parent); }
    const label = segments.at(-1)!;
    scope = { id, label, parts: [], signalIds: [] };
    vcdScopes.set(id, scope);
    return scope;
  }
  data.signals.forEach((item, index) => {
    const bits = Array.from({ length: item.width }, (_, bit) => offset + addedBits + bit);
    addedBits += item.width;
    const segments = item.path && item.path.length ? item.path : item.name.split('.').slice(0, -1);
    const leaf = item.name.split('.').at(-1) ?? item.name;
    const id = JSON.stringify(['vcd', String(index), leaf]);
    signals.push({
      id, name: item.name, bits, width: item.width,
      clock: /(?:^|[._])(clk|clock)(?:$|[._0-9])/i.test(leaf),
      editable: false, signed: false,
    });
    waves[id] = item.changes.map(change => ({ time: change.time, value: change.value }));
    const scope = vcdScope(segments);
    scope.signalIds.push(id);
  });
  let nextDesign: Design;
  let rootScopeId: string;
  if (baseDesign) {
    nextDesign = {
      ...baseDesign,
      signals: [...baseDesign.signals, ...signals],
      bitCount: offset + addedBits,
    };
    for (const designSignal of baseDesign.signals) {
      if (!designSignal.bits) continue;
      const matches = data.signals
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.width === designSignal.width && (item.name === designSignal.name || item.name.endsWith('.' + designSignal.name)))
        .sort((a, b) => a.item.name.length - b.item.name.length);
      const match = matches[0];
      if (match) waves[designSignal.id] = waves[signals[match.index].id];
    }
    rootScopeId = baseDesign.root;
  } else {
    nextDesign = {
      root: vcdRootId,
      scopes: [rootScope],
      signals, cells: [], constants: [], initial: new Map(), bitCount: addedBits,
    };
    rootScopeId = vcdRootId;
  }
  // Build a clean, nested VCD-only signal tree for external simulation.
  const treeDesign: Design = { ...nextDesign, root: vcdRootId, scopes: [...vcdScopes.values()] };
  const endTime = Math.max(1, data.endTime);
  const external: Frame = { version: -1, computed: endTime, cursor: 0, values: [], waves };
  external.values = sampleExternalValues(nextDesign, external, 0);
  stop();
  externalSimulation = true;
  externalFrame = external;
  design = nextDesign;
  resetSignalTree(treeDesign);
  memory.load(nextDesign.memories ?? [], undefined);
  probes.clear(); displayRadices.clear(); cellDelays.clear(); clockOverrides.clear();
  const depths = data.signals.map(item => Math.max(1, item.path.length));
  const minDepth = Math.min(...depths);
  let preferred = signals.filter((_, index) => depths[index] <= minDepth);
  if (preferred.length < Math.min(4, signals.length)) preferred = signals.filter((_, index) => depths[index] <= minDepth + 1);
  watched = new Set(preferred.slice(0, 24).map(signal => signal.id));
  if (!watched.size) watched = new Set(signals.slice(0, 16).map(signal => signal.id));
  scopes = [rootScopeId];
  stepPs = Math.max(1, data.timescalePs);
  end = endTime;
  viewStart = 0; viewSpan = end; cursor = 0; period = Math.max(2, Math.min(end, period));
  input('step-size').value = String(stepPs);
  input('period').value = String(Math.round(period * stepPs / 1000 * 1000) / 1000);
  input('end').value = String(Math.round(end * stepPs / 1000 * 1000) / 1000);
  frame = external;
  pendingFrame = undefined;
  version++;
  chipType = ''; simulationError = '';
  if (!baseDesign) {
    buildRevision = revision;
    builtMode = 'gate';
    setModeTab('gate');
  }
  renderSynthesisStatus();
  renderInspector();
  showScope();
  updateNavigation();
  draw();
  workspace.showSplit();
  status(message('vcdLoaded', { name: fileName }));
}
async function openVcdFile() {
  const path = await window.desktop.pickFile(['vcd']);
  if (!path) return;
  try {
    displayVcd(await window.desktop.readText(path), path.split(/[\\/]/).at(-1) ?? 'wave.vcd');
  } catch { status(message('vcdReadFailed'), true); }
}

async function displayNetlistText(text: string, top: string | undefined, fileName: string | undefined) {
  if (!text.trim()) { status(message('emptyNetlist'), true); return; }
  const jobId = crypto.randomUUID();
  status(message('netlistImporting'));
  try {
    const result = await window.desktop.importNetlist(text, top, fileName, jobId);
    problems.setOutput(result);
    if (!result.ok || !result.netlist || !result.top) {
      problems.show('log');
      status(message('netlistImportFailed'), true);
      return;
    }
    const nextDesign = compile(result.netlist, result.top, result.sourceNetlist);
    stop();
    externalSimulation = false;
    externalFrame = undefined;
    design = nextDesign;
    resetSignalTree(nextDesign);
    memory.load(nextDesign.memories ?? [], undefined);
    for (const id of probes.keys()) displayRadices.delete(id);
    probes.clear();
    scopes = [nextDesign.root];
    watched = new Set(nextDesign.signals.filter(signal => signal.direction && (signal.editable || !signal.name.includes('.'))).slice(0, 16).map(signal => signal.id));
    cursor = viewStart = 0; viewSpan = end;
    clockOverrides.clear(); cellDelays.clear(); displayRadices.clear();
    frame = undefined; chipType = ''; simulationError = '';
    buildRevision = revision;
    builtMode = 'gate';
    setModeTab('gate');
    renderSynthesisStatus();
    renderInspector();
    showScope();
    updateNavigation();
    draw();
    request({ type: 'load', design, timing: simTiming() });
    workspace.showSplit();
    status(message('netlistShown', { name: fileName || result.top }));
  } catch (error) { status(errorMessage(error), true); }
}
async function exportNetlist(format: 'verilog' | 'json') {
  if (!enabledFiles().length) { status(message('allFilesExcluded'), true); return; }
  if (!synthesisFiles().length) { status(message('noSynthesizableFiles'), true); return; }
  if (synthesisBusy) { status(message('synthRunning'), true); return; }
  const jobId = crypto.randomUUID();
  status(message('exportingNetlist'));
  try {
    const result = await window.desktop.hdl(synthesisSnapshot(), currentSynthesisOptions({ exportNetlist: format }), false, jobId);
    problems.setOutput(result);
    if (!result.ok || !result.netlistText) {
      problems.show(result.diagnostics.length ? 'diagnostics' : 'log');
      status(message('netlistExportFailed'), true);
      return;
    }
    const name = (result.top || settings.options.top || 'design') + (format === 'verilog' ? '.v' : '.json');
    const path = await window.desktop.saveText(name, result.netlistText);
    if (path) status(message('netlistExported', { name: path.split(/[\\/]/).at(-1) ?? name }));
  } catch (error) { status(errorMessage(error), true); }
}

const tbDialog = dialog('testbench-dialog');
const vivadoDialog = dialog('vivado-dialog');
let tbJob: string | undefined;
let vivadoJob: string | undefined;
let lastVivado: VivadoResult | undefined;

function openTestbenchDialog() {
  populateTopSelect('tb-top', true);
  select('tb-backend').value = simulatorBackend === 'internal' ? 'iverilog' : simulatorBackend;
  el('tb-output').textContent = '';
  button('tb-run').disabled = button('tb-close').disabled = false;
  button('tb-cancel-run').hidden = true;
  tbDialog.showModal();
  select('tb-top').focus();
}
function openVivadoDialog() {
  input('vivado-top').value = resolvedDesignTop() || el('source-module').textContent || '';
  input('vivado-part-field').value = settings.vivadoTools.vivadoPart || '';
  input('vivado-sdc').value = settings.vivadoTools.sdcFile || '';
  el('vivado-output').textContent = '';
  el('vivado-summary').replaceChildren();
  el('vivado-summary').hidden = true;
  button('vivado-save-netlist').hidden = true;
  button('vivado-show-netlist').hidden = true;
  button('vivado-run').disabled = button('vivado-close').disabled = false;
  button('vivado-cancel-run').hidden = true;
  lastVivado = undefined;
  vivadoDialog.showModal();
  (input('vivado-part-field').value ? input('vivado-top') : input('vivado-part-field')).focus();
}
function renderVivadoSummary(summary: VivadoResult['summary']) {
  const host = el('vivado-summary');
  if (!summary) { host.replaceChildren(); host.hidden = true; return; }
  const items: [MessageKey, string | number | undefined][] = [
    ['vivadoLuts', summary.luts], ['vivadoRegisters', summary.registers],
    ['vivadoDsps', summary.dsps], ['vivadoBrams', summary.brams],
    ['vivadoWns', summary.wns], ['vivadoTns', summary.tns],
    ['vivadoWhs', summary.whs], ['vivadoThs', summary.ths],
    ['vivadoClockPeriod', summary.clockPeriod], ['vivadoFmax', summary.fmax],
  ];
  host.replaceChildren(...items.filter(([, value]) => value !== undefined).map(([key, value]) => {
    const item = document.createElement('span');
    item.textContent = t(key);
    const strong = document.createElement('strong');
    strong.textContent = typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : String(value);
    item.append(strong);
    return item;
  }));
  host.hidden = !host.children.length;
}
async function runTestbench() {
  if (tbJob) return;
  const top = select('tb-top').value.trim();
  if (!top) { select('tb-top').focus(); return; }
  const jobId = crypto.randomUUID();
  tbJob = jobId;
  button('tb-run').disabled = button('tb-close').disabled = true;
  button('tb-cancel-run').hidden = false;
  el('tb-output').textContent = t('testbenchRunning');
  status(message('testbenchRunning'));
  try {
    const result = await window.desktop.testbench(snapshot(), {
      backend: select('tb-backend').value as 'iverilog' | 'vivado',
      top,
      standard: settings.options.standard,
      includes: settings.options.includes,
      defines: settings.options.defines,
      parameters: settings.options.parameters,
      plusargs: input('tb-plusargs').value.trim().split(/\s+/).filter(Boolean),
      timeoutMs: Math.max(1, Math.min(600, input('tb-timeout').valueAsNumber || 30)) * 1000,
      tools: settings.tools,
    }, jobId);
    const prefix = result.logMessage ? translate(result.logMessage) + '\n' : '';
    el('tb-output').textContent = prefix + result.log;
    const cancelled = result.logMessage && typeof result.logMessage !== 'string' && result.logMessage.key === 'jobCancelled';
    if (cancelled) status(message('jobCancelled'));
    else if (result.ok && result.vcd) {
      tbDialog.close();
      displayVcd(result.vcd, result.vcdFileName ?? `${top}.vcd`);
    } else status(result.ok ? message('testbenchDone') : message('testbenchFailed'), !result.ok);
  } catch (error) {
    el('tb-output').textContent = translate(errorMessage(error));
    status(errorMessage(error), true);
  } finally {
    tbJob = undefined;
    button('tb-run').disabled = button('tb-close').disabled = false;
    button('tb-cancel-run').hidden = true;
  }
}
async function runVivado() {
  if (vivadoJob) return;
  const top = input('vivado-top').value.trim();
  const part = input('vivado-part-field').value.trim();
  if (!top) { input('vivado-top').focus(); return; }
  if (!part) { input('vivado-part-field').focus(); return; }
  const jobId = crypto.randomUUID();
  vivadoJob = jobId;
  lastVivado = undefined;
  button('vivado-run').disabled = button('vivado-close').disabled = true;
  button('vivado-cancel-run').hidden = false;
  button('vivado-save-netlist').hidden = true;
  button('vivado-show-netlist').hidden = true;
  el('vivado-summary').replaceChildren();
  el('vivado-summary').hidden = true;
  el('vivado-output').textContent = t('vivadoRunning');
  status(message('vivadoRunning'));
  try {
    const result = await window.desktop.vivado(synthesisSnapshot().length ? synthesisSnapshot() : snapshot(), {
      top, part,
      sdc: input('vivado-sdc').value.trim() || undefined,
      standard: settings.options.standard,
      includes: settings.options.includes,
      defines: settings.options.defines,
      tools: settings.tools,
      timeoutMs: 15 * 60 * 1000,
    }, jobId);
    lastVivado = result;
    const prefix = result.logMessage ? translate(result.logMessage) + '\n' : '';
    const reports = [
      result.utilization ? '\n[utilization.rpt]\n' + result.utilization : '',
      result.timing ? '\n[timing.rpt]\n' + result.timing : '',
    ].join('');
    el('vivado-output').textContent = prefix + result.log + reports;
    renderVivadoSummary(result.summary);
    button('vivado-save-netlist').hidden = !result.netlist;
    button('vivado-show-netlist').hidden = !result.netlist;
    const cancelled = result.logMessage && typeof result.logMessage !== 'string' && result.logMessage.key === 'jobCancelled';
    if (cancelled) status(message('jobCancelled'));
    else status(result.ok ? message('vivadoDone') : message('vivadoFailed'), !result.ok);
  } catch (error) {
    el('vivado-output').textContent = translate(errorMessage(error));
    status(errorMessage(error), true);
  } finally {
    vivadoJob = undefined;
    button('vivado-run').disabled = button('vivado-close').disabled = false;
    button('vivado-cancel-run').hidden = true;
  }
}
el('testbench-form').onsubmit = event => { event.preventDefault(); void runTestbench(); };
el('vivado-form').onsubmit = event => { event.preventDefault(); void runVivado(); };
button('tb-cancel-run').onclick = () => { if (tbJob) void window.desktop.cancelJob(tbJob); };
button('vivado-cancel-run').onclick = () => { if (vivadoJob) void window.desktop.cancelJob(vivadoJob); };
button('tb-close').onclick = () => tbDialog.close();
button('vivado-close').onclick = () => vivadoDialog.close();
button('vivado-pick-sdc').onclick = async () => {
  const path = await window.desktop.pickFile(['sdc', 'xdc', 'tcl']);
  if (path && vivadoDialog.open) input('vivado-sdc').value = path;
};
button('vivado-show-netlist').onclick = () => {
  if (!lastVivado?.netlist) return;
  const top = input('vivado-top').value.trim();
  const name = lastVivado.netlistName;
  const text = lastVivado.netlist;
  vivadoDialog.close();
  void displayNetlistText(text, top, name);
};
async function openNetlistFile() {
  const path = await window.desktop.pickFile(['v', 'sv']);
  if (!path) return;
  const result = await window.desktop.openPaths([path]);
  const source = result.sources[0];
  if (!source) { status(message('netlistImportFailed'), true); return; }
  void displayNetlistText(source.text, undefined, source.name);
}
let debugSession: string | undefined;
let debugSignalObjects: string[] = [];
let debugWatch: string[] = [];
let debugBusy = false;
let debugRunning = false;
let debugLoopActive = false;
let debugBaseDesign: Design | undefined;
let debugSamples: { timePs: number; values: string[] }[] = [];
let debugTimePs = 0;
let debugLastValues: string[] = [];
let debugWaveSignature = '';
let debugWaveDesign: Design | undefined;
let debugWaveFrame: Frame | undefined;
let debugWaveTimeEnd = 0;

function renderDebugBreakpoints() {
  const host = el('debug-bps');
  host.dataset.empty = t('debugNoBreakpoints');
  host.replaceChildren(...breakpoints.map((bp, index) => {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${breakpointFile(bp)}:${bp.line}` + (bp.condition ? `  [${bp.condition}]` : '');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = t('close');
    remove.setAttribute('aria-label', t('close'));
    remove.onclick = () => {
      breakpoints.splice(index, 1);
      refreshAllBreakpointDecorations();
      renderDebugBreakpoints();
      void syncDebugBreakpoints();
    };
    item.append(label, remove);
    return item;
  }));
}
function renderDebugWatch() {
  const host = el('debug-watch-values');
  host.replaceChildren(...debugWatch.map((path, index) => {
    const row = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = path;
    const value = document.createElement('td');
    value.textContent = '—';
    value.dataset.path = path;
    const remove = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '×';
    button.title = t('close');
    button.setAttribute('aria-label', t('close'));
    button.onclick = () => {
      debugWatch.splice(index, 1);
      renderDebugWatch();
      if (debugSession) void refreshDebugValues();
      else if (debugBaseDesign) { debugWaveSignature = ''; updateDebugWaveform(true); }
    };
    remove.append(button);
    row.append(name, value, remove);
    return row;
  }));
}
function updateDebugWatchValues(values?: string[]) {
  if (!values) return;
  for (const cell of el('debug-watch-values').querySelectorAll<HTMLElement>('[data-path]')) {
    const index = debugWatch.indexOf(cell.dataset.path!);
    if (index >= 0 && values[index] !== undefined) cell.textContent = values[index] || '—';
  }
}
function parseXsimTimePs(value: string | undefined) {
  const match = /^(-?\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)?$/i.exec((value ?? '').trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return undefined;
  const unit = (match[2] ?? 'ns').toLowerCase();
  const factors: Record<string, number> = { fs: 1e-3, ps: 1, ns: 1e3, us: 1e6, ms: 1e9, s: 1e12 };
  return Math.max(0, Math.round(amount * (factors[unit] ?? 1e3)));
}
function parseXsimBits(raw: string) {
  let text = raw.trim().toLowerCase().replaceAll('_', '');
  if (!text) return undefined;
  const sized = /^(?:\d+)?'([hbod])(.+)$/.exec(text);
  if (sized) {
    const [, base, digits] = sized;
    if (base === 'b') text = digits;
    else if (base === 'h') text = [...digits].map(char => char === 'x' || char === 'z' ? char.repeat(4) : parseInt(char, 16).toString(2).padStart(4, '0')).join('');
    else if (base === 'o') text = [...digits].map(char => parseInt(char, 8).toString(2).padStart(3, '0')).join('');
    else { try { text = BigInt(digits).toString(2); } catch { return undefined; } }
  } else if (!/^[01xz]+$/.test(text)) {
    if (/^[0-9a-f]+$/.test(text)) text = [...text].map(char => char === 'x' || char === 'z' ? char.repeat(4) : parseInt(char, 16).toString(2).padStart(4, '0')).join('');
    else return undefined;
  }
  const bits = [...text].reverse().map(bit => bit === 'z' ? 'z' as Logic : bit === '1' ? '1' as Logic : bit === '0' ? '0' as Logic : 'x' as Logic);
  return bits.length ? bits : undefined;
}
function xsimValueWidth(values: string[]) {
  let width = 1;
  for (const value of values) {
    const bits = parseXsimBits(value);
    if (bits) width = Math.max(width, bits.length);
  }
  return width;
}
function debugScopeTree(signals: Signal[], fileLabel: string) {
  const rootName = `Vivado Debug · ${fileLabel}`;
  const rootId = JSON.stringify([rootName]);
  const scopes = new Map<string, Scope>();
  const root: Scope = { id: rootId, label: rootName, parts: [], signalIds: [] };
  scopes.set(rootId, root);
  const ensure = (path: string[]): Scope => {
    let current = root;
    let chain: string[] = [rootName];
    for (const segment of path) {
      chain = [...chain, segment];
      const id = JSON.stringify(chain);
      let scope = scopes.get(id);
      if (!scope) {
        scope = { id, label: segment, parts: [], signalIds: [] };
        scopes.set(id, scope);
      }
      current = scope;
    }
    return current;
  };
  for (const signal of signals) {
    const segments = signal.name.replaceAll('\\', '/').split(/[\/.]+/).filter(Boolean);
    const leaf = segments.pop() ?? signal.name;
    const scope = ensure(segments);
    scope.signalIds.push(signal.id);
    signal.id = JSON.stringify(['dbg', signal.id, leaf]);
  }
  return { rootId, scopes: [...scopes.values()] };
}
function updateDebugWaveform(rebuild = false) {
  if (!debugWatch.length) return;
  const signature = debugWatch.join('\n');
  const baseDesign = debugBaseDesign;
  let debugSignals: Signal[];
  let waves: Frame['waves'];
  let treeScopes: Scope[];
  let treeRootId: string;
  let nextDesign: Design;
  let rootScopeId: string;
  const endTimePs = Math.max(1, debugSamples.at(-1)?.timePs ?? debugTimePs, debugTimePs);
  if (rebuild || !debugWaveDesign || signature !== debugWaveSignature) {
    debugWaveSignature = signature;
    const offset = baseDesign ? baseDesign.bitCount : 0;
    let addedBits = 0;
    const rawSignals: Signal[] = debugWatch.map((path, index) => {
      const leaf = path.replaceAll('\\', '/').split(/[\/.]+/).filter(Boolean).at(-1) ?? path;
      const width = xsimValueWidth(debugSamples.map(sample => sample.values[index] ?? ''));
      const bits = Array.from({ length: width }, (_, bit) => offset + addedBits + bit);
      addedBits += width;
      return {
        id: `sig-${index}`,
        name: path,
        bits,
        width,
        clock: /(?:^|[._])(clk|clock)(?:$|[._0-9])/i.test(leaf),
        editable: false,
        signed: false,
      };
    });
    const tree = debugScopeTree(rawSignals, input('debug-top').value.trim() || 'xsim');
    debugSignals = rawSignals;
    treeScopes = tree.scopes;
    treeRootId = tree.rootId;
    waves = {};
    debugSignals.forEach((signal, index) => {
      const changes: { time: number; value: Vector }[] = [];
      for (const sample of debugSamples) {
        const bits = parseXsimBits(sample.values[index] ?? '');
        if (!bits) continue;
        const value = Array.from({ length: signal.width }, (_, bit): Logic => bits[bit] ?? '0');
        const last = changes.at(-1);
        if (last && last.time === sample.timePs) last.value = value;
        else if (!last || last.value.join('') !== value.join('')) changes.push({ time: sample.timePs, value });
      }
      if (!changes.length) changes.push({ time: 0, value: Array.from({ length: signal.width }, (): Logic => 'x') });
      else if (changes[0].time > 0) changes.unshift({ time: 0, value: Array.from({ length: signal.width }, (): Logic => 'x') });
      waves[signal.id] = changes;
    });
    if (baseDesign) {
      nextDesign = {
        ...baseDesign,
        signals: [...baseDesign.signals, ...debugSignals],
        bitCount: offset + addedBits,
      };
      for (const designSignal of baseDesign.signals) {
        if (!designSignal.bits) continue;
        const rawName = designSignal.name;
        const match = debugSignals.find(signal => signal.width === designSignal.width && (signal.name === rawName || signal.name.endsWith('/' + rawName) || signal.name.endsWith('.' + rawName)));
        if (match) waves[designSignal.id] = waves[match.id];
      }
      rootScopeId = baseDesign.root;
    } else {
      nextDesign = {
        root: treeRootId,
        scopes: treeScopes,
        signals: debugSignals, cells: [], constants: [], initial: new Map(), bitCount: addedBits,
      };
      rootScopeId = treeRootId;
    }
    debugWaveDesign = nextDesign;
    externalSimulation = true;
    design = nextDesign;
    resetSignalTree({ ...nextDesign, root: treeRootId, scopes: treeScopes });
    memory.load(nextDesign.memories ?? [], undefined);
    probes.clear(); displayRadices.clear(); cellDelays.clear(); clockOverrides.clear();
    watched = new Set(debugSignals.map(signal => signal.id));
    scopes = [rootScopeId];
    stepPs = 1;
    orderDebugWaveView(endTimePs, true);
  } else {
    nextDesign = debugWaveDesign;
    debugSignals = nextDesign.signals.slice(baseDesign ? baseDesign.signals.length : 0);
    waves = {};
    debugSignals.forEach((signal, index) => {
      const changes: { time: number; value: Vector }[] = [];
      for (const sample of debugSamples) {
        const bits = parseXsimBits(sample.values[index] ?? '');
        if (!bits) continue;
        const value = Array.from({ length: signal.width }, (_, bit): Logic => bits[bit] ?? '0');
        const last = changes.at(-1);
        if (last && last.time === sample.timePs) last.value = value;
        else if (!last || last.value.join('') !== value.join('')) changes.push({ time: sample.timePs, value });
      }
      if (!changes.length) changes.push({ time: 0, value: Array.from({ length: signal.width }, (): Logic => 'x') });
      else if (changes[0].time > 0) changes.unshift({ time: 0, value: Array.from({ length: signal.width }, (): Logic => 'x') });
      waves[signal.id] = changes;
    });
    if (baseDesign) for (const designSignal of baseDesign.signals) {
      if (!designSignal.bits) continue;
      const match = debugSignals.find(signal => signal.width === designSignal.width && (signal.name === designSignal.name || signal.name.endsWith('/' + designSignal.name) || signal.name.endsWith('.' + designSignal.name)));
      if (match) waves[designSignal.id] = waves[match.id];
    }
    orderDebugWaveView(endTimePs, false);
  }
  debugWaveTimeEnd = endTimePs;
  const frameData: Frame = { version: -1, computed: endTimePs, cursor: Math.min(endTimePs, debugTimePs), values: [], waves };
  cursor = Math.min(endTimePs, debugTimePs);
  frameData.values = sampleExternalValues(nextDesign, frameData, cursor);
  externalFrame = frameData;
  debugWaveFrame = frameData;
  frame = frameData;
  pendingFrame = undefined;
  version++;
  end = endTimePs;
  draw();
  updateNavigation();
}
function orderDebugWaveView(endTimePs: number, reset: boolean) {
  end = Math.max(1, endTimePs);
  if (reset || viewSpan <= 0 || viewEnd() < Math.min(end, debugTimePs)) {
    viewStart = 0;
    viewSpan = end;
  }
  if (viewEnd() > end) { viewStart = 0; viewSpan = end; }
  input('step-size').value = '1';
  input('period').value = String(Math.max(2, Math.min(end, 20)) / 1000);
  input('end').value = String(end / 1000);
}
function pushDebugSample(timePs: number, values: string[]) {
  if (!debugWatch.length) return;
  debugTimePs = timePs;
  if (!debugSamples.length || debugSamples.at(-1)!.timePs <= timePs) {
    if (debugSamples.length && debugSamples.at(-1)!.timePs === timePs) debugSamples[debugSamples.length - 1] = { timePs, values: [...values] };
    else debugSamples.push({ timePs, values: [...values] });
  } else {
    debugSamples = [{ timePs, values: [...values] }];
  }
  updateDebugWaveform();
}
function jumpToBreakpoint(log: string) {
  const patterns: RegExp[] = [
    /file[:\s]+["']?([^\s"',:]+\.(?:svh?|vh?))["']?[\s,]*(?:line|:)[\s]*(\d+)/i,
    /line[:\s]+(\d+)[\s,]+(?:of\s+)?file[:\s]+["']?([^\s"',:]+\.(?:svh?|vh?))/i,
    /([^\s"',:()]+\.(?:svh?|vh?))[:(](\d+)\)?/i,
  ];
  let file: string | undefined;
  let line: number | undefined;
  for (const pattern of patterns) {
    const match = pattern.exec(log);
    if (!match) continue;
    if (/^line/i.test(match[0])) { line = Number(match[1]); file = match[2]; }
    else { file = match[1]; line = Number(match[2]); }
    if (file && Number.isFinite(line) && line > 0) break;
  }
  if (!file || !line) return;
  const open = findOpenFileForBreakpoint(file);
  if (!open) return;
  jumpTo(open, line);
  status(message('debugBreakpointHit') + ' · ' + open.source.name + ':' + line);
}
function setDebugControls() {
  const active = !!debugSession;
  button('debug-start').disabled = active || debugBusy;
  button('debug-run').disabled = !active || debugBusy || (debugLoopActive && !debugRunning);
  button('debug-run').textContent = t(debugRunning ? 'pause' : 'debugRun');
  for (const id of ['debug-step', 'debug-restart']) button(id).disabled = !active || debugBusy || debugRunning;
  button('debug-stop').disabled = !active || debugBusy;
  button('debug-read-value').disabled = !active || debugBusy || debugRunning || !debugWatch.length;
  button('debug-add-watch').disabled = debugBusy;
}
function appendDebugOutput(text: string) {
  if (!text) return;
  const output = el('debug-output');
  output.textContent += (output.textContent ? '\n' : '') + text;
  output.scrollTop = output.scrollHeight;
}
async function runDebugCommand(command: Parameters<typeof window.desktop.vivadoDebugCommand>[1]) {
  if (!debugSession) return undefined;
  const response = await window.desktop.vivadoDebugCommand(debugSession, command);
  if (response.log) appendDebugOutput(response.log);
  if (response.error) appendDebugOutput((response.ok ? '' : t('debugCommandFailed') + ': ') + response.error);
  return response;
}
async function refreshDebugTime() {
  const response = await runDebugCommand({ type: 'time' });
  if (!response) return;
  const text = response.value?.trim() || '—';
  el('debug-time').textContent = text;
  const parsed = parseXsimTimePs(response.value);
  if (parsed !== undefined) debugTimePs = parsed;
}
async function refreshDebugValues() {
  if (!debugSession || !debugWatch.length) return;
  const response = await runDebugCommand({ type: 'getValues', paths: [...debugWatch] });
  if (response?.ok && response.value !== undefined) {
    debugLastValues = response.value.split('|');
    updateDebugWatchValues(debugLastValues);
    pushDebugSample(debugTimePs, debugLastValues);
  }
}
async function loadDebugSignalList() {
  const response = await runDebugCommand({ type: 'listSignals' });
  const options = response?.ok && response.value ? response.value.split('|').map(item => item.trim()).filter(Boolean).slice(0, 4000) : [];
  debugSignalObjects = options;
  el('debug-signal-list').replaceChildren(...options.slice(0, 2000).map(path => {
    const option = document.createElement('option');
    option.value = path;
    return option;
  }));
  if (options.length) status(message('debugSignalsLoaded', { count: options.length }));
}
async function autoPopulateDebugWatch() {
  if (!debugSession || debugWatch.length) return;
  const top = select('debug-top').value.trim();
  if (!top || !debugSignalObjects.length) return;
  const normalized = debugSignalObjects.map(path => {
    const value = path.replaceAll('\\', '/').replace(/^\/+/, '');
    return '/' + value;
  });
  const prefixes = new Set<string>();
  for (const path of normalized) {
    const segments = path.split('/').filter(Boolean);
    const index = segments.indexOf(top);
    if (index >= 0) prefixes.add('/' + segments.slice(0, index + 1).join('/') + '/');
  }
  if (!prefixes.size) prefixes.add(`/${top}/`);
  const candidates = [...new Set(normalized.filter(path =>
    [...prefixes].some(prefix => path.startsWith(prefix) && path.slice(prefix.length).replace(/\/$/, '').split('/').length === 1) &&
    !/\[\d+\]$/.test(path)
  ))].slice(0, 20);
  if (!candidates.length) return;
  try {
    const response = await window.desktop.vivadoDebugCommand(debugSession, { type: 'getValues', paths: candidates });
    if (response.ok && response.value !== undefined) {
      const values = response.value.split('|');
      candidates.forEach((path, index) => { if (values[index] !== undefined && values[index] !== '?') debugWatch.push(path); });
    }
  } catch { /* Leave the watch list empty if object listing fails. */ }
  if (debugWatch.length) {
    renderDebugWatch();
    setDebugControls();
  }
}
function signalPathCandidates(token: string, model: monaco.editor.ITextModel, position: monaco.Position) {
  const top = select('debug-top').value.trim() || settings.vivadoTools.simTop || settings.options.top || '';
  const offset = model.getOffsetAt(position);
  const moduleName = moduleRanges(model.getValue()).find(range => range.start <= offset && offset <= range.end)?.name;
  const paths: string[] = [];
  const add = (value: string) => {
    const normalized = '/' + value.replaceAll('\\', '/').replace(/^\/+/, '');
    if (normalized.length > 1 && !paths.includes(normalized)) paths.push(normalized);
  };
  for (const object of debugSignalObjects) {
    const clean = object.replace(/\[[^\]]*\]$/, '');
    const leaf = clean.split('/').filter(Boolean).at(-1) ?? '';
    if (leaf === token || leaf.endsWith('.' + token)) add(clean);
  }
  if (moduleName) add(`/${moduleName}/${token}`);
  if (top) add(`/${top}/${token}`);
  add(`/${token}`);
  const moduleScore = (path: string) => moduleName && path.includes(`/${moduleName}/`) ? 0 : 1;
  return paths.sort((a, b) => moduleScore(a) - moduleScore(b) || a.length - b.length);
}
async function hoverValueAt(token: string, model: monaco.editor.ITextModel, position: monaco.Position) {
  if (!/^[A-Za-z_][\w$]*$/.test(token)) return undefined;
  if (keywordByName.has(token) || directiveByName.has(token) || systemTaskByName.has(token)) return undefined;
  if (debugSession) {
    const candidates = signalPathCandidates(token, model, position);
    for (const path of candidates.slice(0, 4)) {
      try {
        const response = await window.desktop.vivadoDebugCommand(debugSession, { type: 'getValue', path });
        if (response.ok && response.value !== undefined && response.value !== '') return { value: response.value, path };
      } catch { /* Try the next candidate path. */ }
    }
    return undefined;
  }
  if (!design || !frame) return undefined;
  const leaf = (name: string) => name.split('.').filter(Boolean).at(-1) ?? name;
  const candidates = design.signals.filter(signal => signal.bits && (leaf(signal.name) === token || JSON.parse(signal.id).at(-1) === token));
  const preferred = externalSimulation
    ? candidates.find(signal => signal.id.startsWith('["vcd"')) ?? candidates[0]
    : candidates.find(signal => !signal.id.startsWith('["vcd"')) ?? candidates[0];
  if (!preferred) return undefined;
  const bits = shownValue(preferred, frame.cursor);
  if (!bits) return undefined;
  return { value: formatValue(bits, radixFor(preferred)), path: preferred.name };
}
async function syncDebugBreakpoints() {
  if (!debugSession) return;
  await runDebugCommand({ type: 'clearBreakpoints' });
  for (const bp of breakpoints) {
    await runDebugCommand({ type: 'addBreakpoint', file: breakpointFile(bp), line: bp.line, condition: bp.condition });
  }
}
function openDebugPanel() {
  populateTopSelect('debug-top', !debugSession);
  if (!debugSession) {
    input('debug-run-time').value = input('debug-run-time').value || '10ns';
    renderDebugWatch();
  }
  input('debug-bp-file').value = files.get(active)?.source.path ?? input('debug-bp-file').value;
  input('debug-bp-line').value = String(editor.getPosition()?.lineNumber ?? 1);
  input('debug-bp-condition').value = '';
  input('debug-signal-path').value = '';
  renderDebugBreakpoints();
  setDebugControls();
  showInspector('debug');
  workspace.showSplit();
  workspace.revealInspector();
  select('debug-top').focus();
}
button('debug-bp-add').onclick = async () => {
  const file = input('debug-bp-file').value.trim();
  const line = Math.floor(input('debug-bp-line').valueAsNumber);
  const condition = input('debug-bp-condition').value.trim() || undefined;
  if (!file || !Number.isFinite(line) || line < 1) { input('debug-bp-file').focus(); return; }
  const openFile = findOpenFileForBreakpoint(file);
  if (breakpoints.some(bp => bp.line === line && (openFile ? bp.fileId === openFile.source.id : normalizePath(breakpointFile(bp)) === normalizePath(file)))) return;
  breakpoints.push({ id: ++nextBreakpointId, fileId: openFile?.source.id, file: openFile ? (openFile.source.path ?? openFile.source.name) : file, line, condition });
  refreshAllBreakpointDecorations();
  renderDebugBreakpoints();
  if (debugSession && openFile) {
    const response = await runDebugCommand({ type: 'addBreakpoint', file: breakpointFile(breakpoints[breakpoints.length - 1]), line, condition });
    if (response?.ok) {
      appendDebugOutput(`[add_bp] ${breakpointFile(breakpoints[breakpoints.length - 1])}:${line}${condition ? ' [' + condition + ']' : ''} -> ${response.value || 'ok'}`);
      status(message('debugBreakpointAdded', { file: file.split(/[\\/]/).at(-1) ?? file, line }));
    }
  }
};
button('debug-bp-clear').onclick = () => {
  breakpoints = [];
  refreshAllBreakpointDecorations();
  renderDebugBreakpoints();
  void syncDebugBreakpoints();
};
button('debug-read-value').onclick = () => { void refreshDebugValues(); };
button('debug-add-watch').onclick = async () => {
  const path = input('debug-signal-path').value.trim();
  if (!path || debugWatch.includes(path)) { input('debug-signal-path').focus(); return; }
  debugWatch.push(path);
  input('debug-signal-path').value = '';
  renderDebugWatch();
  setDebugControls();
  await refreshDebugValues();
};
input('debug-signal-path').onkeydown = event => {
  if (event.key === 'Enter') { event.preventDefault(); button('debug-add-watch').click(); }
};
button('debug-start').onclick = async () => {
  if (debugSession || debugBusy) return;
  const top = select('debug-top').value.trim();
  if (!top) { select('debug-top').focus(); return; }
  debugBusy = true; setDebugControls();
  el('debug-output').textContent = t('debugStarting');
  status(message('debugStarting'));
  try {
    const result = await window.desktop.vivadoDebugStart(snapshot(), {
      top, standard: settings.options.standard, includes: settings.options.includes,
      defines: settings.options.defines, tools: settings.tools, timeoutMs: 5 * 60 * 1000,
    });
    const prefix = result.logMessage ? translate(result.logMessage) + '\n' : '';
    el('debug-output').textContent = prefix + result.log;
    if (!result.ok || !result.sessionId) {
      status(message('debugStartFailed'), true);
      return;
    }
    debugSession = result.sessionId;
    debugBaseDesign = debugBaseDesign ?? design;
    debugSamples = [];
    debugTimePs = 0;
    debugLastValues = [];
    debugWaveSignature = '';
    for (const bp of breakpoints) {
      const file = breakpointFile(bp);
      const response = await runDebugCommand({ type: 'addBreakpoint', file, line: bp.line, condition: bp.condition });
      if (response?.ok) appendDebugOutput(`[add_bp] ${file}:${bp.line}${bp.condition ? ' [' + bp.condition + ']' : ''} -> ${response.value || 'ok'}`);
    }
    await loadDebugSignalList();
    await autoPopulateDebugWatch();
    await refreshDebugTime();
    await refreshDebugValues();
    if (inspector === 'debug') renderInspector();
    status(message('debugStarted'));
  } catch (error) {
    el('debug-output').textContent = translate(errorMessage(error));
    status(errorMessage(error), true);
  } finally {
    debugBusy = false; setDebugControls();
  }
};
button('debug-run').onclick = async () => {
  if (!debugSession || debugBusy) return;
  if (debugRunning) { debugRunning = false; setDebugControls(); return; }
  debugRunning = true; debugLoopActive = true; setDebugControls();
  status(message('debugRunning'));
  try {
    while (debugSession && debugRunning) {
      const slice = input('debug-run-time').value.trim() || '10ns';
      const response = await runDebugCommand({ type: 'run', time: slice, all: false });
      await refreshDebugTime();
      await refreshDebugValues();
      if (!response) break;
      const text = (response.log + ' ' + (response.error ?? '')).toLowerCase();
      if (/break\s*point|breakpoint|break.*hit|hit.*break|stopped at/.test(text)) { jumpToBreakpoint(response.log + '\n' + (response.error ?? '')); status(message('debugBreakpointHit')); break; }
      if (/simulation.*(?:finish|complete)|finished|end of simulation/.test(text)) { status(message('debugFinished')); break; }
      if (!response.ok) break;
    }
  } finally {
    debugRunning = false;
    debugLoopActive = false;
    setDebugControls();
  }
};
button('debug-step').onclick = async () => {
  if (!debugSession || debugBusy || debugRunning) return;
  debugBusy = true; setDebugControls();
  try {
    await runDebugCommand({ type: 'step' });
    await refreshDebugTime();
    await refreshDebugValues();
  } finally { debugBusy = false; setDebugControls(); }
};
button('debug-restart').onclick = async () => {
  if (!debugSession || debugBusy || debugRunning) return;
  debugBusy = true; setDebugControls();
  try {
    await runDebugCommand({ type: 'restart' });
    debugSamples = [];
    debugTimePs = 0;
    await refreshDebugTime();
    await refreshDebugValues();
  } finally { debugBusy = false; setDebugControls(); }
};
button('debug-stop').onclick = async () => {
  if (!debugSession) return;
  debugRunning = false; debugLoopActive = false;
  const id = debugSession;
  debugSession = undefined;
  debugSignalObjects = [];
  debugBaseDesign = undefined;
  debugWaveDesign = undefined;
  debugWaveFrame = undefined;
  try { await window.desktop.vivadoDebugStop(id); } catch { /* Session may have exited. */ }
  if (inspector === 'debug') renderInspector();
  appendDebugOutput(t('debugSessionStopped'));
  status(message('debugSessionStopped'));
  el('debug-time').textContent = '—';
  setDebugControls();
};
button('vivado-save-netlist').onclick = async () => {
  if (!lastVivado?.netlist) return;
  const name = lastVivado.netlistName || 'netlist.v';
  const path = await window.desktop.saveText(name, lastVivado.netlist);
  if (path) status(message('saveNetlistDone', { name: path.split(/[\\/]/).at(-1) ?? name }));
};

for (const item of document.querySelectorAll<HTMLButtonElement>('#file-menu [data-action]')) {
  item.onclick = () => {
    el('file-menu').hidePopover();
    switch (item.dataset.action) {
      case 'new': button('new').click(); break;
      case 'open': openFileDialog(); break;
      case 'open-folder': openFolderDialog(); break;
      case 'save': void save(); break;
      case 'save-as': void save(true); break;
      case 'testbench': openTestbenchDialog(); break;
      case 'vivado': openVivadoDialog(); break;
      case 'open-netlist': void openNetlistFile(); break;
      case 'open-vcd': void openVcdFile(); break;
      case 'debug': openDebugPanel(); break;
      case 'export-verilog': void exportNetlist('verilog'); break;
      case 'export-json': void exportNetlist('json'); break;
    }
  };
}
button('toggle-theme').onclick = () => {
  applyTheme(currentTheme === 'light' ? 'dark' : 'light');
  el('file-menu').hidePopover();
};

document.addEventListener('keydown', event => {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const key = event.key.toLowerCase();
  let action: (() => void) | undefined;
  if (key === 'o') action = event.shiftKey ? openFolderDialog : openFileDialog;
  else if (key === 's') action = () => { void save(event.shiftKey); };
  else if (key === 'n' && !event.shiftKey) action = () => button('new').click();
  else if (key === 'w' && !event.shiftKey) action = () => { const file = files.get(active); if (file) closeTab(file); };
  else if (key === 'p' && !event.shiftKey) action = () => openSearch('open');
  else if (key === 'f' && event.shiftKey) action = () => openSearch('find');
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  action();
}, true);

document.addEventListener('dragover', event => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('drop', event => {
  const dropped = event.dataTransfer?.files;
  if (!dropped?.length) return;
  event.preventDefault();
  const paths = [...dropped].map(file => window.desktop.pathForFile(file)).filter(Boolean);
  if (!paths.length) return;
  void openFromPaths(paths);
});

let externalCheckBusy = false;
async function checkExternalChanges() {
  if (externalCheckBusy || document.hidden) return;
  const tracked = [...files.values()].filter(file => file.source.path && file.source.mtimeMs !== undefined);
  if (!tracked.length) return;
  externalCheckBusy = true;
  try {
    const stats = await window.desktop.statFiles(tracked.map(file => file.source.path!));
    for (const file of tracked) {
      const path = file.source.path!;
      const info = stats[path];
      if (!info || file.model.isDisposed()) continue;
      if (file.source.mtimeMs === undefined) { file.source.mtimeMs = info.mtimeMs; continue; }
      if (Math.abs(info.mtimeMs - file.source.mtimeMs) < 1) continue;
      if (!file.dirty) {
        const result = await window.desktop.openPaths([path]);
        const source = result.sources[0];
        if (!source || file.model.isDisposed()) continue;
        file.saved = source.text;
        file.source.mtimeMs = info.mtimeMs;
        warnedExternal.delete(path);
        if (file.model.getValue() !== source.text) file.model.setValue(source.text);
        status(message('externalReloaded', { name: file.source.name }));
      } else if (warnedExternal.get(path) !== info.mtimeMs) {
        warnedExternal.set(path, info.mtimeMs);
        status(message('externalChanged', { name: file.source.name }), true);
      }
    }
  } catch { /* Ignore transient stat failures. */ }
  finally { externalCheckBusy = false; }
}
const externalTimer = setInterval(() => { void checkExternalChanges(); }, 2500);
window.addEventListener('beforeunload', () => { clearInterval(externalTimer); });
const selectMode = bindTabs({ rtl: 'mode-rtl', gate: 'mode-gate' }, mode => {
  if (selectedMode === mode) return;
  setModeTab(mode);
  void synthesize();
});
function setModeTab(mode: BuildOptions['mode']) {
  const focusTab = document.activeElement?.closest('.mode-tabs');
  selectedMode = mode;
  selectMode(mode);
  if (focusTab) button('mode-' + mode).focus();
}
on('synthesize', 'click', () => {
  if (synthesisBusy) {
    if (activeSynthesisJob) {
      synthesisQueued = false;
      status(message('synthCancelled'));
      void window.desktop.cancelJob(activeSynthesisJob);
    }
    return;
  }
  workspace.showSplit();
  void synthesize();
});
on('signal-filter', 'input', renderInspector);
on('rewind', 'click', () => { stop(); seek(0); });
on('step', 'click', () => seek(cursor + 1));
on('cycle', 'click', () => seek(cursor + period));
on('play', 'click', toggleRun);
on('diagram-in', 'click', () => schematic.scale(1.25));
on('diagram-out', 'click', () => schematic.scale(.8));
on('diagram-fit', 'click', () => schematic.fit());
function bindToggle(id: string, changed: () => void) {
  const control = button(id);
  control.onclick = () => {
    control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true'));
    changed();
  };
}
bindToggle('critical-path', renderCriticalPath);
on('export-vcd', 'click', () => {
  if (!design) { status(message('vcdFailed'), true); return; }
  const exportVersion = ++version;
  worker.postMessage({
    version: exportVersion,
    view: { cursor, start: viewStart, end: viewEnd(), watched: [] },
    mutation: { type: 'vcd', end, stepPs },
  } satisfies Request);
});
on('wave-in', 'click', () => zoomWave(.5));
on('wave-out', 'click', () => zoomWave(2));
on('wave-fit', 'click', () => setView(0, end));
bindWaveRange();
bindToggle('follow', () => { focusCursor(); request(); });
function changeAllDelays(zero: boolean) {
  if (!design) return;
  stop();
  cellDelays.clear();
  if (zero) for (const { type } of design.cells) cellDelays.set(type, 0);
  refreshCriticalPath();
  frame = undefined;
  simulationError = '';
  request({ type: 'delays', values: Object.fromEntries(cellDelays) });
  renderInspector();
  draw();
  status(zero ? message('delaysZeroed') : message('delaysRestored'));
}
on('zero-delays', 'click', () => changeAllDelays(true));
on('reset-delays', 'click', () => changeAllDelays(false));
const timingErrors = { 'step-size': 'invalidStepField', period: 'invalidPeriodField', end: 'invalidEndField' } as Record<string, MessageKey>;
const timingForm = el<HTMLFormElement>('timing');
let timingTimer: ReturnType<typeof setTimeout> | undefined;
let timingError: Message | undefined;
function applyTiming() {
  clearTimeout(timingTimer);
  const invalid = timingForm.querySelector<HTMLInputElement>('input:invalid');
  const step = input('step-size').valueAsNumber;
  const nextEnd = Math.round(input('end').valueAsNumber * 1000) / step;
  const nextPeriod = Math.round(input('period').valueAsNumber * 1000) / step;
  let error: Message | undefined;
  if (invalid) error = message(timingErrors[invalid.id]);
  else if (!Number.isSafeInteger(nextPeriod) || nextPeriod < 2 || nextPeriod % 2) error = message('invalidClock');
  else if (!Number.isSafeInteger(nextEnd) || nextEnd < 1 || nextEnd > 100_000) error = message('invalidEnd');
  if (error) {
    timingError = error;
    status(error, true);
    return;
  }
  const previousError = timingError;
  timingError = undefined;
  if (step === stepPs && nextPeriod === period && nextEnd === end) {
    if (previousError && statusContent === previousError) status(message('timingApplied'));
    return;
  }
  stop();
  const resetInputs = stepPs !== step;
  stepPs = step; period = nextPeriod; end = nextEnd;
  if (resetInputs && analysis) schematic.setArrivals(analysis.arrivals, formatDelay);
  renderCriticalPath();
  if (resetInputs) { memory.resetEvents(); cursor = 0; clockOverrides.clear(); }
  cursor = Math.min(cursor, end);
  viewStart = 0; viewSpan = end;
  frame = undefined; simulationError = '';
  updateSignalValues();
  updateNavigation();
  draw();
  request({ type: 'timing', timing: simTiming(), resetInputs });
  status(resetInputs ? message('stepChanged') : message('timingUpdated'));
}
// Let multi-digit edits settle before rescaling time and resetting the stimulus.
timingForm.oninput = () => {
  clearTimeout(timingTimer);
  timingTimer = setTimeout(applyTiming, 450);
};
timingForm.onchange = applyTiming;
timingForm.onkeydown = event => {
  if (event.key === 'Enter') { event.preventDefault(); applyTiming(); }
};
timingForm.onsubmit = event => { event.preventDefault(); applyTiming(); };

function renderLanguage() {
  memory.language();
  const locale = getLocale();
  document.documentElement.lang = locale;
  for (const choice of languageChoices) {
    choice.setAttribute('aria-pressed', String(choice.value === locale));
    if (choice.value === locale) el('language-name').textContent = choice.textContent;
  }
  el('editor-language-note').hidden = locale === startupLocale;
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n as MessageKey);
  }
  for (const name of ['title', 'aria-label', 'placeholder']) {
    for (const element of document.querySelectorAll(`[data-i18n-${name}]`)) {
      element.setAttribute(name, t(element.getAttribute(`data-i18n-${name}`) as MessageKey));
    }
  }
  updateMarkers(problems.language());
  status(statusContent, el('notice').dataset.tone === 'error');
  lintStatus(lintContent);
  renderSynthesisStatus();
  el('signal-menu').hidden = true;
  renderTabs();
  refreshAllBreakpointDecorations();
  renderInspector();
  renderCriticalPath();
  schematic.refreshLanguage();
  waveform.refreshLanguage();
  draw();
}
for (const choice of languageChoices) {
  choice.onclick = () => {
    languageMenu.hidePopover();
    const locale = isEnglish(choice.value) ? 'en' : 'zh-CN';
    if (locale !== getLocale()) {
      setLocale(locale);
      try { localStorage.setItem(localeStorageKey, locale); } catch { /* Keep the session preference. */ }
      renderLanguage();
    }
    languageControl.focus();
  };
}

try {
  const stored = JSON.parse(localStorage.getItem('verilog-ide-settings-v1') ?? 'null');
  if (stored) restoreSettings(stored);
} catch { /* Use defaults when stored settings are invalid. */ }
renderRecent();
updateNavigation();
renderLanguage();
async function openDesktopFiles(startup = false) {
  const result = await window.desktop.takeFiles();
  if (startup && !result.sources.length && !result.failed.length) {
    try {
      const session = JSON.parse(localStorage.getItem('verilog-ide-session-v1') ?? 'null') as { paths?: unknown; projectRoot?: unknown } | null;
      const paths = Array.isArray(session?.paths) ? session.paths.filter((item): item is string => typeof item === 'string') : [];
      if (paths.length) {
        const restored = await window.desktop.openPaths(paths);
        if (restored.sources.length) {
          if (typeof session?.projectRoot === 'string') restored.root = session.projectRoot;
          await handleOpenResult(restored, !!restored.root);
          return;
        }
      }
    } catch { /* Fall back to the built-in demo. */ }
    switchTab(addFile({ id: 'demo', name: 'counter.sv', text: sample }));
    queueLint();
    return;
  }
  if (result.sources.length || result.failed.length) await handleOpenResult(result, !!result.root);
}
let desktopFiles = openDesktopFiles(true).catch(error => status(errorMessage(error), true));
window.desktop.onFilesAvailable(() => {
  desktopFiles = desktopFiles.then(() => openDesktopFiles()).catch(error => status(errorMessage(error), true));
});
