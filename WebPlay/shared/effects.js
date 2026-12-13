globalThis.WEBPLAY_EFFECTS = [
  {
    id: "touchit",
    name: "touchIt",
    emoji: "🫧",
    accent: "#ff2d55",
    blurb: "Every element dodges your cursor.",
    defaults: { repulsion: 55 },
    controls: [
      {
        key: "repulsion",
        label: "Repulsion",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "0 means no push. Higher values throw elements further from the cursor."
      }
    ]
  },
  {
    id: "bounceit",
    name: "bounceIt",
    emoji: "🏀",
    accent: "#f59e0b",
    blurb: "Gravity drops the page. Click a piece to kick it back up.",
    defaults: { gravity: 55, bounciness: 45 },
    controls: [
      {
        key: "gravity",
        label: "Gravity",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "How fast pieces fall to the bottom of the screen."
      },
      {
        key: "bounciness",
        label: "Bounciness",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "How much energy a piece keeps when it hits the floor."
      }
    ]
  },
  {
    id: "discomode",
    name: "discoMode",
    emoji: "🪩",
    accent: "#a855f7",
    blurb: "Hue pulses, beat flashes and falling emoji bursts.",
    defaults: { intensity: 60, audio: false },
    controls: [
      {
        key: "intensity",
        label: "Intensity",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "Higher values speed up the beat and rain more emoji."
      },
      {
        key: "audio",
        label: "Sound",
        type: "toggle",
        hint: "Opt-in synthesised beat. Silent by default."
      }
    ]
  },
  {
    id: "pixelateit",
    name: "pixelateIt",
    emoji: "👾",
    accent: "#22d3ee",
    blurb: "Chunky pixels over every image and video.",
    defaults: { pixelSize: 40, grid: true },
    controls: [
      {
        key: "pixelSize",
        label: "Pixel size",
        type: "range",
        min: 6,
        max: 80,
        step: 2,
        hint: "Bigger blocks mean a chunkier, more 8-bit look."
      },
      {
        key: "grid",
        label: "Pixel grid",
        type: "toggle",
        hint: "Overlay a subtle pixel grid on the whole page."
      }
    ]
  }
];

globalThis.WEBPLAY_DEFAULT_EFFECT = "touchit";
