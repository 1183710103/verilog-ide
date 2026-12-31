import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol } from 'electron';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hdlJob, importNetlistJob, testbenchJob, validateToolsJob, vivadoJob } from './backend';
import { startVivadoDebug, stopVivadoDebug, vivadoDebugCommand } from './vivado-debug';
import { hdlExtensions, isHdlFile, readFolder, readSource } from './folder';
import type { Desktop, FileStat, OpenResult, ProjectConfig, Source } from './protocol';

const filters = [{ name: 'HDL', extensions: hdlExtensions }];
const configName = '.verilog-ide.json';
protocol.registerSchemesAsPrivileged([{ scheme: 'verilog-ide', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const pendingPaths: string[] = [];
let mainWindow: BrowserWindow | undefined;

function queueFiles(args: string[], directory: string) {
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    const path = resolve(directory, arg);
    try {
      const info = statSync(path);
      if (info.isDirectory() || (info.isFile() && isHdlFile(path))) pendingPaths.push(path);
    } catch { /* Ignore arguments that are not existing paths. */ }
  }
  if (pendingPaths.length) mainWindow?.webContents.send('files-available');
}

async function openPaths(paths: string[]): Promise<OpenResult> {
  const unique = [...new Set(paths)];
  let root: string | undefined;
  const results = await Promise.all(unique.map(async path => {
    try {
      const info = await stat(path);
      if (info.isDirectory()) {
        if (unique.length === 1) root = path;
        return readFolder(path);
      }
      if (info.isFile() && isHdlFile(path)) return { sources: [await readSource(path)], failed: [] };
      return { sources: [], failed: [path] };
    } catch {
      return { sources: [], failed: [path] };
    }
  }));
  return {
    sources: results.flatMap(result => result.sources),
    failed: results.flatMap(result => result.failed),
    root,
  };
}

const activeJobs = new Map<string, AbortController>();
function runCancellable<T>(jobId: string | undefined, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  if (jobId) activeJobs.set(jobId, controller);
  return task(controller.signal).finally(() => { if (jobId) activeJobs.delete(jobId); });
}

function message<K extends Exclude<keyof Desktop, 'onFilesAvailable' | 'pathForFile'>>(name: K, handler: Desktop[K]) {
  ipcMain.handle(name, (event, ...args: Parameters<Desktop[K]>) => {
    if (event.senderFrame?.url !== 'verilog-ide://workbench/index.html') throw new Error('Unexpected IPC sender');
    return (handler as (...args: Parameters<Desktop[K]>) => ReturnType<Desktop[K]>)(...args);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const fileArgStart = process.defaultApp ? 2 : 1;
  queueFiles(process.argv.slice(fileArgStart), process.cwd());
  app.on('open-file', (event, path) => {
    event.preventDefault();
    queueFiles([path], process.cwd());
  });
  app.on('second-instance', (_event, argv, directory) => {
    queueFiles(argv.slice(fileArgStart), directory);
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  void app.whenReady().then(openWorkbench);
}

function openWorkbench() {
  Menu.setApplicationMenu(null);
  protocol.handle('verilog-ide', request => {
    const url = new URL(request.url);
    if (url.hostname !== 'workbench' || !/^\/[\w.-]+\.(html|css|js|ttf|map|png)$/.test(url.pathname)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(join(__dirname, url.pathname.slice(1))).href);
  });
  const window = new BrowserWindow({
    width: 1480, height: 950, minWidth: 950, minHeight: 650,
    backgroundColor: '#13171e',
    title: 'Verilog IDE',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#171d26', symbolColor: '#e7edf5', height: 32 },
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.on('closed', () => { mainWindow = undefined; });
  let allowClose = false;
  let closePrompt = false;
  window.on('close', event => {
    if (allowClose) return;
    event.preventDefault();
    if (closePrompt) return;
    closePrompt = true;
    void (async () => {
      try {
        const dirty = await window.webContents.executeJavaScript("document.querySelectorAll('#tabs [data-dirty]').length") as number;
        if (dirty) {
          const en = await window.webContents.executeJavaScript("document.documentElement.lang === 'en'") as boolean;
          const result = await dialog.showMessageBox(window, {
            type: 'warning',
            title: en ? 'Unsaved changes' : '未保存的修改',
            message: en ? `${dirty} file(s) have unsaved changes. Quit anyway?` : `有 ${dirty} 个文件尚未保存，仍要退出吗？`,
            buttons: en ? ['Cancel', 'Quit Anyway'] : ['取消', '仍然退出'],
            defaultId: 0, cancelId: 0, noLink: true,
          });
          if (result.response !== 1) return;
        }
        allowClose = true;
        window.close();
      } catch {
        allowClose = true;
        window.close();
      } finally {
        closePrompt = false;
      }
    })();
  });
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing || input.alt) return;
    if (input.key === 'F11' && !input.control && !input.meta && !input.shift) {
      event.preventDefault();
      if (!input.isAutoRepeat) window.setFullScreen(!window.isFullScreen());
      return;
    }
    if (!(process.platform === 'darwin' ? input.meta : input.control)) return;
    const contents = window.webContents;
    switch (input.key) {
      case '+': case '=': contents.setZoomLevel(contents.getZoomLevel() + 0.5); break;
      case '-': contents.setZoomLevel(contents.getZoomLevel() - 0.5); break;
      case '0': contents.setZoomLevel(0); break;
      default: return;
    }
    event.preventDefault();
  });
  message('open', async () => {
    const { filePaths } = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], filters });
    return Promise.all(filePaths.map(readSource));
  });
  message('openFolder', async () => {
    const [path] = (await dialog.showOpenDialog(window, { properties: ['openDirectory'] })).filePaths;
    return path ? { ...(await readFolder(path)), root: path } : undefined;
  });
  message('openPaths', paths => openPaths(paths));
  message('takeFiles', async () => {
    const paths = [...new Set(pendingPaths.splice(0))];
    return openPaths(paths);
  });
  message('save', async (source: Source, as: boolean) => {
    const path = (!as && source.path) || (await dialog.showSaveDialog(window, { defaultPath: source.path ?? source.name, filters })).filePath;
    if (path) await writeFile(path, source.text, 'utf8');
    return path;
  });
  message('directory', async () => (await dialog.showOpenDialog(window, { properties: ['openDirectory'] })).filePaths[0]);
  message('loadProject', async root => {
    try { return JSON.parse(await readFile(join(root, configName), 'utf8')) as ProjectConfig; }
    catch { return undefined; }
  });
  message('saveProject', async (root, config) => {
    await writeFile(join(root, configName), JSON.stringify(config, null, 2) + '\n', 'utf8');
  });
  message('createFile', async (path, text) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { encoding: 'utf8', flag: 'wx' });
  });
  message('createDirectory', path => mkdir(path, { recursive: true }).then(() => undefined));
  message('renamePath', async (from, to) => {
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
  });
  message('deletePath', path => rm(path, { recursive: true }).then(() => undefined));
  message('statFiles', async paths => {
    const entries = await Promise.all(paths.map(async path => {
      try {
        const info = await stat(path);
        return [path, { mtimeMs: info.mtimeMs, size: info.size }] as const;
      } catch {
        return [path, null] as const;
      }
    }));
    return Object.fromEntries(entries) as Record<string, FileStat | null>;
  });
  message('hdl', (sources, options, lint, jobId) => runCancellable(jobId, signal => hdlJob(sources, options, lint, join(process.resourcesPath, 'toolchain'), signal)));
  message('cancelJob', async jobId => { activeJobs.get(jobId)?.abort(); });
  message('testbench', (sources, options, jobId) => runCancellable(jobId, signal => testbenchJob(sources, options, signal)));
  message('vivado', (sources, options, jobId) => runCancellable(jobId, signal => vivadoJob(sources, options, signal)));
  message('saveText', async (name, text) => {
    const { filePath } = await dialog.showSaveDialog(window, { defaultPath: name });
    if (!filePath) return undefined;
    await writeFile(filePath, text, 'utf8');
    return filePath;
  });
  message('importNetlist', (netlistText, top, fileName, jobId) => runCancellable(jobId, signal => importNetlistJob(netlistText, top, fileName, join(process.resourcesPath, 'toolchain'), signal)));
  message('vivadoDebugStart', (sources, options) => startVivadoDebug(sources, options));
  message('vivadoDebugCommand', (sessionId, command) => vivadoDebugCommand(sessionId, command));
  message('vivadoDebugStop', sessionId => stopVivadoDebug(sessionId));
  message('validateTools', (options, jobId) => runCancellable(jobId, signal => validateToolsJob(options, join(process.resourcesPath, 'toolchain'), signal)));
  message('readText', path => readFile(path, 'utf8'));
  message('pickFile', async extensions => {
    const chosen = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: extensions?.length ? [{ name: 'Files', extensions }] : undefined,
    });
    return chosen.filePaths[0];
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  void window.loadURL('verilog-ide://workbench/index.html');
}

app.on('window-all-closed', () => app.quit());
