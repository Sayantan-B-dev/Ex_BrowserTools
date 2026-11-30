/* Falling blossom petals. One rose palette, varying opacity and size. */
(function () {
  const canvas = document.getElementById("petals");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const colors = ["#e7b3b0", "#dfa19e", "#f2cfc8", "#d98b8b", "#efc1bb", "#c97f84"];
  let petals = [];
  let width = 0;
  let height = 0;
  let raf = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const target = Math.min(46, Math.max(18, Math.round(width / 26)));
    while (petals.length < target) petals.push(makePetal(true));
    petals.length = target;
  }

  function makePetal(spread) {
    const size = 4 + Math.random() * 9;
    return {
      x: Math.random() * width,
      y: spread ? Math.random() * height : -20 - Math.random() * 60,
      size,
      drift: 0.25 + Math.random() * 0.55,
      sway: 0.4 + Math.random() * 1.2,
      phase: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.02,
      angle: Math.random() * Math.PI,
      alpha: 0.24 + Math.random() * 0.4,
      color: colors[Math.floor(Math.random() * colors.length)]
    };
  }

  function drawPetal(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.globalAlpha = p.alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, p.size, p.size * 0.58, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = p.alpha * 0.6;
    ctx.fillStyle = "#fff7ef";
    ctx.beginPath();
    ctx.ellipse(p.size * 0.22, -p.size * 0.12, p.size * 0.32, p.size * 0.2, 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function tick(time) {
    ctx.clearRect(0, 0, width, height);
    for (const p of petals) {
      p.phase += 0.012;
      p.y += p.drift;
      p.x += Math.sin(p.phase) * p.sway * 0.6;
      p.angle += p.spin;
      if (p.y > height + 24 || p.x < -40 || p.x > width + 40) Object.assign(p, makePetal(false));
      drawPetal(p);
    }
    raf = requestAnimationFrame(tick);
  }

  function start() {
    cancelAnimationFrame(raf);
    if (reduce) {
      ctx.clearRect(0, 0, width, height);
      petals.forEach(drawPetal);
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  window.addEventListener("resize", () => {
    resize();
    if (reduce) start();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else start();
  });

  resize();
  start();
})();
