import { lintArgs } from './lint-config';
import { applyImages } from './memory';
import { detectTopModules } from './top-module';
import { parseTestbenchBindings, parseTestbenchPlan, parseTestbenchVcd, type DutPort, type TestbenchPlan } from './testbench-sim';
import { scriptStages, synthesisScript } from './synthesis-script';
import { errorMessage, LocalizedError, message } from './i18n';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, delimiter, parse, win32 } from 'node:path';
import type { BuildOptions, BuildResult, Diagnostic, Netlist, Source } from './protocol';

const logHalfLimit = 1_000_000;

export function killProcessTree(child: ReturnType<typeof spawn>) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    child.kill();
  }
}

function quoteCommandArg(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

function spawnCommand(executable: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(executable)) {
    const line = [executable, ...args].map(quoteCommandArg).join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      ...options, windowsHide: true, windowsVerbatimArguments: true,
    });
  }
  return spawn(executable, args, { ...options, windowsHide: true });
}

function run(executable: string, args: string[], cwd: string, environment: NodeJS.ProcessEnv, options: { signal?: AbortSignal; timeout?: number } = {}) {
  return new Promise<{ code: number | null; log: string; truncated: boolean }>((resolveRun, reject) => {
    if (options.signal?.aborted) {
      reject(new LocalizedError(message('jobCancelled')));
      return;
    }
    const child = spawnCommand(executable, args, { cwd, env: environment });
    child.stdin?.end();
    let settled = false;
    let head = '';
    let tail = '';
    let truncated = false;
    const finish = (error?: unknown, result?: { code: number | null; log: string; truncated: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolveRun(result!);
    };
    const timeout = setTimeout(() => {
      killProcessTree(child);
      finish(new LocalizedError(message('toolTimeout')));
    }, options.timeout ?? 45_000);
    const abort = () => {
      killProcessTree(child);
      finish(new LocalizedError(message('jobCancelled')));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    const receive = (data: string) => {
      const headRoom = logHalfLimit - head.length;
      head += data.slice(0, headRoom);
      tail += data.slice(headRoom);
      if (tail.length <= logHalfLimit) return;
      truncated = true;
      tail = tail.slice(-logHalfLimit);
    };
    child.stdout?.setEncoding('utf8').on('data', receive);
    child.stderr?.setEncoding('utf8').on('data', receive);
    child.on('error', error => finish(error));
    child.on('close', code => {
      const log = truncated
        ? head.slice(0, (head.lastIndexOf('\n') + 1) || head.length) + '\n' + tail.slice(tail.indexOf('\n') + 1)
        : head + tail;
      finish(undefined, { code, log, truncated });
    });
  });
}

// Slang expands a command file with its own argument parser. This keeps paths
// containing spaces out of the Yosys command parser.
function quote(value: string) {
  if (/[";\r\n\0\\]/.test(value)) throw new LocalizedError(message('invalidOption'));
  return `"${value}"`;
}

function buildScript(options: BuildOptions, files: string[], includes: string[], lint: boolean) {
  const { standard, top, hierarchy, defines, parameters } = options;
  if (!['1364-2005', '1800-2017', '1800-2023'].includes(standard)) throw new LocalizedError(message('invalidStandard'));
  if (top && !/^[\w$]+$/.test(top)) throw new LocalizedError(message('invalidTop'));
  const read = ['--std', standard, '--timescale', '1ns/1ps'];
  const elaborate = !lint || options.lint?.mode !== 'quick';
  if (top && elaborate) read.push('--top', top);
  if (hierarchy && !lint) read.push('--best-effort-hierarchy');
  for (const directory of includes) read.push('-I', quote(directory.replaceAll('\\', '/')));
  for (const define of defines) read.push('-D', quote(define));
  if (elaborate) for (const parameter of parameters) read.push('-G', quote(parameter));
  read.push(...files.map(quote));
  const args = read.join('\n');
  if (lint) return { args, script: '' };
  const script = options.script ?? synthesisScript(options);
  const stages = scriptStages(script);
  if (typeof stages === 'string') {
    throw new LocalizedError(message(stages === 'source' ? 'scriptSourceRequired' : 'scriptDesignRequired'));
  }
  if (options.images?.length) return { args, prepare: stages.prepare, script: stages.resume };
  return { args, script };
}

function overlayPath(path: string) {
  const root = parse(path).root;
  const drive = root.replace(/[^a-z0-9]/gi, '_');
  return join('src', drive, path.slice(root.length));
}

// Yosys runs in a temporary workspace. Qualify literal memory filenames in
// the synthesis copy only, leaving editor text and lint positions intact.
async function memoryPaths(source: Source, workspace: string, copies: Map<string, string>) {
  if (!source.text.includes('$readmem')) return source.text;
  const directory = source.path ? resolve(dirname(source.path)).replaceAll('\\', '/') : '';
  const prefix = directory && JSON.stringify(directory.endsWith('/') ? directory : directory + '/').slice(1, -1);
  // Skip comments and consume whole strings and escaped identifiers so that
  // text resembling a system task inside them cannot start a match.
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|\\\S+|[\w$]+|\S/g;
  let previous = '', before = '';
  let result = '', offset = 0;
  for (const match of source.text.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith('//') || token.startsWith('/*')) continue;
    const filename = (before === '$readmemh' || before === '$readmemb') && previous === '(';
    before = previous;
    previous = token;
    if (!filename || !token.startsWith('"') || token.length <= 2) continue;
    const path = token.slice(1, -1);
    const absolute = isAbsolute(path) || win32.isAbsolute(path);
    if (!absolute && !directory) continue;
    let qualified = absolute ? path : prefix + path;
    // Windows Yosys opens memory files through a narrow path API. Give it
    // a job-local ASCII name even when the temp directory itself is Unicode.
    if (process.platform === 'win32' && /[^\x00-\x7f]/.test(qualified)) {
      const original = resolve(qualified.replaceAll('\\\\', '\\'));
      let alias = copies.get(original);
      if (!alias) {
        alias = 'memory-' + copies.size + '.mem';
        try {
          await copyFile(original, join(workspace, alias));
          copies.set(original, alias);
        } catch {
          // Let Slang diagnose active references and ignore inactive branches.
          alias = undefined;
        }
      }
      if (alias) qualified = alias;
    }
    result += source.text.slice(offset, match.index) + '"' + qualified + '"';
    offset = match.index + token.length;
  }
  return result + source.text.slice(offset);
}

function findSource(files: Map<string, Source>, path: string) {
  const file = path.replaceAll('\\', '/');
  return files.get(file) ?? [...files].find(([name]) => file.endsWith('/' + name))?.[1];
}

interface SlangDiagnostic {
  severity?: 'error' | 'warning' | 'fatal error' | 'note';
  code: string;
  message: string;
  location?: string;
  optionName?: string;
  notes?: SlangDiagnostic[];
}

// JSON provides stable codes for localization and keeps secondary notes attached.
// Keep the original log for inspection and as a fallback on interrupted / large jobs.
async function lintDiagnostics(workspace: string, files: Map<string, Source>) {
  const path = join(workspace, 'diagnostics.json');
  const result: Diagnostic[] = [];
  function add(item: SlangDiagnostic) {
    const match = /^(.*):(\d+):(\d+)$/.exec(item.location ?? '');
    const source = match && findSource(files, match[1]);
    result.push({
      id: source?.id ?? '', line: Number(match?.[2] ?? 1), column: Number(match?.[3] ?? 1),
      severity: item.severity === 'fatal error' ? 'error' : item.severity ?? 'note',
      code: item.code, option: item.optionName, message: item.message,
      location: source ? undefined : item.location,
    });
    item.notes?.forEach(add);
  }
  try {
    if ((await stat(path)).size > 16 * logHalfLimit) return;
    const entries: SlangDiagnostic[] = JSON.parse(await readFile(path, 'utf8'));
    entries.forEach(add);
    return result;
  } catch { return undefined; }
}

function diagnostics(log: string, files: Map<string, Source>) {
  const result: Diagnostic[] = [];
  const lines = log.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const match = /^(.+?):(\d+):(?:(\d+):)?\s+(error|warning|note):\s+(.+)$/i.exec(line.trim());
    if (!match) continue;
    const source = findSource(files, match[1]);
    if (source) result.push({
      id: source.id, line: Number(match[2]), column: Number(match[3]) || Math.max(1, (lines[index + 2]?.indexOf('^') ?? -1) + 1),
      severity: match[4].toLowerCase() as Diagnostic['severity'], message: match[5],
    });
  }
  return result;
}

function testbenchPorts(netlist: Netlist, top: string): DutPort[] {
  const module = netlist.modules[top];
  if (!module) return [];
  return Object.entries(module.ports).map(([name, port]) => ({
    name,
    direction: port.direction,
    width: Math.max(1, port.bits.length),
  }));
}

function moduleSourceEntry(entries: { source: Source; relative: string }[], moduleName: string) {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\bmodule\\s+(?:automatic\\s+|static\\s+)?${escaped}\\b`);
  return entries.find(entry => pattern.test(stripVerilogComments(entry.source.text)));
}

function stripVerilogComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"/g, ' ');
}

function vvpFinishTime(log: string) {
  const match = /\$finish called at\s+(\d+)\s*\(([^)]+)\)/.exec(log);
  if (!match) return undefined;
  const unit = /(\d+(?:\.\d+)?)\s*(s|ms|us|ns|ps|fs)/i.exec(match[2]);
  if (!unit) return undefined;
  const scale: Record<string, number> = { s: 1e12, ms: 1e9, us: 1e6, ns: 1e3, ps: 1, fs: 1e-3 };
  return Math.round(Number(match[1]) * Number(unit[1]) * scale[unit[2].toLowerCase()]);
}

async function extractTestbenchStimulus(
  entries: { source: Source; relative: string }[],
  options: BuildOptions,
  top: string,
  netlist: Netlist,
  workspace: string,
  environment: NodeJS.ProcessEnv,
  root: string | undefined,
  signal?: AbortSignal,
): Promise<TestbenchPlan | undefined> {
  const detected = detectTopModules(entries.map(entry => ({ name: entry.source.name, text: entry.source.text })));
  const tbTop = detected.testbenchTop;
  if (!tbTop || tbTop === top || !detected.testbenchModules.includes(tbTop)) return undefined;
  if (!/^[A-Za-z_$][\w$]*$/.test(tbTop)) return undefined;
  const tbEntry = moduleSourceEntry(entries, tbTop);
  if (!tbEntry) return undefined;
  const ports = testbenchPorts(netlist, top);
  if (!ports.some(port => port.direction === 'input')) return undefined;
  const staticPlan = parseTestbenchPlan(tbEntry.source.text, top, ports);
  const bindings = parseTestbenchBindings(tbEntry.source.text, top, ports);
  const iverilogName = process.platform === 'win32' ? 'iverilog.exe' : 'iverilog';
  const vvpName = process.platform === 'win32' ? 'vvp.exe' : 'vvp';
  const hasBundledTools = !!root && existsSync(join(root, 'bin', iverilogName)) && existsSync(join(root, 'bin', vvpName));
  const iverilog = hasBundledTools ? join(root!, 'bin', iverilogName) : iverilogName;
  const vvp = hasBundledTools ? join(root!, 'bin', vvpName) : vvpName;
  const instrumented = tbEntry.source.text
    .replace(/\$(?:dumpfile|dumpvars)\s*\([^;]*\)\s*;/g, '');
  const simDirectory = join(workspace, 'sim');
  await mkdir(simDirectory, { recursive: true });
  const extension = /\.(sv|v)$/i.exec(tbEntry.source.name)?.[0] ?? '.sv';
  const tbCopy = `sim/tb_${entries.indexOf(tbEntry)}${extension}`;
  await writeFile(join(workspace, tbCopy), instrumented, 'utf8');
  const inputs: string[] = [];
  for (const entry of entries) {
    if (/\.(svh|vh)$/i.test(entry.source.name)) continue;
    inputs.push(entry === tbEntry ? tbCopy : entry.relative);
  }
  const includeDirectories = new Set(options.includes);
  for (const entry of entries) if (entry.source.path) includeDirectories.add(dirname(entry.source.path));
  const args = [options.standard === '1364-2005' ? '-g2005' : '-g2012'];
  if (hasBundledTools && root) args.push('-B', join(root, 'lib', 'ivl'));
  for (const directory of includeDirectories) args.push('-I', directory);
  for (const define of options.defines) args.push('-D', define);
  const hasFinish = /\$finish\b/.test(stripVerilogComments(tbEntry.source.text));
  const probe = [
    '`timescale 1ps/1ps',
    'module __verilog_ide_tb_probe;',
    '  initial begin',
    '    $dumpfile("stimulus.vcd");',
    `    $dumpvars(1, ${tbTop});`,
    '  end',
    ...(hasFinish ? [] : (() => {
      const halfPeriods = staticPlan.clocks.map(clock => clock.halfPeriodPs).filter(value => value > 0);
      const minHalf = halfPeriods.length ? Math.min(...halfPeriods) : 0;
      const limit = Math.max(1000, staticPlan.maxTimePs + Math.max(minHalf * 16, 1000));
      return [`  initial #${limit} $finish;`];
    })()),
    'endmodule',
    '',
  ].join('\n');
  await writeFile(join(simDirectory, 'tb_probe.sv'), probe, 'utf8');
  args.push('-s', tbTop, '-s', '__verilog_ide_tb_probe', '-o', 'sim/tb.vvp', ...inputs, 'sim/tb_probe.sv');
  try {
    const compiled = await run(iverilog, args, workspace, environment, { signal, timeout: 15_000 });
    if (compiled.code !== 0) return undefined;
    const vvpArgs = ['-n'];
    if (hasBundledTools && root) vvpArgs.push('-M', join(root, 'lib', 'ivl'));
    vvpArgs.push('sim/tb.vvp');
    const simulated = await run(vvp, vvpArgs, workspace, environment, { signal, timeout: 15_000 });
    const vcdPath = join(workspace, 'stimulus.vcd');
    if (!existsSync(vcdPath)) return undefined;
    const vcd = await readFile(vcdPath, 'utf8');
    const finishTimePs = vvpFinishTime(simulated.log);
    return parseTestbenchVcd(vcd, bindings, ports, { finishTimePs, scope: tbTop, staticPlan });
  } catch {
    return undefined;
  }
}

export async function hdlJob(sources: Source[], options: BuildOptions, lint: boolean, packagedRoot?: string, signal?: AbortSignal): Promise<BuildResult> {
  let workspace: string | undefined;
  try {
    workspace = await mkdtemp(join(tmpdir(), 'verilog-ide-'));
    const executableName = process.platform === 'win32' ? 'yosys.exe' : 'yosys';
    const root = packagedRoot && existsSync(join(packagedRoot, 'bin', executableName))
      ? packagedRoot : process.env.VERILOG_IDE_TOOLCHAIN;
    const executableFile = lint ? (process.platform === 'win32' ? 'slang.exe' : 'slang') : executableName;
    const executable = root ? join(resolve(root), 'bin', executableFile) : executableFile;
    const environment = { ...process.env };
    if (root) {
      for (const key of Object.keys(environment)) if (key.toUpperCase() === 'PATH') delete environment[key];
      environment.PATH = [join(root, 'bin'), ...(process.platform === 'win32' ? [join(root, 'lib')] : []), process.env.PATH].join(delimiter);
    }
    const files = new Map<string, Source>();
    const copies = new Map<string, string>();
    const includes = new Set(options.includes);
    const inputs: string[] = [];
    const entries: { source: Source; relative: string }[] = [];
    for (const [index, source] of sources.entries()) {
      const relative = (source.path ? overlayPath(source.path) : join('scratch', basename(source.name)))
        .replaceAll('\\', '/');
      if (files.has(relative)) throw new LocalizedError(message('duplicateFile', { name: source.name }));
      const path = join(workspace, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, lint ? source.text : await memoryPaths(source, workspace, copies), 'utf8');
      entries.push({ source, relative });
      files.set(relative, source);
      if (source.path) {
        files.set(source.path.replaceAll('\\', '/'), source);
        includes.add(dirname(source.path));
      } else if (!source.name) throw new LocalizedError(message('missingFileName', { index: index + 1 }));
      if (!/\.(svh|vh)$/i.test(source.name)) inputs.push(relative);
    }
    if (!inputs.length) return { ok: false, log: '', logMessage: message('noInputs'), diagnostics: [] };
    const { args, script, prepare } = buildScript(options, inputs, [...includes], lint);
    await writeFile(join(workspace, 'inputs.f'), args, 'utf8');
    let preparation = '';
    if (prepare && options.images?.length) {
      await writeFile(join(workspace, 'prepare.ys'), prepare);
      const first = await run(executable, ['-Q', '-T', '-s', 'prepare.ys'], workspace, environment, { signal });
      if (first.code !== 0) return { ok: false, log: first.log, diagnostics: diagnostics(first.log, files) };
      preparation = '[prepare.ys]\n' + prepare + '\n' + first.log + '\n';
      const path = join(workspace, 'source.json');
      const original = JSON.parse(await readFile(path, 'utf8')) as Netlist;
      applyImages(original, options.images);
      await writeFile(path, JSON.stringify(original));
    }
    await writeFile(join(workspace, 'job.ys'), script, 'utf8');
    const argv = lint ? ['-F', 'inputs.f', '--diag-json', 'diagnostics.json', ...lintArgs(options.lint)]
      : ['-Q', '-T', '-s', 'job.ys'];
    const { code, log, truncated } = await run(executable, argv, workspace, environment, { signal });
    const items = lint ? await lintDiagnostics(workspace, files) : undefined;
    const result: BuildResult = { ok: code === 0, log, diagnostics: items ?? diagnostics(log, files) };
    if (truncated) result.logMessage = message('toolLogTruncated');
    else if (!log && code !== 0) result.logMessage = message('toolExit', { code });
    if (!lint) result.log = preparation + `[job.ys]\n${script}\n\n[inputs.f]\n${args}\n\n${result.log}`;
    if (!result.ok || lint) return result;
    result.netlist = JSON.parse(await readFile(join(workspace, 'design.json'), 'utf8')) as Netlist;
    result.sourceNetlist = JSON.parse(await readFile(join(workspace, 'source.json'), 'utf8')) as Netlist;
    result.top = Object.keys(result.netlist.modules).find(name => /1$/.test(result.netlist!.modules[name].attributes?.top ?? ''));
    if (!result.top) throw new LocalizedError(message('noTop'));
    result.testbenchStimulus = await extractTestbenchStimulus(entries, options, result.top, result.netlist, workspace, environment, root, signal);
    if (options.exportNetlist === 'json') {
      result.netlistText = JSON.stringify(result.netlist, null, 2) + '\n';
    } else if (options.exportNetlist === 'verilog') {
      await writeFile(join(workspace, 'export.ys'), 'read_json design.json\nwrite_verilog -noattr netlist.v\n', 'utf8');
      const exported = await run(executable, ['-Q', '-T', '-s', 'export.ys'], workspace, environment, { signal });
      if (exported.code !== 0) return { ok: false, log: result.log + '\n' + exported.log, diagnostics: [] };
      result.netlistText = await readFile(join(workspace, 'netlist.v'), 'utf8');
    }
    return result;
  } catch (error) {
    const detail = errorMessage(error);
    if (typeof detail !== 'string') return { ok: false, log: '', logMessage: detail, diagnostics: [] };
    return { ok: false, log: detail, logMessage: detail.includes('ENOENT') ? message('missingTools') : undefined, diagnostics: [] };
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}
