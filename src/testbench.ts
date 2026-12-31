/** Conservative heuristic for testbench files that should not enter built-in synthesis. */
export function isTestbenchSource(name: string, text: string) {
  const base = name.replace(/\.[^.]+$/, '');
  if (/(?:^|[_.-])(?:tb|testbench)(?:[_.-]|$)|(?:^|[_.-])tb$|^tb[_.-]/i.test(base)) return true;
  const modules = [...text.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g)].map(match => match[1]);
  if (modules.some(item => /(?:^|_)tb(?:$|_)|testbench|_tb_/i.test(item))) return true;
  if (/\$(?:finish|stop|dumpvars|dumpfile)\b/.test(text)) return true;
  if (/\binitial\b[\s\S]{0,400}?#\s*\d/.test(text) && /\$(?:display|monitor|write)\b|\balways\s*#/.test(text)) return true;
  return false;
}
