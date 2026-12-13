const EFFECTS = globalThis.WEBPLAY_EFFECTS || [];
const listEl = document.getElementById("list");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function renderCard(meta) {
  const card = el("section", "card feature");
  card.style.setProperty("--accent", meta.accent);
  card.style.setProperty("--accent-soft", meta.accent + "33");

  const head = el("div", "card-head");
  const emoji = el("span", "emoji", meta.emoji || "🎮");
  const text = el("div");
  text.append(el("h2", null, meta.name), el("p", "blurb", meta.blurb || ""));
  head.append(emoji, text);

  const controls = el("div", "controls");
  const settings = await WebPlayUI.loadSettings(meta);
  let timer = null;

  WebPlayUI.renderControls(controls, meta, settings, () => {
    clearTimeout(timer);
    timer = setTimeout(() => WebPlayUI.saveSettings(meta, settings), 150);
  });

  card.append(head, controls);
  return card;
}

(async function init() {
  for (const meta of EFFECTS) {
    const card = await renderCard(meta);
    listEl.append(card);
  }
})();
