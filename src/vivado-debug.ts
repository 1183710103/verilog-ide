import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { configuredTool, environmentFor, killProcessTree, run, spawnCommand, writeExternalSources } from './backend';
import { errorMessage, message } from './i18n';
import type { Source, VivadoDebugCommand, VivadoDebugResponse, VivadoDebugStartOptions, VivadoDebugStartResult } from './protocol';

interface PendingCommand {
  id: number;
  resolve: (response: VivadoDebugResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DebugSession {
  id: string;
  child: ChildProcess;
  workspace: string;
  buffer: string;
  pending?: PendingCommand;
  queue: Promise<void>;
  nextId: number;
  breakpoints: number;
  closed: boolean;
  relativeByPath: Map<string, string>;
  timeoutMs: number;
}

const sessions = new Map<string, DebugSession>();

function normalizePath(path: string) {
  const value = path.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function tclWord(value: string) {
  return '{' + value.replaceAll('\\', '/').replaceAll('{', '\\{').replaceAll('}', '\\}') + '}';
}

export function resolveDebugSourceFile(relativeByPath: Map<string, string>, requested: string) {
  const normalized = normalizePath(requested);
  for (const [path, relative] of relativeByPath) {
    if (normalizePath(path) === normalized) return relative;
  }
  const base = normalizePath(basename(requested));
  for (const [path, relative] of relativeByPath) {
    if (normalizePath(basename(path)) === base) return relative;
  }
  return requested.replaceAll('\\', '/');
}

export function debugCommandBody(session: Pick<DebugSession, 'breakpoints' | 'relativeByPath'>, command: VivadoDebugCommand) {
  switch (command.type) {
    case 'addBreakpoint': {
      const file = resolveDebugSourceFile(session.relativeByPath, command.file);
      const line = Math.max(1, Math.floor(command.line));
      const condition = command.condition?.trim();
      return condition
        ? `add_bp -condition ${tclWord(condition)} ${tclWord(file)} ${line}`
        : `add_bp ${tclWord(file)} ${line}`;
    }
    case 'clearBreakpoints': return 'remove_bps';
    case 'run': {
      const time = command.time?.trim();
      if (time && /^\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|ms|s)?$/i.test(time)) return `run ${time}`;
      return session.breakpoints > 0 && !command.all ? 'run' : 'run all';
    }
    case 'step': return 'step';
    case 'restart': return 'restart';
    case 'time': return 'if {[llength [info commands current_time]]} { current_time } elseif {[llength [info commands now]]} { now } else { set t "" }';
    case 'getValue': return `get_value ${tclWord(command.path)}`;
    case 'getValues': {
      const words = command.paths.map(path => tclWord(path)).join(' ');
      return `set __vals {}; foreach __p [list ${words}] { if {[catch {get_value $__p} __v]} { lappend __vals "?" } else { lappend __vals $__v } }; join $__vals "|"`;
    }
    case 'listSignals': return 'join [get_objects -r *] "|"';
  }
}

function settle(session: DebugSession, response: VivadoDebugResponse) {
  const pending = session.pending;
  if (!pending) return;
  clearTimeout(pending.timer);
  session.pending = undefined;
  pending.resolve(response);
}

function handleData(session: DebugSession, chunk: string) {
  session.buffer += chunk.replaceAll('\r', '');
  if (session.buffer.length > 2_000_000) session.buffer = session.buffer.slice(-1_000_000);
  const pending = session.pending;
  if (!pending) return;
  const begin = `__IDE_BEGIN_${pending.id}__`;
  const end = `__IDE_END_${pending.id}__`;
  const start = session.buffer.indexOf(begin);
  if (start < 0) return;
  const finish = session.buffer.indexOf(end, start + begin.length);
  if (finish < 0) return;
  const region = session.buffer.slice(start + begin.length, finish).replace(/^\n+/, '').replace(/\n+$/, '');
  session.buffer = '';
  const rcMatch = new RegExp(`__IDE_RC_${pending.id}__(\\d+)`).exec(region);
  const resultMatch = new RegExp(`__IDE_RES_${pending.id}__([^\\n]*)`).exec(region);
  const ok = !rcMatch || rcMatch[1] === '0';
  const value = resultMatch?.[1] ?? '';
  let log = region
    .replace(new RegExp(`__IDE_RC_${pending.id}__\\d+\\n?`, 'g'), '')
    .replace(new RegExp(`__IDE_RES_${pending.id}__[^\\n]*\\n?`, 'g'), '')
    .trimEnd();
  log = log.replace(/^XSim%\s*/gm, '').trim();
  const response: VivadoDebugResponse = { ok, log, value };
  if (!ok) response.error = value || log || 'Tcl command failed';
  settle(session, response);
}

function sendDebugCommand(session: DebugSession, body: string, timeoutMs = 60_000): Promise<VivadoDebugResponse> {
  const execute = () => new Promise<VivadoDebugResponse>(resolve => {
    if (session.closed) { resolve({ ok: false, log: '', error: 'Debug session is closed' }); return; }
    const id = ++session.nextId;
    const begin = `__IDE_BEGIN_${id}__`;
    const end = `__IDE_END_${id}__`;
    session.buffer = '';
    const timer = setTimeout(() => {
      settle(session, { ok: false, log: '', error: 'Vivado debug command timed out' });
    }, timeoutMs);
    session.pending = { id, resolve, timer };
    const script = [
      `puts "${begin}"`,
      `set __ide_rc [catch {${body}} __ide_res]`,
      `puts "__IDE_RC_${id}__$__ide_rc"`,
      `puts "__IDE_RES_${id}__$__ide_res"`,
      `puts "${end}"`,
    ].join('\n') + '\n';
    session.child.stdin?.write(script);
  });
  const next = session.queue.then(execute);
  session.queue = next.then(() => undefined);
  return next;
}

export async function startVivadoDebug(sources: Source[], options: VivadoDebugStartOptions): Promise<VivadoDebugStartResult> {
  let workspace: string | undefined;
  let toolName = 'xvlog';
  try {
    if (!options.top || !/^[\w$]+$/.test(options.top)) return { ok: false, log: '', logMessage: message('invalidTop') };
    workspace = await mkdtemp(join(tmpdir(), 'verilog-ide-debug-'));
    const { inputs, sourceDirs, relativeByPath } = await writeExternalSources(workspace, sources);
    if (!inputs.length) return { ok: false, log: '', logMessage: message('noInputs') };
    const includes = [...new Set([...options.includes, ...sourceDirs])];
    const environment = environmentFor(options.tools.vivadoBin);
    const xvlog = configuredTool(options.tools.vivadoBin, 'xvlog', true);
    const xelab = configuredTool(options.tools.vivadoBin, 'xelab', true);
    const xsim = configuredTool(options.tools.vivadoBin, 'xsim', true);
    const compileArgs = [...(options.standard === '1364-2005' ? [] : ['-sv'])];
    for (const directory of includes) compileArgs.push('-i', directory);
    for (const define of options.defines) compileArgs.push('-d', define);
    const absoluteFiles = inputs.map(input => join(workspace!, input).replaceAll('\\', '/'));
    compileArgs.push(...absoluteFiles);
    const debugFiles = new Map<string, string>();
    for (const [key, relative] of relativeByPath) debugFiles.set(key, join(workspace!, relative).replaceAll('\\', '/'));
    const compile = await run(xvlog, compileArgs, workspace, environment, { timeout: options.timeoutMs });
    const logParts = [`[xvlog] ${xvlog} ${compileArgs.join(' ')}`, compile.log];
    if (compile.code !== 0) return { ok: false, log: logParts.join('\n') };
    const snapshot = `debug_${options.top}`;
    const elabArgs = ['-debug', 'typical', '-s', snapshot, options.top];
    toolName = 'xelab';
    const elab = await run(xelab, elabArgs, workspace, environment, { timeout: options.timeoutMs });
    logParts.push(`[xelab] ${xelab} ${elabArgs.join(' ')}`, elab.log);
    if (elab.code !== 0) return { ok: false, log: logParts.join('\n') };
    toolName = 'xsim';
    const child = spawnCommand(xsim, [snapshot], { cwd: workspace, env: environment });
    const sessionId = 'vsim-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const session: DebugSession = {
      id: sessionId, child, workspace, buffer: '', queue: Promise.resolve(), nextId: 0,
      breakpoints: 0, closed: false, relativeByPath: debugFiles, timeoutMs: options.timeoutMs,
    };
    sessions.set(sessionId, session);
    child.stdout?.setEncoding('utf8').on('data', (data: string) => handleData(session, data));
    child.stderr?.setEncoding('utf8').on('data', (data: string) => handleData(session, data));
    child.on('exit', () => {
      session.closed = true;
      settle(session, { ok: false, log: session.buffer, error: 'Vivado xsim exited' });
    });
    let bootError = '';
    await new Promise<void>(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (session.buffer.includes('__IDE_BOOT__')) {
          clearInterval(timer);
          session.buffer = '';
          resolve();
        } else if (session.closed) {
          clearInterval(timer);
          bootError = 'Vivado xsim exited during startup';
          resolve();
        } else if (Date.now() - started > 20_000) {
          clearInterval(timer);
          bootError = 'Vivado xsim did not start in time';
          resolve();
        }
      }, 50);
      child.once('error', error => {
        clearInterval(timer);
        bootError = String(errorMessage(error));
        resolve();
      });
      child.stdin?.write('puts "__IDE_BOOT__"\n');
    });
    if (bootError) {
      sessions.delete(sessionId);
      killProcessTree(child);
      await rm(workspace, { recursive: true, force: true }).catch(() => {});
      workspace = undefined;
      return { ok: false, log: logParts.join('\n') + '\n' + bootError };
    }
    logParts.push(`[xsim] ${xsim} ${snapshot}`);
    return { ok: true, sessionId, log: logParts.join('\n') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const detail = errorMessage(error);
    const logMessage = code === 'ENOENT' ? message('missingExternalTool', { name: toolName }) : typeof detail === 'string' ? undefined : detail;
    return { ok: false, log: typeof detail === 'string' ? detail : '', logMessage };
  } finally {
    if (workspace && ![...sessions.values()].some(session => session.workspace === workspace)) {
      await rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function vivadoDebugCommand(sessionId: string, command: VivadoDebugCommand): Promise<VivadoDebugResponse> {
  const session = sessions.get(sessionId);
  if (!session) return { ok: false, log: '', error: 'Unknown Vivado debug session' };
  const body = debugCommandBody(session, command);
  if (command.type === 'addBreakpoint') session.breakpoints++;
  if (command.type === 'clearBreakpoints') session.breakpoints = 0;
  const timeout = command.type === 'run' ? 5 * 60 * 1000 : session.timeoutMs;
  return sendDebugCommand(session, body, timeout);
}

export async function stopVivadoDebug(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  session.closed = true;
  try { session.child.stdin?.write('quit\n'); } catch { /* Process may have exited. */ }
  killProcessTree(session.child);
  settle(session, { ok: false, log: '', error: 'Debug session stopped' });
  await rm(session.workspace, { recursive: true, force: true }).catch(() => {});
}
