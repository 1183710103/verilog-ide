import { isTestbenchSource } from './testbench';

export interface TopSource {
  name: string;
  text: string;
}

export interface DetectedTops {
  designTop?: string;
  testbenchTop?: string;
  roots: string[];
  modules: string[];
  testbenchModules: string[];
}

interface ModuleDef {
  name: string;
  file: string;
  body: string;
  testbench: boolean;
}

function stripCommentsAndStrings(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"/g, match =>
    /[\r\n]/.test(match) ? match.replace(/[^\r\n]/g, ' ') : ' ');
}

function moduleDefinitions(file: TopSource): ModuleDef[] {
  const clean = stripCommentsAndStrings(file.text);
  const defs: ModuleDef[] = [];
  for (const match of clean.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g)) {
    const start = match.index!;
    const end = clean.indexOf('endmodule', start + match[0].length);
    const body = clean.slice(start, end >= 0 ? end : clean.length);
    const header = body.slice(0, Math.max(0, body.indexOf(';')));
    const portHeader = header.replace(/#\s*\([\s\S]*?\)\s*/g, '');
    const openPort = portHeader.indexOf('(');
    const portless = openPort < 0 || /^\s*\)/.test(portHeader.slice(openPort + 1));
    const hasStimulusDelay = /\binitial\b[\s\S]*?#\s*(?:\d|\()/.test(body) || /\balways\b[\s\S]*?#\s*(?:\d|\()/.test(body);
    const hasMarkers = /\$(?:finish|stop|dumpvars|dumpfile)\b/.test(body) ||
      (/\binitial\b[\s\S]{0,400}?#\s*\d/.test(body) && /\$(?:display|monitor|write)\b|\balways\s*#/.test(body)) ||
      (portless && hasStimulusDelay) ||
      /(?:^|_)tb(?:$|_)|testbench/i.test(match[1]);
    defs.push({
      name: match[1],
      file: file.name,
      body,
      testbench: hasMarkers || isTestbenchSource(file.name, file.text),
    });
  }
  return defs;
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Identify design and testbench top modules from the module instantiation graph. */
export function detectTopModules(files: TopSource[]): DetectedTops {
  const defs = files.flatMap(moduleDefinitions);
  if (!defs.length) return { roots: [], modules: [], testbenchModules: [] };
  const names = [...new Set(defs.map(def => def.name))];
  const instantiated = new Set<string>();
  const children = new Map<string, Set<string>>();
  for (const def of defs) {
    const set = new Set<string>();
    for (const name of names) {
      if (name === def.name) continue;
      const pattern = new RegExp(`(?<![\\w$.])${escapeRegex(name)}\\s*(?:#\\s*\\([^)]*\\)\\s*)?(?:\\\\\\S+|[A-Za-z_]\\w*)\\s*\\(`);
      if (pattern.test(def.body)) { set.add(name); instantiated.add(name); }
    }
    children.set(def.name, set);
  }
  const testbench = defs.filter(def => def.testbench);
  const design = defs.filter(def => !def.testbench);
  const designNames = new Set(design.map(def => def.name));
  const tbNames = new Set(testbench.map(def => def.name));
  const designInstantiated = new Set<string>();
  const tbInstantiated = new Set<string>();
  for (const def of design) for (const child of children.get(def.name) ?? []) {
    if (designNames.has(child)) designInstantiated.add(child);
  }
  for (const def of testbench) for (const child of children.get(def.name) ?? []) {
    if (tbNames.has(child)) tbInstantiated.add(child);
  }
  const designRoots = new Set([...designNames].filter(name => !designInstantiated.has(name)));
  const tbRoots = new Set([...tbNames].filter(name => !tbInstantiated.has(name)));
  const roots = [...new Set([...designRoots, ...tbRoots])];
  const designPool = design.filter(def => designRoots.has(def.name));
  const candidates = designPool.length ? designPool : design;
  const designScore = (def: ModuleDef) => {
    let score = 0;
    if (/^(?:top|main|core|design|cpu|soc|chip)$/i.test(def.name)) score += 100;
    if (def.file.replace(/\.[^.]+$/, '').toLowerCase() === def.name.toLowerCase()) score += 40;
    score += (children.get(def.name)?.size ?? 0) * 15;
    score += def.body.length > 80 ? 1 : 0;
    return score;
  };
  const designTop = [...candidates].sort((a, b) => designScore(b) - designScore(a))[0]?.name;
  const tbPool = testbench.filter(def => tbRoots.has(def.name));
  const tbCandidates = tbPool.length ? tbPool : testbench;
  const tbScore = (def: ModuleDef) => {
    let score = 0;
    if (/(?:^|_)tb(?:$|_)|testbench/i.test(def.name)) score += 100;
    if (/\$(?:finish|stop|dumpvars|dumpfile)\b/.test(def.body)) score += 40;
    if (/\$(?:display|monitor|write)\b/.test(def.body)) score += 10;
    if ([...(children.get(def.name) ?? [])].some(name => designNames.has(name))) score += 30;
    if (tbRoots.has(def.name)) score += 20;
    return score;
  };
  const testbenchTop = [...tbCandidates].sort((a, b) => tbScore(b) - tbScore(a))[0]?.name;
  return {
    designTop, testbenchTop: testbenchTop ?? designTop, roots,
    modules: names,
    testbenchModules: [...new Set(testbench.map(def => def.name))],
  };
}
