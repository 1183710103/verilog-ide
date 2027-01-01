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
  saveText: (name, text) => ipcRenderer.invoke('saveText', name, text),
};
contextBridge.exposeInMainWorld('desktop', desktop);
