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
      for (const group of form.view.groups) main.append(el('section', { 'aria-label': group.title }, el('h2', {}, group.title), ...group.fields.map(drawField)));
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
    const isTools = field.type === 'tools' && !field.locked;
    const control = field.locked ? el('p', { class: 'locked', id }, field.locked) : isTools ? drawTools(field, shared, change) : drawControl(field, shared, change);
    const box = el(
      'div',
      { class: `field${edits.has(field.key) ? ' changed' : ''}` },
      el(field.locked || isTools ? 'div' : 'label', { class: 'label', for: field.locked || isTools ? undefined : id, id: `${id}-label` }, field.label, ' ', el('code', {}, field.key)),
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
    if (field.type === 'long' || field.type === 'list') {
      const lines = Math.max(value.split('\n').length, Math.ceil(value.length / 80), field.type === 'long' ? 3 : 2);
      const area = el('textarea', { ...shared, rows: Math.min(lines, 14), spellcheck: field.type === 'long' ? 'true' : 'false', oninput });
      /** @type {HTMLTextAreaElement} */ (area).value = value;
      return area;
    }
    const list = field.suggestions && el('datalist', { id: `${shared.id}-list` }, ...field.suggestions.map((/** @type {string} */ s) => el('option', { value: s })));
    const input = el('input', { ...shared, type: 'text', inputmode: field.type === 'number' ? 'numeric' : undefined, list: list ? `${shared.id}-list` : undefined, placeholder: 'Not set', spellcheck: 'false', value, oninput });
    return list ? el('div', {}, input, list) : input;
  }

  /** A box for each known tool, and the rest as text. @param {any} field @param {Record<string, any>} shared @param {(value: string) => void} change */
  function drawTools(field, shared, change) {
    const known = new Set(field.options.map((/** @type {any} */ o) => o.value));
    let chosen = current(field).split('\n').filter(Boolean);
    const boxes = field.options.map((/** @type {any} */ o, /** @type {number} */ n) =>
      el(
        'label',
        { class: 'tool', title: o.about },
        el('input', {
          id: `${shared.id}-${n}`,
          type: 'checkbox',
          checked: chosen.includes(o.value),
          onchange: (/** @type {any} */ e) => {
            chosen = e.target.checked ? [...chosen, o.value] : chosen.filter((/** @type {string} */ t) => t !== o.value);
            change(chosen.join('\n'));
          },
        }),
        el('span', {}, o.label),
      ),
    );
    const others = chosen.filter((/** @type {string} */ t) => !known.has(t));
    const area = el('textarea', {
      ...shared,
      rows: Math.max(others.length, 2),
      spellcheck: 'false',
      'aria-label': 'Other tools, one on each line',
      placeholder: 'Other tools, one on each line',
      oninput: (/** @type {any} */ e) => {
        const typed = e.target.value.split('\n').filter((/** @type {string} */ t) => t.trim() && !known.has(t.trim()));
        chosen = [...chosen.filter((/** @type {string} */ t) => known.has(t)), ...typed];
        change(chosen.join('\n'));
      },
    });
    /** @type {HTMLTextAreaElement} */ (area).value = others.join('\n');
    return el('div', { role: 'group', 'aria-labelledby': `${shared.id}-label` }, el('div', { class: 'tools' }, ...boxes), area);
  }

  function showStatus() {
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
    problems = {};
    draw();
  }

  window.addEventListener('message', ({ data }) => {
    if (data.type === 'form') {
      // With an error there are no new values, so the fields and what was typed stay.
      form = data.error && form ? { ...form, error: data.error } : data;
      if (form.view) {
        const byKey = new Map(fields().map((/** @type {any} */ f) => [f.key, f]));
        for (const [key, value] of edits) if (!byKey.has(key) || byKey.get(key).locked || byKey.get(key).value === value) edits.delete(key);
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
      for (const [key, value] of sent) if (edits.get(key) === value) edits.delete(key);
      draw();
    } else if (data.type === 'idle') {
      waiting = false;
      showStatus();
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
