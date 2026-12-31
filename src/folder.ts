import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Source } from './protocol';

export const hdlExtensions = ['v', 'sv', 'vh', 'svh'];

export function isHdlFile(name: string) {
  return hdlExtensions.includes(extname(name).slice(1).toLowerCase());
}

export async function readSource(path: string): Promise<Source> {
  return { id: randomUUID(), name: basename(path), path, text: await readFile(path, 'utf8') };
}

export async function readFolder(root: string): Promise<{ sources: Source[]; failed: string[] }> {
  const files: string[] = [];
  async function walk(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await walk(path);
      } else if (entry.isFile() && isHdlFile(entry.name)) {
        files.push(path);
      }
    }
  }
  await walk(root);
  const results = await Promise.allSettled(files.map(readSource));
  return {
    sources: results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []),
    failed: files.filter((_path, index) => results[index].status === 'rejected'),
  };
}
