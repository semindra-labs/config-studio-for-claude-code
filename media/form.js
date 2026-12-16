// @ts-check
// The page of an edit form. It draws the fields it is sent and sends back what was typed. It can't read or change files.
// All text is added with textContent, so nothing from a file is ever read as HTML.
(() => {
  // @ts-ignore: given by VS Code
  const vscode = acquireVsCodeApi();
  const main = /** @type {HTMLElement} */ (document.getElementById('form'));

  /** @type {any} the last form message */
  let form;
  /** What was typed, by field. Only fields that differ from the file. @type {Map<string, string>} */
  const edits = new Map();
  /** What is in the box below a list and not added yet, by field. @type {Map<string, string>} */
  const typing = new Map();
  /** Whether each section is open, by title. @type {Map<string, boolean>} */
  const open = new Map();
  /** What is being saved. @type {Map<string, string>} */
  let sent = new Map();
  /** @type {Record<string, string>} */
  let problems = {};
  let waiting = false;

  /** @param {string} tag @param {Record<string, any>} [props] @param {(Node | string | undefined | false)[]} children */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') /** @type {any} */ (node).value = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  const fields = () => form.view.groups.flatMap((/** @type {any} */ g) => g.fields);
  const entriesOf = (/** @type {string} */ text) => text.split('\n').filter((t) => t.trim());
  const isSet = (/** @type {any} */ field) => Boolean(field.locked || current(field));
  const current = (/** @type {any} */ field) => edits.get(field.key) ?? field.value;

  function draw() {
    const focused = document.activeElement?.id;
    const top = document.documentElement.scrollTop;
    main.replaceChildren();
    if (!form) return;
    main.append(
      el('h1', {}, form.kind === 'agent' ? `Agent: ${fieldValue('name') || 'no name'}` : `${form.scope} settings`),
      el('p', { class: 'about' }, `${form.kind === 'agent' ? `${form.scope}. ` : ''}${form.file}${form.isNew ? ' (doesn\'t exist yet)' : ''}`),
    );
    if (form.error) main.append(el('p', { class: 'banner', role: 'alert' }, form.error));
    if (form.view) {
      main.append(...form.view.groups.map(drawSection));
      const other = form.view.other;
      const rest = form.kind === 'agent' ? 'The instructions below the fields are changed in the file too.' : '';
      if (other.length || rest) {
        main.append(
          el('section', { 'aria-label': 'In the file only' }, el('h2', {}, 'In the file only'), el('p', { class: 'about' }, [other.length ? `Also in this file: ${other.join(', ')}.` : '', rest].filter(Boolean).join(' '))),
        );
      }
      main.append(
        el(
          'footer',
          {},
          el('button', { id: 'save', type: 'button', onclick: save }, 'Review Changes...'),
          el('button', { id: 'reset', type: 'button', class: 'secondary', onclick: reset }, 'Reset'),
          el('button', { id: 'open', type: 'button', class: 'secondary', onclick: () => vscode.postMessage({ type: 'open' }) }, 'Open File'),
          el('span', { id: 'status', role: 'status' }),
        ),
      );
      showStatus();
    }
    if (focused) document.getElementById(focused)?.focus();
    document.documentElement.scrollTop = top;
  }

  /** Sections with nothing set start closed, so the form is short. The first one is always open at the start. @param {any} group @param {number} n */
  function drawSection(group, n) {
    if (!open.has(group.title)) open.set(group.title, n === 0 || group.fields.some(isSet));
    if (group.fields.some((/** @type {any} */ f) => problems[f.key])) open.set(group.title, true);
    const section = el(
      'details',
      { open: open.get(group.title), ontoggle: () => open.set(group.title, /** @type {HTMLDetailsElement} */ (section).open) },
      el('summary', { id: `section-${n}` }, el('h2', {}, group.title), el('span', { class: 'count', id: `count-${n}` })),
      ...group.fields.map(drawField),
    );
    return section;
  }

  /** @param {string} key */
  function fieldValue(key) {
    return form.view && fields().find((/** @type {any} */ f) => f.key === key)?.value;
  }

  /** @param {any} field */
  function drawField(field) {
    const id = `f-${field.key}`;
    const about = el('p', { class: 'about', id: `${id}-about` });
    const explain = () => {
      const option = field.type === 'choice' && field.options.find((/** @type {any} */ o) => o.value === current(field));
      about.textContent = [field.about, option && option.about].filter(Boolean).join(' ');
    };
    explain();
    const change = (/** @type {string} */ value) => {
      if (value === field.value) edits.delete(field.key);
      else edits.set(field.key, value);
      delete problems[field.key];
      problem.textContent = '';
      box.classList.toggle('changed', edits.has(field.key));
      explain();
      showStatus();
    };
    const problem = el('p', { class: 'problem', id: `${id}-problem`, role: 'alert' }, problems[field.key]);
    const shared = { id, 'aria-describedby': `${id}-about ${id}-problem`, 'aria-invalid': problems[field.key] ? 'true' : undefined };
    const isGroup = !field.locked && (field.type === 'tools' || field.type === 'list');
    const control = field.locked ? el('p', { class: 'locked', id }, field.locked) : field.type === 'tools' ? drawTools(field, shared, change) : field.type === 'list' ? drawPlainList(field, shared, change) : drawControl(field, shared, change);
    const box = el(
      'div',
      { class: `field${edits.has(field.key) ? ' changed' : ''}` },
      el(field.locked || isGroup ? 'div' : 'label', { class: 'label', for: field.locked || isGroup ? undefined : id, id: `${id}-label` }, field.label, ' ', el('code', {}, field.key)),
      about,
      control,
      field.note && el('p', { class: 'note' }, field.note),
      problem,
    );
    return box;
  }

  /** @param {any} field @param {Record<string, any>} shared @param {(value: string) => void} change */
  function drawControl(field, shared, change) {
    const value = current(field);
    const oninput = (/** @type {any} */ e) => change(e.target.value);
    if (field.type === 'choice') {
      const options = [{ value: '', label: 'Not set' }, ...field.options].map((o) => el('option', { value: o.value, selected: o.value === value }, o.label));
      return el('select', { ...shared, onchange: oninput }, ...options);
    }
    if (field.type === 'long') {
      const lines = Math.max(value.split('\n').length, Math.ceil(value.length / 80), 3);
      const area = el('textarea', { ...shared, rows: Math.min(lines, 14), spellcheck: 'true', oninput });
      /** @type {HTMLTextAreaElement} */ (area).value = value;
      return area;
    }
    const list = field.suggestions && el('datalist', { id: `${shared.id}-list` }, ...field.suggestions.map((/** @type {string} */ s) => el('option', { value: s })));
    const input = el('input', { ...shared, type: 'text', inputmode: field.type === 'number' ? 'numeric' : undefined, list: list ? `${shared.id}-list` : undefined, placeholder: 'Not set', spellcheck: 'false', value, oninput });
    return list ? el('div', {}, input, list) : input;
  }

  /** @param {any} field @param {Record<string, any>} shared @param {(value: string) => void} change */
  function drawPlainList(field, shared, change) {
    return el(
      'div',
      { role: 'group', 'aria-labelledby': `${shared.id}-label` },
      drawList({ key: field.key, shared, entries: entriesOf(current(field)), suggestions: field.suggestions, hint: field.suggestions ? 'Type or choose one' : 'Type one', change: (list) => change(list.join('\n')) }),
    );
  }

  /**
   * One row for each entry, and a box to add another. What is in that box counts already, so it can't be forgotten.
   * @param {{ key: string, shared: Record<string, any>, entries: string[], suggestions?: string[], hint: string, change: (entries: string[]) => void, take?: (entry: string) => boolean }} list
   */
  function drawList({ key, shared, entries, suggestions, hint, change, take }) {
    const waitingText = () => typing.get(key) ?? '';
    let rows = [...entries];
    // After a redraw, the text in the box is part of the value too.
    if (waitingText() && rows.at(-1) === waitingText()) rows.pop();
    const send = () => change([...rows, waitingText()].filter((t) => t.trim()));
    const items = el('ul', { class: 'entries' });
    const options = el('datalist', { id: `${shared.id}-list` });

    const drawRows = () => {
      items.replaceChildren(
        ...rows.map((text, n) =>
          el(
            'li',
            {},
            el('input', {
              type: 'text',
              id: `${shared.id}-row-${n}`,
              'aria-label': `Entry ${n + 1}`,
              spellcheck: 'false',
              value: text,
              oninput: (/** @type {any} */ e) => {
                rows[n] = e.target.value;
                send();
              },
            }),
            el('button', { type: 'button', class: 'icon', title: 'Remove', 'aria-label': `Remove ${text}`, onclick: () => remove(n) }, '\u2715'),
          ),
        ),
      );
      options.replaceChildren(...(suggestions ?? []).filter((s) => !rows.includes(s)).map((s) => el('option', { value: s })));
    };
    const remove = (/** @type {number} */ n) => {
      rows.splice(n, 1);
      drawRows();
      send();
      /** @type {HTMLElement} */ (items.children[Math.min(n, rows.length - 1)]?.querySelector('button') ?? box).focus();
    };
    const add = (/** @type {string[]} */ texts) => {
      typing.delete(key);
      /** @type {HTMLInputElement} */ (box).value = '';
      for (const text of texts.map((t) => t.trim())) if (text && !take?.(text) && !rows.includes(text)) rows.push(text);
      drawRows();
      send();
      addButton.toggleAttribute('disabled', true);
      box.focus();
    };
    const box = el('input', {
      ...shared,
      type: 'text',
      'aria-label': `Add: ${hint}`,
      placeholder: hint,
      spellcheck: 'false',
      list: suggestions ? options.id : undefined,
      value: waitingText(),
      oninput: (/** @type {any} */ e) => {
        if (e.target.value.trim()) typing.set(key, e.target.value);
        else typing.delete(key);
        addButton.toggleAttribute('disabled', !typing.has(key));
        send();
      },
      onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        if (waitingText()) add([waitingText()]);
      },
      // A box for one line would join pasted lines into one entry.
      onpaste: (/** @type {ClipboardEvent} */ e) => {
        const text = e.clipboardData?.getData('text') ?? '';
        if (!/[\r\n]/.test(text.trim())) return;
        e.preventDefault();
        add([waitingText(), ...text.split(/[\r\n]+/)]);
      },
    });
    const addButton = el('button', { type: 'button', class: 'secondary', disabled: !waitingText(), onclick: () => add([waitingText()]) }, 'Add');
    drawRows();
    return el('div', {}, items, el('div', { class: 'add' }, box, addButton), suggestions && options);
  }

  /** A box for each known tool, by group, and the rest as a list. @param {any} field @param {Record<string, any>} shared @param {(value: string) => void} change */
  function drawTools(field, shared, change) {
    const known = new Map(field.options.map((/** @type {any} */ o, /** @type {number} */ n) => [o.value, n]));
    /** In the order of the file. A name that is still being typed isn't a tick yet. @type {{ text: string, typed: boolean }[]} */
    let chosen = entriesOf(current(field)).map((text) => ({ text, typed: !known.has(text) || text === typing.get(field.key) }));
    const isTicked = (/** @type {string} */ value) => chosen.some((c) => !c.typed && c.text === value);
    const send = () => {
      change([...new Set(chosen.map((c) => c.text))].join('\n'));
    };
    const toggle = (/** @type {string} */ value, /** @type {boolean} */ on) => {
      chosen = chosen.filter((c) => c.typed || c.text !== value);
      if (!on) return;
      // Back to its old place, so that the preview shows no needless change.
      const before = entriesOf(field.value);
      const place = before.includes(value) ? chosen.findIndex((c) => before.indexOf(c.text) > before.indexOf(value)) : -1;
      chosen.splice(place < 0 ? chosen.length : place, 0, { text: value, typed: false });
    };
    const drawBox = (/** @type {any} */ o) =>
      el(
        'label',
        { class: 'tool', title: o.about },
        el('input', {
          id: `${shared.id}-${known.get(o.value)}`,
          type: 'checkbox',
          checked: isTicked(o.value),
          onchange: (/** @type {any} */ e) => {
            toggle(o.value, e.target.checked);
            send();
          },
        }),
        el('span', {}, o.label),
      );
    const groups = [...new Set(field.options.map((/** @type {any} */ o) => o.group))].map((title) =>
      el(
        'div',
        { class: 'toolgroup', role: 'group', 'aria-label': title },
        el('div', { class: 'grouptitle' }, String(title)),
        el('div', { class: 'tools' }, ...field.options.filter((/** @type {any} */ o) => o.group === title).map(drawBox)),
      ),
    );
    const others = drawList({
      key: field.key,
      shared,
      entries: chosen.filter((c) => c.typed).map((c) => c.text),
      hint: 'Another tool, such as mcp__github__get_issue',
      // The entries keep their places between the known tools.
      change: (list) => {
        const left = list.map((text) => ({ text, typed: true }));
        chosen = [...chosen.flatMap((c) => (c.typed ? left.splice(0, 1) : [c])), ...left];
        send();
      },
      take: (entry) => {
        if (!known.has(entry)) return false;
        toggle(entry, true);
        /** @type {HTMLInputElement} */ (document.getElementById(`${shared.id}-${known.get(entry)}`)).checked = true;
        return true;
      },
    });
    return el('div', { role: 'group', 'aria-labelledby': `${shared.id}-label` }, ...groups, el('div', { class: 'toolgroup' }, el('div', { class: 'grouptitle' }, 'Anything else'), others));
  }

  function showStatus() {
    form?.view?.groups.forEach((/** @type {any} */ group, /** @type {number} */ n) => {
      const text = document.getElementById(`count-${n}`);
      const set = group.fields.filter(isSet).length;
      if (text) text.textContent = set ? `${set} of ${group.fields.length} set` : 'Nothing set';
    });
    const count = edits.size;
    const status = document.getElementById('status');
    if (status) status.textContent = waiting ? 'Waiting for your answer in the preview.' : count ? `${count} change${count === 1 ? '' : 's'}, not saved yet` : 'No changes';
    for (const id of ['save', 'reset']) /** @type {HTMLButtonElement | null} */ (document.getElementById(id))?.toggleAttribute('disabled', !count || waiting);
  }

  function save() {
    if (!edits.size || waiting) return;
    waiting = true;
    sent = new Map(edits);
    const changes = Object.fromEntries(fields().filter((/** @type {any} */ f) => sent.has(f.key)).map((/** @type {any} */ f) => [f.key, { from: f.value, to: sent.get(f.key) }]));
    vscode.postMessage({ type: 'save', changes });
    showStatus();
  }

  function reset() {
    edits.clear();
    typing.clear();
    problems = {};
    draw();
  }

  window.addEventListener('message', ({ data }) => {
    if (data.type === 'form') {
      // With an error there are no new values, so the fields and what was typed stay.
      form = data.error && form ? { ...form, error: data.error } : data;
      if (form.view) {
        const byKey = new Map(fields().map((/** @type {any} */ f) => [f.key, f]));
        for (const [key, value] of edits) if (!byKey.has(key) || byKey.get(key).locked || byKey.get(key).value === value) {
          edits.delete(key);
          typing.delete(key);
        }
      }
      draw();
    } else if (data.type === 'problems') {
      problems = data.problems;
      draw();
      const first = fields().find((/** @type {any} */ f) => problems[f.key]);
      const control = first && document.getElementById(`f-${first.key}`);
      control?.focus();
      // Clear of the bar at the bottom, with the message in view.
      control?.scrollIntoView({ block: 'center' });
    } else if (data.type === 'saved') {
      // What was typed after that isn't saved yet.
      for (const [key, value] of sent) {
        if (edits.get(key) !== value) continue;
        edits.delete(key);
        typing.delete(key);
      }
      draw();
    } else if (data.type === 'idle') {
      waiting = false;
      showStatus();
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
