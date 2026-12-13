globalThis.WebPlayUI = (() => {
  function keyFor(id) {
    return "webplay.settings." + id;
  }

  async function loadSettings(meta) {
    const key = keyFor(meta.id);
    let stored = {};
    try {
      const got = await chrome.storage.local.get({ [key]: {} });
      stored = got[key] || {};
    } catch {}
    return Object.assign({}, meta.defaults, stored);
  }

  async function saveSettings(meta, settings) {
    try {
      await chrome.storage.local.set({ [keyFor(meta.id)]: settings });
    } catch {}
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function hint(text) {
    return el("p", "hint", text);
  }

  function renderControls(container, meta, settings, onChange) {
    container.innerHTML = "";

    for (const control of meta.controls || []) {
      const row = el("div", "ctrl ctrl-" + control.type);

      if (control.type === "range") {
        const head = el("div", "ctrl-head");
        const label = el("label", null, control.label);
        const out = el("output", null, String(settings[control.key]));
        head.append(label, out);

        const input = document.createElement("input");
        input.type = "range";
        input.min = String(control.min);
        input.max = String(control.max);
        input.step = String(control.step || 1);
        input.value = String(settings[control.key]);

        const paint = () => {
          const value = Number(input.value);
          const span = Number(control.max) - Number(control.min) || 1;
          const pct = ((value - Number(control.min)) / span) * 100;
          input.style.setProperty("--pct", pct.toFixed(1) + "%");
        };
        paint();

        input.addEventListener("input", () => {
          const value = Number(input.value);
          settings[control.key] = value;
          out.textContent = String(value);
          paint();
          onChange(control.key, value);
        });

        row.append(head, input);
        if (control.hint) row.append(hint(control.hint));
      } else if (control.type === "toggle") {
        const label = el("label", "switch");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = Boolean(settings[control.key]);
        const track = el("span", "track");
        const text = el("span", "switch-text", control.label);
        input.addEventListener("change", () => {
          settings[control.key] = input.checked;
          onChange(control.key, input.checked);
        });
        label.append(input, track, text);
        row.append(label);
        if (control.hint) row.append(hint(control.hint));
      } else if (control.type === "select") {
        const label = el("label", null, control.label);
        const select = document.createElement("select");
        for (const option of control.options || []) {
          const opt = document.createElement("option");
          opt.value = option.value;
          opt.textContent = option.label;
          select.append(opt);
        }
        select.value = settings[control.key];
        select.addEventListener("change", () => {
          settings[control.key] = select.value;
          onChange(control.key, select.value);
        });
        row.append(label, select);
        if (control.hint) row.append(hint(control.hint));
      }

      container.append(row);
    }
  }

  return { keyFor, loadSettings, saveSettings, renderControls };
})();
