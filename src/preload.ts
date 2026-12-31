import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Desktop } from './protocol';

const desktop: Desktop = {
  open: () => ipcRenderer.invoke('open'),
  openFolder: () => ipcRenderer.invoke('openFolder'),
  openPaths: paths => ipcRenderer.invoke('openPaths', paths),
  takeFiles: () => ipcRenderer.invoke('takeFiles'),
  onFilesAvailable: listener => { ipcRenderer.on('files-available', () => listener()); },
  save: (source, as) => ipcRenderer.invoke('save', source, as),
  directory: () => ipcRenderer.invoke('directory'),
  loadProject: root => ipcRenderer.invoke('loadProject', root),
  saveProject: (root, config) => ipcRenderer.invoke('saveProject', root, config),
  createFile: (path, text) => ipcRenderer.invoke('createFile', path, text),
  createDirectory: path => ipcRenderer.invoke('createDirectory', path),
  renamePath: (from, to) => ipcRenderer.invoke('renamePath', from, to),
  deletePath: path => ipcRenderer.invoke('deletePath', path),
  statFiles: paths => ipcRenderer.invoke('statFiles', paths),
  pathForFile: file => webUtils.getPathForFile(file),
  hdl: (sources, options, lint, jobId) => ipcRenderer.invoke('hdl', sources, options, lint, jobId),
  cancelJob: jobId => ipcRenderer.invoke('cancelJob', jobId),
  testbench: (sources, options, jobId) => ipcRenderer.invoke('testbench', sources, options, jobId),
  vivado: (sources, options, jobId) => ipcRenderer.invoke('vivado', sources, options, jobId),
  saveText: (name, text) => ipcRenderer.invoke('saveText', name, text),
  pickFile: extensions => ipcRenderer.invoke('pickFile', extensions),
  importNetlist: (netlistText, top, fileName, jobId) => ipcRenderer.invoke('importNetlist', netlistText, top, fileName, jobId),
  vivadoDebugStart: (sources, options) => ipcRenderer.invoke('vivadoDebugStart', sources, options),
  vivadoDebugCommand: (sessionId, command) => ipcRenderer.invoke('vivadoDebugCommand', sessionId, command),
  vivadoDebugStop: sessionId => ipcRenderer.invoke('vivadoDebugStop', sessionId),
  validateTools: (options, jobId) => ipcRenderer.invoke('validateTools', options, jobId),
  readText: path => ipcRenderer.invoke('readText', path),
};
contextBridge.exposeInMainWorld('desktop', desktop);
