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
  }
];

globalThis.WEBPLAY_DEFAULT_EFFECT = "touchit";
