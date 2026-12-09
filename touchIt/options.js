const DEFAULT_REPULSION = 55;

const slider = document.getElementById("repulsion");
const valueOut = document.getElementById("value");
const humanOut = document.getElementById("human");
const statusOut = document.getElementById("status");

let saveTimer = null;
let statusTimer = null;

function clamp(value) {
  return Math.max(0, Math.min(100, value));
}

function describe(value) {
  if (value === 0) return "Off (no push)";
  if (value < 25) return "Gentle nudge";
  if (value < 50) return "Playful";
  if (value < 75) return "Chaotic";
  if (value < 100) return "Pure panic";
  return "Maximum chaos";
}

function paint() {
  const value = clamp(parseInt(slider.value, 10) || 0);
  valueOut.textContent = String(value);
  humanOut.textContent = describe(value);
  slider.style.setProperty("--pct", value + "%");
}

async function save() {
  const repulsion = clamp(parseInt(slider.value, 10) || 0);
  await chrome.storage.local.set({ repulsion });
  statusOut.textContent = "Saved";
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusOut.textContent = "";
  }, 1600);
}

async function load() {
  const { repulsion } = await chrome.storage.local.get({ repulsion: DEFAULT_REPULSION });
  slider.value = String(clamp(Number(repulsion) || 0));
  paint();
}

slider.addEventListener("input", () => {
  paint();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    save().catch(() => {});
  }, 200);
});

document.getElementById("reset").addEventListener("click", () => {
  slider.value = String(DEFAULT_REPULSION);
  paint();
  clearTimeout(saveTimer);
  save().catch(() => {});
});

load().catch(() => {});
