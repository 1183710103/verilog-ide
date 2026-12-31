import type { Message } from './i18n';

export interface Source {
  id: string;
  name: string;
  path?: string;
  text: string;
  mtimeMs?: number;
}

export interface ProjectConfig {
  version: number;
  disabledFiles?: string[];
  openFiles?: string[];
  activeFile?: string;
  settings?: unknown;
  simulation?: unknown;
  watched?: string[];
  view?: { start: number; span: number };
}

export interface FileStat {
  mtimeMs: number;
  size: number;
}

export interface OpenResult {
  sources: Source[];
  failed: string[];
  root?: string;
}

export interface ExternalTools {
  iverilogBin?: string;
  vivadoBin?: string;
}

export interface TestbenchOptions {
  backend: 'iverilog' | 'vivado';
  top: string;
  standard: BuildOptions['standard'];
  includes: string[];
  defines: string[];
  parameters: string[];
  plusargs: string[];
  timeoutMs: number;
  tools: ExternalTools;
}

export interface TestbenchResult {
  ok: boolean;
  log: string;
  logMessage?: Message;
  command?: string;
  vcd?: string;
  vcdFileName?: string;
}

export interface VivadoOptions {
  top: string;
  part: string;
  sdc?: string;
  standard: BuildOptions['standard'];
  includes: string[];
  defines: string[];
  tools: ExternalTools;
  timeoutMs: number;
}

export interface VivadoResult {
  ok: boolean;
  log: string;
  logMessage?: Message;
  command?: string;
  utilization?: string;
  timing?: string;
  summary?: import('./vivado-report').VivadoSummary;
  netlist?: string;
  netlistName?: string;
}

export interface VivadoDebugStartOptions {
  top: string;
  standard: BuildOptions['standard'];
  includes: string[];
  defines: string[];
  tools: ExternalTools;
  timeoutMs: number;
}

export interface VivadoDebugStartResult {
  ok: boolean;
  sessionId?: string;
  log: string;
  logMessage?: Message;
}

export type VivadoDebugCommand =
  | { type: 'addBreakpoint'; file: string; line: number; condition?: string }
  | { type: 'clearBreakpoints' }
  | { type: 'run'; time?: string; all?: boolean }
  | { type: 'step' }
  | { type: 'restart' }
  | { type: 'time' }
  | { type: 'getValue'; path: string }
  | { type: 'getValues'; paths: string[] }
  | { type: 'listSignals' };

export interface VivadoDebugResponse {
  ok: boolean;
  log: string;
  value?: string;
  error?: string;
}

export interface ToolCheckItem {
  id: string;
  group: 'builtin' | 'iverilog' | 'vivado';
  ok: boolean;
  path: string;
  version?: string;
  error?: 'missing' | 'failed' | 'notFound';
  detail?: string;
}

export interface ToolCheckResult {
  ok: boolean;
  items: ToolCheckItem[];
}

export interface BuildOptions {
  standard: '1364-2005' | '1800-2017' | '1800-2023';
  top: string;
  mode: 'rtl' | 'gate';
  template?: 'rtl' | 'rtlFull' | 'gate' | 'area' | 'timing' | 'arithmetic';
  script?: string;
  hierarchy: boolean;
  optimize: boolean;
  abc: boolean;
  observe: boolean;
  includes: string[];
  defines: string[];
  parameters: string[];
  images?: import('./memory').Image[];
  extraCommands?: string[];
  lint?: import('./lint-config').LintConfig;
  exportNetlist?: 'verilog' | 'json';
}

export type Bit = number | '0' | '1' | 'x' | 'z';
export type Direction = 'input' | 'output' | 'inout';
export interface Port {
  direction: Direction;
  bits: Bit[];
  offset?: number;
  upto?: number;
  signed?: number;
}
export interface Net {
  bits: Bit[];
  hide_name?: number;
  attributes?: Record<string, string>;
  offset?: number;
  upto?: number;
  signed?: number;
}
export interface Cell {
  type: string;
  parameters: Record<string, string>;
  connections: Record<string, Bit[]>;
  port_directions: Record<string, Direction>;
}
export interface Module {
  memories?: Record<string, { width: number; size: number; start_offset: number; hide_name: number }>;
  attributes?: Record<string, string>;
  ports: Record<string, Port>;
  netnames: Record<string, Net>;
  cells: Record<string, Cell>;
}
export interface Netlist {
  modules: Record<string, Module>;
}
export interface Diagnostic {
  id: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
  code?: string;
  option?: string;
  location?: string;
}
export interface BuildResult {
  ok: boolean;
  log: string;
  logMessage?: Message;
  diagnostics: Diagnostic[];
  netlist?: Netlist;
  sourceNetlist?: Netlist;
  top?: string;
  netlistText?: string;
}
export interface Desktop {
  open(): Promise<Source[]>;
  openFolder(): Promise<OpenResult | undefined>;
  openPaths(paths: string[]): Promise<OpenResult>;
  takeFiles(): Promise<OpenResult>;
  onFilesAvailable(listener: () => void): void;
  save(source: Source, as: boolean): Promise<string | undefined>;
  directory(): Promise<string | undefined>;
  loadProject(root: string): Promise<ProjectConfig | undefined>;
  saveProject(root: string, config: ProjectConfig): Promise<void>;
  createFile(path: string, text: string): Promise<void>;
  createDirectory(path: string): Promise<void>;
  renamePath(from: string, to: string): Promise<void>;
  deletePath(path: string): Promise<void>;
  statFiles(paths: string[]): Promise<Record<string, FileStat | null>>;
  pathForFile(file: File): string;
  hdl(sources: Source[], options: BuildOptions, lint: boolean, jobId?: string): Promise<BuildResult>;
  cancelJob(jobId: string): Promise<void>;
  testbench(sources: Source[], options: TestbenchOptions, jobId?: string): Promise<TestbenchResult>;
  vivado(sources: Source[], options: VivadoOptions, jobId?: string): Promise<VivadoResult>;
  saveText(name: string, text: string): Promise<string | undefined>;
  pickFile(extensions?: string[]): Promise<string | undefined>;
  importNetlist(netlistText: string, top?: string, fileName?: string, jobId?: string): Promise<BuildResult>;
  vivadoDebugStart(sources: Source[], options: VivadoDebugStartOptions): Promise<VivadoDebugStartResult>;
  vivadoDebugCommand(sessionId: string, command: VivadoDebugCommand): Promise<VivadoDebugResponse>;
  vivadoDebugStop(sessionId: string): Promise<void>;
  validateTools(options: ExternalTools, jobId?: string): Promise<ToolCheckResult>;
  readText(path: string): Promise<string>;
}
