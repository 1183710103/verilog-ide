import { bindLintSettings } from './lint-settings';
import { bindTabs } from './tabs';
import { t, translate, type MessageKey } from './i18n';
import { scriptProblem, synthesisScript } from './synthesis-script';
import type { BuildOptions, ExternalTools } from './protocol';

type Mode = BuildOptions['mode'];
type Template = NonNullable<BuildOptions['template']>;
type Profile = Pick<BuildOptions, 'mode' | 'hierarchy' | 'observe' | 'abc' | 'optimize'> & {
  template: Template;
  script: string;
};

const hints = {
  rtl: 'templateRtlHint', rtlFull: 'templateRtlFullHint', gate: 'templateGateHint',
  area: 'templateAreaHint', timing: 'templateTimingHint', arithmetic: 'templateArithmeticHint',
} as const;

function defaults(template: Template): Profile {
  const mode: Mode = template === 'rtl' || template === 'rtlFull' ? 'rtl' : 'gate';
  const debug = template === 'rtl' || template === 'gate';
  const flags = { mode, template, hierarchy: debug, observe: debug, optimize: true, abc: mode === 'gate' && !debug };
  return { ...flags, script: synthesisScript(flags) };
}

export function bindSynthesisSettings(getMode: () => Mode, onChange: (mode: Mode) => void, onLintChange: () => void) {
  const dialog = document.querySelector<HTMLDialogElement>('#settings-dialog')!;
  const form = dialog.querySelector('form')!;
  const lint = bindLintSettings();
  const standard = form.querySelector<HTMLSelectElement>('#standard')!;
  const template = form.querySelector<HTMLSelectElement>('#synth-template')!;
  const reset = form.querySelector<HTMLButtonElement>('#script-reset')!;
  const input = (id: string) => form.querySelector<HTMLInputElement>('#' + id)!;
  const area = (id: string) => form.querySelector<HTMLTextAreaElement>('#' + id)!;
  const lines = (id: string) => area(id).value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const script = area('yosys-script');
  const numbers = document.getElementById('script-lines')!;
  const switches = ['hierarchy', 'observe', 'optimize', 'abc'] as const;
  const activate = bindTabs({ general: 'general-tab', inputs: 'inputs-tab', lint: 'lint-tab' });

  function readInputs() {
    return {
      standard: standard.value as BuildOptions['standard'], top: input('top').value.trim(),
      includes: lines('includes'), defines: lines('defines'), parameters: lines('parameters'),
    };
  }
  function readTools() {
    return {
      iverilogBin: input('iverilog-bin').value.trim(),
      vivadoBin: input('vivado-bin').value.trim(),
      vivadoPart: input('vivado-part').value.trim(),
      sdcFile: input('sdc-file').value.trim(),
      simTop: input('sim-top').value.trim(),
    };
  }

  // The two schematic tabs recall their own last saved template. Drafts never
  // reach a pending lint or synthesis job, even while switching templates.
  let saved = readInputs();
  let savedTools = readTools();
  const selected: Record<Mode, Template> = { rtl: 'rtl', gate: 'gate' };
  const profiles = new Map<Template, Profile>();
  const drafts = new Map<Template, Profile>();
  let current: Profile;
  let initial: Profile;
  let lineCount = 0;
  const profile = (name: Template) => profiles.get(name) ?? defaults(name);

  function showArguments() {
    const args = ['inputs.f', '--std ' + standard.value];
    if (input('top').value) args.push('--top ' + input('top').value);
    if (input('hierarchy').checked) args.push('--best-effort-hierarchy');
    document.getElementById('option-hint')!.textContent = args.join('  ·  ');
  }

  function updateEditor() {
    current.script = script.value;
    const custom = current.script !== synthesisScript(current);
    const skipBalance = current.template === 'timing' && !current.abc && !custom;
    document.getElementById('template-hint')!.textContent = t(skipBalance ? 'abcOff' : hints[current.template]);
    for (const id of ['observe', 'optimize', 'abc']) input(id).disabled = custom;
    document.getElementById('script-edited')!.hidden = !custom;
    document.getElementById('commands-hint')!.textContent = t(custom ? 'scriptCustomHint' : 'commandsHint');
    reset.disabled = !custom && switches.every(id => current[id] === initial[id]);
    script.setCustomValidity('');
    const count = script.value.split('\n').length;
    if (lineCount !== count) {
      lineCount = count;
      numbers.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n');
    }
    numbers.scrollTop = script.scrollTop;
  }

  function showProfile(next: Profile) {
    current = { ...next };
    initial = defaults(current.template);
    template.value = current.template;
    for (const id of switches) input(id).checked = current[id];
    input('abc').closest('label')!.hidden = current.mode !== 'gate';
    input('optimize').closest('label')!.hidden = current.mode !== 'rtl';
    script.value = current.script;
    script.scrollTop = script.scrollLeft = 0;
    showArguments();
    updateEditor();
  }

  template.onchange = () => {
    drafts.set(current.template, current);
    const name = template.value as Template;
    showProfile(drafts.get(name) ?? profile(name));
  };
  reset.onclick = () => showProfile(initial);
  script.oninput = updateEditor;
  script.onscroll = () => { numbers.scrollTop = script.scrollTop; };
  standard.onchange = input('top').oninput = showArguments;
  for (const id of switches) {
    input(id).onchange = () => {
      current[id] = input(id).checked;
      if (id === 'hierarchy') showArguments();
      else script.value = synthesisScript(current);
      updateEditor();
    };
  }

  // Reveal the invalid control before Chromium focuses it on submission.
  input('lint-extra').oninvalid = () => activate('lint');
  input('top').oninvalid = script.oninvalid = () => activate('general');

  form.onsubmit = () => {
    const issue = scriptProblem(script.value);
    if (issue) {
      script.setCustomValidity(t(issue === 'source' ? 'scriptSourceRequired' : 'scriptDesignRequired'));
      script.reportValidity();
      return false;
    }
    const changed = lint.save();
    if (changed === 'invalid') return false;
    const next = readInputs();
    const nextTools = readTools();
    current.script = script.value;
    const previous = profile(selected[getMode()]);
    selected[current.mode] = current.template;
    profiles.set(current.template, { ...current });
    if (JSON.stringify([next, current, nextTools]) !== JSON.stringify([saved, previous, savedTools])) {
      saved = next;
      savedTools = nextTools;
      onChange(current.mode);
    } else if (changed === 'changed') onLintChange();
  };
  document.getElementById('add-include')!.onclick = async () => {
    const path = await window.desktop.directory();
    if (path && dialog.open) area('includes').value = [...lines('includes'), path].join('\n');
  };
  for (const [buttonId, fieldId] of [['pick-iverilog-bin', 'iverilog-bin'], ['pick-vivado-bin', 'vivado-bin']] as const) {
    document.getElementById(buttonId)!.onclick = async () => {
      const path = await window.desktop.directory();
      if (path && dialog.open) input(fieldId).value = path;
    };
  }
  document.getElementById('pick-sdc')!.onclick = async () => {
    const path = await window.desktop.pickFile(['sdc', 'xdc', 'tcl']);
    if (path && dialog.open) input('sdc-file').value = path;
  };
  const toolNames: Record<string, MessageKey> = {
    yosys: 'toolYosys', slang: 'toolSlang', iverilog: 'toolIverilog', vvp: 'toolVvp',
    vivado: 'toolVivado', xvlog: 'toolXvlog', xelab: 'toolXelab', xsim: 'toolXsim',
  };
  const validateButton = document.getElementById('validate-tools') as HTMLButtonElement;
  const checkStatus = document.getElementById('tool-check-status')!;
  const checkResults = document.getElementById('tool-check-results')!;
  validateButton.onclick = async () => {
    validateButton.disabled = true;
    checkStatus.className = '';
    checkStatus.textContent = t('validatingTools');
    checkResults.replaceChildren();
    try {
      const result = await window.desktop.validateTools({ iverilogBin: input('iverilog-bin').value.trim(), vivadoBin: input('vivado-bin').value.trim() });
      checkStatus.className = result.ok ? 'ok' : 'error';
      checkStatus.textContent = t(result.ok ? 'toolCheckAllOk' : 'toolCheckSomeFailed');
      checkResults.replaceChildren(...result.items.map(item => {
        const row = document.createElement('li');
        row.className = item.ok ? 'ok' : 'fail';
        const name = document.createElement('strong');
        name.textContent = t(toolNames[item.id] ?? 'toolYosys');
        const state = document.createElement('span');
        state.className = 'tool-state';
        state.textContent = t(item.ok ? 'toolStatusOk' : 'toolStatusFailed');
        const detail = document.createElement('small');
        const reason = item.ok ? item.version : (item.error === 'missing' ? t('toolMissing') : item.error === 'notFound' ? t('toolNotFound') : t('toolFailed')) + (item.detail ? ' · ' + item.detail : '');
        detail.textContent = [item.path, reason].filter(Boolean).join('  ·  ');
        row.append(name, state, detail);
        return row;
      }));
    } catch (error) {
      checkStatus.className = 'error';
      checkStatus.textContent = translate(error instanceof Error ? error.message : String(error));
    } finally {
      validateButton.disabled = false;
    }
  };

  document.getElementById('settings')!.onclick = () => {
    standard.value = saved.standard;
    input('top').value = saved.top;
    for (const id of ['includes', 'defines', 'parameters'] as const) area(id).value = saved[id].join('\n');
    for (const [id, value] of [['iverilog-bin', savedTools.iverilogBin], ['vivado-bin', savedTools.vivadoBin], ['vivado-part', savedTools.vivadoPart], ['sdc-file', savedTools.sdcFile], ['sim-top', savedTools.simTop]] as const) input(id).value = value;
    lint.open();
    activate('general');
    drafts.clear();
    showProfile(profile(selected[getMode()]));
    dialog.showModal();
  };
  type Inputs = ReturnType<typeof readInputs>;
  const templates: Template[] = ['rtl', 'rtlFull', 'gate', 'area', 'timing', 'arithmetic'];
  function validInputs(value: unknown): value is Inputs {
    const item = value as Partial<Inputs> | undefined;
    return !!item && ['1364-2005', '1800-2017', '1800-2023'].includes(item.standard ?? '') &&
      typeof item.top === 'string' && ['includes', 'defines', 'parameters'].every(key =>
        Array.isArray((item as Record<string, unknown>)[key]) && ((item as Record<string, unknown>)[key] as unknown[]).every(entry => typeof entry === 'string'));
  }
  function validProfile(value: unknown): value is Profile {
    const item = value as Partial<Profile> | undefined;
    return !!item && templates.includes(item.template as Template) && ['rtl', 'gate'].includes(item.mode ?? '') &&
      ['hierarchy', 'observe', 'optimize', 'abc'].every(key => typeof (item as Record<string, unknown>)[key] === 'boolean') &&
      typeof item.script === 'string';
  }
  return {
    get options(): BuildOptions { return { ...saved, ...profile(selected[getMode()]) }; },
    get lint() { return lint.config; },
    get liveLint() { return lint.live; },
    get tools(): ExternalTools { return { iverilogBin: savedTools.iverilogBin, vivadoBin: savedTools.vivadoBin }; },
    get vivadoTools() { return { ...savedTools }; },
    resetProjectFields() {
      saved = { ...saved, top: '', includes: [], defines: [], parameters: [] };
    },
    serialize() {
      return { inputs: saved, selected: { ...selected }, profiles: Object.fromEntries(profiles), lint: lint.serialize(), tools: savedTools };
    },
    restore(value: unknown) {
      const state = value as { inputs?: unknown; selected?: Record<Mode, Template>; profiles?: Record<string, unknown>; lint?: unknown; tools?: Record<string, unknown> } | undefined;
      if (!state) return false;
      let changed = false;
      if (validInputs(state.inputs)) { saved = structuredClone(state.inputs); changed = true; }
      if (state.tools) {
        const valid = (key: keyof typeof savedTools, value: unknown) => typeof value === 'string' && value.length < 1024;
        const next = { ...savedTools };
        let toolsChanged = false;
        for (const key of ['iverilogBin', 'vivadoBin', 'vivadoPart', 'sdcFile', 'simTop'] as const) {
          if (valid(key, state.tools[key])) { next[key] = state.tools[key] as string; toolsChanged = true; }
        }
        if (toolsChanged) { savedTools = next; changed = true; }
      }
      if (state.selected) for (const mode of ['rtl', 'gate'] as const) {
        const name = state.selected[mode];
        if (templates.includes(name)) selected[mode] = name;
      }
      if (state.profiles) for (const name of templates) {
        const item = state.profiles[name];
        if (validProfile(item)) profiles.set(name, structuredClone(item));
      }
      if (lint.restore(state.lint)) changed = true;
      if (Object.keys(profiles).length) changed = true;
      return changed;
    },
  };
}
