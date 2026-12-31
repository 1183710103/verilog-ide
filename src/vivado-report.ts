export interface VivadoSummary {
  luts?: number;
  registers?: number;
  dsps?: number;
  brams?: number;
  wns?: number;
  tns?: number;
  whs?: number;
  ths?: number;
  clockPeriod?: number;
  fmax?: number;
}

function numberValue(value: string) {
  const cleaned = value.replaceAll(',', '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
  return Number(cleaned);
}

export function parseUtilization(report: string) {
  const summary: Pick<VivadoSummary, 'luts' | 'registers' | 'dsps' | 'brams'> = {};
  const rows: { name: string; used?: number; available?: number; percent?: number }[] = [];
  for (const line of report.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.length < 2) continue;
    const name = cells[0];
    if (!name || /^[-+]+$/.test(name) || /^Site Type$/i.test(name) || /^Instance Type$/i.test(name)) continue;
    const used = numberValue(cells[1]);
    if (used === undefined) continue;
    const available = cells[2] ? numberValue(cells[2]) : undefined;
    const percentText = cells.find(cell => /%$/.test(cell));
    const percent = percentText ? numberValue(percentText.slice(0, -1)) : undefined;
    rows.push({ name, used, available, percent });
  }
  const find = (...names: string[]) => {
    for (const pattern of names) {
      const row = rows.find(item => new RegExp(pattern, 'i').test(item.name));
      if (row) return row.used;
    }
    return undefined;
  };
  summary.luts = find('^Slice LUTs', '^CLB LUTs', '^LUT as Logic', '^Total LUTs');
  if (summary.luts === undefined) summary.luts = rows.find(row => /\bLUTs?\b/i.test(row.name) && !/memory/i.test(row.name))?.used;
  summary.registers = find('^Slice Registers', '^CLB Registers', '^Register as Flip Flop', '^FDRE', '^FDCE', '^FDSE', '^FDPE');
  if (summary.registers === undefined) summary.registers = rows.find(row => /register|flip.?flop/i.test(row.name))?.used;
  summary.dsps = find('^DSPs', '^DSP48', '^DSP58');
  summary.brams = find('^Block RAM Tile', '^RAMB36', '^RAMB18');
  return { summary, rows };
}

export function parseTiming(report: string) {
  const summary: Pick<VivadoSummary, 'wns' | 'tns' | 'whs' | 'ths'> = {};
  const lines = report.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const header = lines[index];
    if (!/WNS\(ns\)/.test(header)) continue;
    const columns = header.split('|').map(cell => cell.trim()).filter(Boolean);
    const valuesLine = lines.slice(index + 1, index + 4).find(line => /\|/.test(line) && /\d/.test(line));
    if (!valuesLine) continue;
    const values = valuesLine.split('|').map(cell => cell.trim()).filter(Boolean);
    const read = (name: string) => {
      const column = columns.findIndex(cell => cell.startsWith(name));
      if (column < 0) return undefined;
      return numberValue(values[column] ?? '');
    };
    summary.wns ??= read('WNS');
    summary.tns ??= read('TNS');
    summary.whs ??= read('WHS');
    summary.ths ??= read('THS');
    if (Object.values(summary).some(value => value !== undefined)) break;
  }
  if (summary.wns === undefined) {
    const match = /WNS\(ns\)\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i.exec(report);
    if (match) summary.wns = Number(match[1]);
  }
  return summary;
}

export function parseSdcClockPeriod(sdc: string) {
  const match = /\bcreate_clock\b[^\n]*?-period\s+(\d+(?:\.\d+)?)/i.exec(sdc);
  return match ? Number(match[1]) : undefined;
}

export function summarizeVivado(utilization: string, timing: string, sdc = '') {
  const summary: VivadoSummary = { ...parseUtilization(utilization).summary, ...parseTiming(timing) };
  summary.clockPeriod = parseSdcClockPeriod(sdc);
  if (summary.clockPeriod && summary.wns !== undefined) {
    const achieved = summary.clockPeriod - summary.wns;
    if (achieved > 0) summary.fmax = Math.round((1000 / achieved) * 1000) / 1000;
  }
  return summary;
}
