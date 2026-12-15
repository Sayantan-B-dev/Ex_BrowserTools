globalThis.WEBPLAY_EFFECTS = [
  {
    id: "touchit",
    name: "touchIt",
    emoji: "🫧",
    accent: "#ff2d55",
    blurb: "Small elements dodge your cursor; big page sections stay put.",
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
    blurb: "Gravity drops the page, pieces scatter and bounce off every edge. Grab any piece and throw it.",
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
    blurb: "Whole-screen random strobes, confetti bursts and emoji flying in from every direction.",
    defaults: { intensity: 60, audio: false },
    controls: [
      {
        key: "intensity",
        label: "Intensity",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "Higher values speed up the beat, flash harder and throw more emoji and confetti."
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
        min: 0,
        max: 80,
        step: 2,
        hint: "Bigger blocks mean a chunkier, more 8-bit look. 0 is the original resolution."
      },
      {
        key: "grid",
        label: "Pixel grid",
        type: "toggle",
        hint: "Overlay a subtle pixel grid on the whole page."
      }
    ]
  },
  {
    id: "petit",
    name: "petIt",
    emoji: "🐱",
    accent: "#34d399",
    blurb: "A little pixel pet that explores the page and loves clicks.",
    defaults: { pet: "cat", size: 56 },
    controls: [
      {
        key: "pet",
        label: "Pet",
        type: "select",
        options: [
          { value: "cat", label: "Cat" },
          { value: "dog", label: "Dog" },
          { value: "dragon", label: "Dragon" },
          { value: "ghost", label: "Ghost" }
        ]
      },
      {
        key: "size",
        label: "Size",
        type: "range",
        min: 32,
        max: 96,
        step: 4,
        hint: "How big your pet is, in pixels."
      }
    ]
  },
  {
    id: "ecomode",
    name: "ecoMode",
    emoji: "🌿",
    accent: "#4ade80",
    blurb: "Retro green CRT scanlines and a live page-stats dashboard.",
    defaults: { intensity: 55, scanlines: 55, tint: 45, flicker: true, dashboard: true, refresh: 1500, live: true, audio: false },
    controls: [
      {
        key: "intensity",
        label: "Intensity",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "Overall CRT strength and how fast the CO₂ counter climbs."
      },
      {
        key: "scanlines",
        label: "Scanlines",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "How dark the horizontal CRT lines are. 0 hides them."
      },
      {
        key: "tint",
        label: "Green tint",
        type: "range",
        min: 0,
        max: 100,
        step: 1,
        hint: "How strong the green wash over the page is."
      },
      {
        key: "flicker",
        label: "Flicker",
        type: "toggle",
        hint: "The subtle CRT brightness flicker."
      },
      {
        key: "dashboard",
        label: "Full dashboard",
        type: "toggle",
        hint: "Show the full stats panel on the right. Off keeps just the CO₂ counter."
      },
      {
        key: "refresh",
        label: "Stats refresh (ms)",
        type: "range",
        min: 500,
        max: 5000,
        step: 500,
        hint: "How often the dashboard rescans the page text and DOM."
      },
      {
        key: "live",
        label: "Watch page changes",
        type: "toggle",
        hint: "Rescan sooner whenever the page content changes."
      },
      {
        key: "audio",
        label: "Hum",
        type: "toggle",
        hint: "Opt-in CRT hum. Silent by default."
      }
    ]
  }
];

globalThis.WEBPLAY_DEFAULT_EFFECT = "touchit";
