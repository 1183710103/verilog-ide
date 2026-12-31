import { lintArgs } from './lint-config';
import { applyImages } from './memory';
import { scriptStages, synthesisScript } from './synthesis-script';
import { errorMessage, LocalizedError, message } from './i18n';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, delimiter, parse, win32 } from 'node:path';
import { summarizeVivado } from './vivado-report';
import { detectNetlistTop, xilinxStubVerilog } from './netlist-import';
import type { BuildOptions, BuildResult, Diagnostic, Netlist, Source, TestbenchOptions, TestbenchResult, VivadoOptions, VivadoResult } from './protocol';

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

export function spawnCommand(executable: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(executable)) {
    const line = [executable, ...args].map(quoteCommandArg).join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      ...options, windowsHide: true, windowsVerbatimArguments: true,
    });
  }
  return spawn(executable, args, { ...options, windowsHide: true });
}

export function run(executable: string, args: string[], cwd: string, environment: NodeJS.ProcessEnv, options: { signal?: AbortSignal; timeout?: number } = {}) {
  return new Promise<{ code: number | null; log: string; truncated: boolean }>((resolveRun, reject) => {
    if (options.signal?.aborted) {
      reject(new LocalizedError(message('jobCancelled')));
      return;
    }
    const child = spawnCommand(executable, args, { cwd, env: environment });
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
  const read = ['--std', standard];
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
    for (const [index, source] of sources.entries()) {
      const relative = (source.path ? overlayPath(source.path) : join('scratch', basename(source.name)))
        .replaceAll('\\', '/');
      if (files.has(relative)) throw new LocalizedError(message('duplicateFile', { name: source.name }));
      const path = join(workspace, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, lint ? source.text : await memoryPaths(source, workspace, copies), 'utf8');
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

export async function writeExternalSources(workspace: string, sources: Source[]) {
  const copies = new Map<string, string>();
  const inputs: string[] = [];
  const sourceDirs: string[] = [];
  const relativeByPath = new Map<string, string>();
  for (const [index, source] of sources.entries()) {
    const relative = (source.path ? overlayPath(source.path) : join('scratch', source.name || `source-${index}.sv`))
      .replaceAll('\\', '/');
    const path = join(workspace, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, await memoryPaths(source, workspace, copies), 'utf8');
    if (source.path) { sourceDirs.push(dirname(source.path)); relativeByPath.set(source.path, relative); }
    relativeByPath.set(source.name, relative);
    if (!/\.(svh|vh)$/i.test(source.name)) inputs.push(relative);
  }
  return { inputs, sourceDirs: [...new Set(sourceDirs)], relativeByPath };
}

export function configuredTool(binDir: string | undefined, name: string, batchOnWindows = false) {
  const directory = binDir?.trim();
  const extension = process.platform === 'win32' ? (batchOnWindows ? '.bat' : '.exe') : '';
  const fileName = name + extension;
  return directory ? join(resolve(directory), fileName) : fileName;
}

function toolFailure(error: unknown, toolName: string, fallback: 'missingTools' | 'missingExternalTool' = 'missingExternalTool'): { ok: false; log: string; logMessage?: ReturnType<typeof message> } {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') return { ok: false, log: '', logMessage: message(fallback, { name: toolName }) };
  const detail = errorMessage(error);
  return { ok: false, log: typeof detail === 'string' ? detail : '', logMessage: typeof detail === 'string' ? undefined : detail };
}

export async function testbenchJob(sources: Source[], options: TestbenchOptions, signal?: AbortSignal): Promise<TestbenchResult> {
  let workspace: string | undefined;
  let toolName = '';
  try {
    if (!options.top || !/^[\w$]+$/.test(options.top)) return { ok: false, log: '', logMessage: message('invalidTop') };
    workspace = await mkdtemp(join(tmpdir(), 'verilog-ide-tb-'));
    const { inputs, sourceDirs, relativeByPath } = await writeExternalSources(workspace, sources);
    if (!inputs.length) return { ok: false, log: '', logMessage: message('noInputs') };
    // Make external simulations produce a VCD waveform for the built-in viewer
    // without requiring the user to edit the testbench.
    let vcdFile = '__ide_wave.vcd';
    const topSource = sources.find(source => new RegExp(`\\bmodule\\s+${options.top}\\b`).test(source.text));
    if (topSource) {
      const relative = topSource.path ? relativeByPath.get(topSource.path) : relativeByPath.get(topSource.name);
      if (relative) {
        const topPath = join(workspace, relative);
        let text = await readFile(topPath, 'utf8');
        const existing = /\$dumpfile\s*\(\s*"([^"]+)"\s*\)/.exec(text);
        if (existing) vcdFile = existing[1];
        else {
          const moduleStart = new RegExp(`\\bmodule\\s+${options.top}\\b`).exec(text)?.index ?? -1;
          const end = moduleStart >= 0 ? text.indexOf('endmodule', moduleStart) : -1;
          if (end >= 0) {
            text = text.slice(0, end) +
              `\n  initial begin\n    $dumpfile("${vcdFile}");\n    $dumpvars(0, ${options.top});\n  end\n` +
              text.slice(end);
            await writeFile(topPath, text, 'utf8');
          }
        }
      }
    }
    const readWave = async () => {
      try {
        const path = isAbsolute(vcdFile) ? vcdFile : join(workspace!, vcdFile);
        return { vcd: await readFile(path, 'utf8'), vcdFileName: basename(vcdFile) };
      } catch { return {}; }
    };
    const includes = [...new Set([...options.includes, ...sourceDirs])];
    const environment = environmentFor(options.backend === 'vivado' ? options.tools.vivadoBin : options.tools.iverilogBin);
    const plusargs = options.plusargs.map(arg => arg.startsWith('+') ? arg : '+' + arg);
    if (options.backend === 'vivado') {
      const xvlog = configuredTool(options.tools.vivadoBin, 'xvlog', true);
      const xelab = configuredTool(options.tools.vivadoBin, 'xelab', true);
      const xsim = configuredTool(options.tools.vivadoBin, 'xsim', true);
      const compileArgs = [...(options.standard === '1364-2005' ? [] : ['-sv'])];
      for (const directory of includes) compileArgs.push('-i', directory);
      for (const define of options.defines) compileArgs.push('-d', define);
      compileArgs.push(...inputs);
      toolName = 'xvlog';
      const compile = await run(xvlog, compileArgs, workspace, environment, { signal, timeout: options.timeoutMs });
      const commands = [`[xvlog] ${xvlog} ${compileArgs.join(' ')}`];
      if (compile.code !== 0) return { ok: false, log: commands.join('\n') + '\n' + compile.log, command: commands[0] };
      const snapshot = 'sim_' + options.top;
      const elabArgs = ['-debug', 'typical', '-s', snapshot, options.top];
      toolName = 'xelab';
      const elab = await run(xelab, elabArgs, workspace, environment, { signal, timeout: options.timeoutMs });
      commands.push(`[xelab] ${xelab} ${elabArgs.join(' ')}`);
      if (elab.code !== 0) return { ok: false, log: commands.join('\n') + '\n' + compile.log + '\n' + elab.log, command: commands.join('\n') };
      const simArgs = [snapshot, '-R', ...plusargs.flatMap(arg => ['-testplusarg', arg])];
      toolName = 'xsim';
      const sim = await run(xsim, simArgs, workspace, environment, { signal, timeout: options.timeoutMs });
      commands.push(`[xsim] ${xsim} ${simArgs.join(' ')}`);
      const wave = sim.code === 0 ? await readWave() : {};
      return { ok: sim.code === 0, log: commands.join('\n') + '\n' + compile.log + '\n' + elab.log + '\n' + sim.log, command: commands.join('\n'), ...wave };
    }
    const iverilog = configuredTool(options.tools.iverilogBin, 'iverilog');
    const vvp = configuredTool(options.tools.iverilogBin, 'vvp');
    const compileArgs = [options.standard === '1364-2005' ? '-g2005' : '-g2012', '-s', options.top, '-o', 'sim.vvp'];
    for (const directory of includes) compileArgs.push('-I' + directory);
    for (const define of options.defines) compileArgs.push('-D' + define);
    for (const parameter of options.parameters) compileArgs.push('-P' + (parameter.includes('.') ? parameter : `${options.top}.${parameter}`));
    compileArgs.push(...inputs);
    toolName = 'iverilog';
    const compile = await run(iverilog, compileArgs, workspace, environment, { signal, timeout: options.timeoutMs });
    const compileCommand = `[iverilog] ${iverilog} ${compileArgs.join(' ')}`;
    if (compile.code !== 0) return { ok: false, log: compileCommand + '\n' + compile.log, command: compileCommand };
    const simArgs = ['sim.vvp', ...plusargs];
    toolName = 'vvp';
    const sim = await run(vvp, simArgs, workspace, environment, { signal, timeout: options.timeoutMs });
    const simCommand = `[vvp] ${vvp} ${simArgs.join(' ')}`;
    const wave = sim.code === 0 ? await readWave() : {};
    return { ok: sim.code === 0, log: compileCommand + '\n' + compile.log + '\n' + simCommand + '\n' + sim.log, command: compileCommand + '\n' + simCommand, ...wave };
  } catch (error) {
    return toolFailure(error, toolName);
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}

function tclWord(value: string) {
  const normalized = value.replaceAll('\\', '/');
  return '{' + normalized.replaceAll('{', '\\{').replaceAll('}', '\\}') + '}';
}

export async function vivadoJob(sources: Source[], options: VivadoOptions, signal?: AbortSignal): Promise<VivadoResult> {
  let workspace: string | undefined;
  let toolName = 'vivado';
  try {
    const part = options.part.trim();
    if (!part) return { ok: false, log: '', logMessage: message('missingVivadoPart') };
    if (!options.top || !/^[\w$]+$/.test(options.top)) return { ok: false, log: '', logMessage: message('invalidTop') };
    let sdcText = '';
    if (options.sdc?.trim()) {
      try { sdcText = await readFile(options.sdc.trim(), 'utf8'); }
      catch { return { ok: false, log: '', logMessage: message('missingSdc') }; }
    }
    workspace = await mkdtemp(join(tmpdir(), 'verilog-ide-vivado-'));
    const { inputs, sourceDirs } = await writeExternalSources(workspace, sources);
    if (!inputs.length) return { ok: false, log: '', logMessage: message('noInputs') };
    const includes = [...new Set([...options.includes, ...sourceDirs])];
    const files = '[list ' + inputs.map(tclWord).join(' ') + ']';
    const needsFileset = includes.length > 0 || options.defines.length > 0;
    const script = [
      'set_param general.maxThreads 4',
      // Vivado 2018 non-project mode may not create an in-memory fileset by
      // default, while newer versions do. Create one only when required.
      ...(needsFileset ? [
        'if {[catch {set __filesets [get_filesets -quiet]}] || [llength $__filesets] == 0} {',
        `  create_project -in_memory -part ${tclWord(part)}`,
        '}',
      ] : []),
      ...(includes.length ? [`set_property include_dirs [list ${includes.map(tclWord).join(' ')}] [current_fileset]`] : []),
      ...(options.defines.length ? [`set_property verilog_define [list ${options.defines.map(tclWord).join(' ')}] [current_fileset]`] : []),
      `read_verilog ${options.standard === '1364-2005' ? '' : '-sv '}${files}`,
      ...(sdcText ? [`read_xdc ${tclWord(options.sdc!.trim())}`] : []),
      `synth_design -top ${tclWord(options.top)} -part ${tclWord(part)}`,
      'opt_design',
      'place_design',
      'route_design',
      'report_utilization -file utilization.rpt',
      'report_timing_summary -delay_type min_max -report_unconstrained -file timing.rpt',
      'write_verilog -force netlist.v',
      'puts "VERILOG_IDE_VIVADO_DONE"',
      'exit',
    ].join('\n') + '\n';
    await writeFile(join(workspace, 'run.tcl'), script, 'utf8');
    const executable = configuredTool(options.tools.vivadoBin, 'vivado', true);
    const args = ['-mode', 'batch', '-nojournal', '-nolog', '-source', 'run.tcl'];
    const execution = await run(executable, args, workspace, environmentFor(options.tools.vivadoBin), { signal, timeout: options.timeoutMs });
    const command = `[vivado] ${executable} ${args.join(' ')}`;
    const readOptional = async (name: string) => { try { return await readFile(join(workspace!, name), 'utf8'); } catch { return undefined; } };
    const utilization = await readOptional('utilization.rpt');
    const timing = await readOptional('timing.rpt');
    const netlist = await readOptional('netlist.v');
    const ok = execution.code === 0 && (utilization !== undefined || timing !== undefined || execution.log.includes('VERILOG_IDE_VIVADO_DONE'));
    return {
      ok,
      log: command + '\n' + script + '\n' + execution.log,
      command,
      utilization,
      timing,
      summary: utilization || timing ? summarizeVivado(utilization ?? '', timing ?? '', sdcText) : undefined,
      netlist,
      netlistName: `${options.top || 'design'}-vivado.v`,
    };
  } catch (error) {
    return toolFailure(error, toolName);
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}

export function environmentFor(binDir?: string) {
  const environment = { ...process.env };
  const directory = binDir?.trim();
  if (directory) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === 'PATH') delete environment[key];
    environment.PATH = [resolve(directory), process.env.PATH ?? ''].join(delimiter);
  }
  return environment;
}


export async function importNetlistJob(netlistText: string, preferredTop: string | undefined, fileName: string | undefined, packagedRoot?: string, signal?: AbortSignal): Promise<BuildResult> {
  let workspace: string | undefined;
  try {
    if (!netlistText.trim()) return { ok: false, log: '', logMessage: message('emptyNetlist'), diagnostics: [] };
    const top = detectNetlistTop(netlistText, preferredTop);
    if (!top || !/^[\w$]+$/.test(top)) return { ok: false, log: '', logMessage: message('netlistTopMissing'), diagnostics: [] };
    workspace = await mkdtemp(join(tmpdir(), 'verilog-ide-netlist-'));
    await writeFile(join(workspace, 'netlist.v'), netlistText, 'utf8');
    await writeFile(join(workspace, 'stubs.v'), xilinxStubVerilog(netlistText), 'utf8');
    const executableName = process.platform === 'win32' ? 'yosys.exe' : 'yosys';
    const root = packagedRoot && existsSync(join(packagedRoot, 'bin', executableName))
      ? packagedRoot : process.env.VERILOG_IDE_TOOLCHAIN;
    const executable = root ? join(resolve(root), 'bin', executableName) : executableName;
    const environment = environmentFor(root ? join(resolve(root), 'bin') : undefined);
    const script = [
      'read_verilog -lib stubs.v',
      'read_verilog -sv netlist.v',
      `hierarchy -top ${top}`,
      'proc',
      'opt_clean',
      'write_json design.json',
    ].join('\n') + '\n';
    await writeFile(join(workspace, 'import.ys'), script, 'utf8');
    const execution = await run(executable, ['-Q', '-T', '-s', 'import.ys'], workspace, environment, { signal });
    const log = `[import.ys]\n${script}\n${execution.log}`;
    if (execution.code !== 0) return { ok: false, log, diagnostics: [] };
    const netlist = JSON.parse(await readFile(join(workspace, 'design.json'), 'utf8')) as Netlist;
    return { ok: true, log, diagnostics: [], netlist, top, sourceNetlist: netlist };
  } catch (error) {
    const detail = errorMessage(error);
    if (typeof detail !== 'string') return { ok: false, log: '', logMessage: detail, diagnostics: [] };
    return { ok: false, log: detail, diagnostics: [], logMessage: detail.includes('ENOENT') ? message('missingTools') : undefined };
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}

export async function validateToolsJob(options: { iverilogBin?: string; vivadoBin?: string }, packagedRoot?: string, signal?: AbortSignal) {
  const items: import('./protocol').ToolCheckItem[] = [];
  const check = async (id: string, group: import('./protocol').ToolCheckItem['group'], executable: string, versionArgs: string[], binDir?: string) => {
    const path = executable;
    try {
      if (signal?.aborted) { items.push({ id, group, ok: false, path, error: 'failed', detail: 'cancelled' }); return; }
      const execution = await run(executable, versionArgs, process.cwd(), environmentFor(binDir), { signal, timeout: 30_000 });
      const output = (execution.log || '').trim();
      const firstLine = output.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0) ?? '';
      if (execution.code === 0) {
        items.push({ id, group, ok: true, path, version: firstLine.slice(0, 180) });
      } else {
        items.push({ id, group, ok: false, path, error: 'failed', detail: firstLine || `exit ${execution.code}` });
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const detail = errorMessage(error);
      items.push({
        id, group, ok: false, path,
        error: code === 'ENOENT' ? 'notFound' : 'failed',
        detail: typeof detail === 'string' ? detail : 'failed',
      });
    }
  };
  const toolchainName = process.platform === 'win32' ? 'yosys.exe' : 'yosys';
  const root = packagedRoot && existsSync(join(packagedRoot, 'bin', toolchainName))
    ? packagedRoot : process.env.VERILOG_IDE_TOOLCHAIN;
  const builtinDir = root ? join(resolve(root), 'bin') : undefined;
  const builtin = (name: string) => builtinDir ? join(builtinDir, process.platform === 'win32' ? name + '.exe' : name) : process.platform === 'win32' ? name + '.exe' : name;
  await check('yosys', 'builtin', builtin('yosys'), ['-V']);
  await check('slang', 'builtin', builtin('slang'), ['--version']);
  const iverilogDir = options.iverilogBin?.trim();
  const vivadoDir = options.vivadoBin?.trim();
  for (const [id, name, args] of [
    ['iverilog', 'iverilog', ['-V']],
    ['vvp', 'vvp', ['-V']],
  ] as const) {
    const path = configuredTool(iverilogDir, name);
    if (iverilogDir && !existsSync(path)) items.push({ id, group: 'iverilog', ok: false, path, error: 'missing' });
    else await check(id, 'iverilog', path, [...args], iverilogDir);
  }
  for (const [id, name, args] of [
    ['vivado', 'vivado', ['-version']],
    ['xvlog', 'xvlog', ['-version']],
    ['xelab', 'xelab', ['-version']],
    ['xsim', 'xsim', ['-version']],
  ] as const) {
    const path = configuredTool(vivadoDir, name, true);
    if (vivadoDir && !existsSync(path)) items.push({ id, group: 'vivado', ok: false, path, error: 'missing' });
    else await check(id, 'vivado', path, [...args], vivadoDir);
  }
  return { ok: items.every(item => item.ok), items };
}
