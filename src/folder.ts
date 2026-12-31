import { randomUUID } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Source } from './protocol';

export const hdlExtensions = ['v', 'sv', 'vh', 'svh'];

export function isHdlFile(name: string) {
  return hdlExtensions.includes(extname(name).slice(1).toLowerCase());
}

export async function readSource(path: string): Promise<Source> {
  const info = await stat(path);
  return { id: randomUUID(), name: basename(path), path, text: await readFile(path, 'utf8'), mtimeMs: info.mtimeMs };
}

export async function readFolder(root: string): Promise<{ sources: Source[]; failed: string[] }> {
  const files: string[] = [];
  const failed: string[] = [];
  const visited = new Set<string>();
  async function walk(directory: string) {
    let real: string;
    try { real = await realpath(directory); }
    catch { failed.push(directory); return; }
    if (visited.has(real)) return;
    visited.add(real);
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch { failed.push(directory); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await walk(path);
      } else if (entry.isFile() && isHdlFile(entry.name)) {
        files.push(path);
      } else if (entry.isSymbolicLink()) {
        try {
          const target = await stat(path);
          if (target.isFile() && isHdlFile(entry.name)) files.push(path);
        } catch { /* Ignore broken links. */ }
      }
    }
  }
  try {
    const info = await stat(root);
    if (!info.isDirectory()) return { sources: [], failed: [root] };
    await walk(root);
  } catch {
    return { sources: [], failed: [root] };
  }
  const results = await Promise.allSettled(files.map(readSource));
  return {
    sources: results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []),
    failed: [...failed, ...files.filter((_path, index) => results[index].status === 'rejected')],
  };
}
