// The vessel at the top of the page: four sliders, the numbers in the code
// beside them, and a drawing that follows. It is the same shape as
// scripts/site-demos/models/twisted_vessel.scad, drawn here without OpenSCAD.
// The canvas holds the vessel; the SVG over it holds the dimensions.
(function () {
  const canvas = document.getElementById('vase');
  const brackets = document.getElementById('vase-size');
  const knobs = document.getElementById('knobs');
  const paint = canvas && canvas.getContext('2d');
  if (!paint || !brackets || !knobs) return;
  const inputs = [...knobs.querySelectorAll('input')];

  // Both layers use a 680 by 620 frame; the canvas has twice the pixels.
  paint.scale(canvas.width / 680, canvas.height / 620);
  paint.lineWidth = 0.6;
  paint.lineJoin = 'round';

  const AROUND = 120; // steps around the vessel, so every lobe tip is hit
  const UP = 24; // steps up the wall
  const SCALE = 5; // drawing units per mm
  const RADIUS = 26; // mm at the base, as in the .scad file
  const WALL = 2;
  const CENTER = 320;
  const FLOOR = 470;
  const TILT = 0.42; // camera looking down, in radians
  const cosTilt = Math.cos(TILT);
  const sinTilt = Math.sin(TILT);

  const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const depth = (p) => p[1] * cosTilt + p[2] * sinTilt;

  function draw({ height, lobes, twist, flare }) {
    const radius = (a) => RADIUS * Math.pow(
      Math.pow(Math.abs(Math.cos(lobes * a / 4)), 1.3) + Math.pow(Math.abs(Math.sin(lobes * a / 4)), 1.3), -1 / 0.7);
    // Here +y points at the viewer, which mirrors OpenSCAD's axes, so its
    // clockwise twist is added instead of subtracted.
    const point = (i, j, inset) => {
      const up = j / UP;
      const a = i / AROUND * 2 * Math.PI;
      const r = (radius(a) - inset) * (1 + (flare - 1) * up);
      const turned = a + twist * up * Math.PI / 180 + 0.35;
      return [r * Math.cos(turned), r * Math.sin(turned), height * up];
    };

    const triangles = [];
    // side is 1 for the outside of the wall and the rim, -1 for the inside.
    function face(a, b, c, d, side) {
      const n = cross(minus(c, a), minus(d, b));
      const length = Math.hypot(...n) || 1;
      const lit = Math.max(0, (n[0] * -0.55 + n[1] * 0.55 + n[2] * 0.63) / length * side);
      const shade = side < 0 ? 0.34 + 0.36 * lit : 0.5 + 0.56 * lit;
      const shine = Math.max(0, shade - 0.85) * 160;
      const color = `rgb(${[240, 104, 40].map((x) => Math.min(255, Math.round(x * shade + shine))).join(',')})`;
      // Twisted faces are not flat, so each half decides whether it faces us.
      for (const corners of [[a, b, c], [a, c, d]]) {
        if (depth(cross(minus(corners[1], corners[0]), minus(corners[2], corners[0]))) * side <= 0) continue;
        // Inside faces sort a little further back, so they never show through
        // the thin wall in front of them.
        const back = side < 0 ? 3 * WALL : 0;
        triangles.push({ corners, color, depth: depth(corners[0]) + depth(corners[1]) + depth(corners[2]) - back });
      }
    }
    for (const [inset, side] of [[0, 1], [WALL, -1]]) {
      const grid = Array.from({ length: UP + 1 }, (_, j) => Array.from({ length: AROUND + 1 }, (_, i) => point(i, j, inset)));
      for (let j = 0; j < UP; j++) {
        for (let i = 0; i < AROUND; i++) face(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i], side);
      }
    }
    for (let i = 0; i < AROUND; i++) face(point(i, UP, WALL), point(i, UP, 0), point(i + 1, UP, 0), point(i + 1, UP, WALL), 1);
    triangles.sort((a, b) => a.depth - b.depth);

    paint.clearRect(0, 0, 680, 620);
    paint.fillStyle = '#dfe3e5';
    paint.beginPath();
    paint.ellipse(CENTER, FLOOR + 6, RADIUS * SCALE * 1.15, RADIUS * SCALE * 1.15 * sinTilt, 0, 0, 2 * Math.PI);
    paint.fill();
    for (const { corners, color } of triangles) {
      paint.fillStyle = paint.strokeStyle = color;
      paint.beginPath();
      for (const p of corners) paint.lineTo(CENTER + p[0] * SCALE, FLOOR - p[2] * SCALE * cosTilt + p[1] * SCALE * sinTilt);
      paint.closePath();
      paint.fill();
      paint.stroke(); // covers the hairline between neighbours
    }

    const wide = 2 * RADIUS * Math.max(1, flare);
    const half = wide / 2 * SCALE;
    const top = FLOOR - height * SCALE * cosTilt;
    const x = CENTER + half + 46;
    const y = FLOOR + RADIUS * SCALE * sinTilt + 44;
    brackets.innerHTML = `<path d="M${x - 10} ${top}h20M${x - 10} ${FLOOR}h20M${x} ${top}V${FLOOR}`
      + `M${CENTER - half} ${y - 10}v20M${CENTER + half} ${y - 10}v20M${CENTER - half} ${y}H${CENTER + half}"/>`
      + `<text x="${x + 14}" y="${(top + FLOOR) / 2 + 6}">${height} mm</text>`
      + `<text x="${CENTER}" y="${y + 32}" text-anchor="middle">${wide.toFixed(1)} mm across</text>`;
    canvas.setAttribute('aria-label', `Orange twisted vessel, ${height} mm tall and ${wide.toFixed(1)} mm across`);
  }

  function update() {
    const values = {};
    for (const input of inputs) {
      values[input.id] = Number(input.value);
      input.nextElementSibling.textContent = input.value;
      document.querySelector(`[data-value="${input.id}"]`).textContent = input.value;
    }
    draw(values);
  }

  knobs.addEventListener('input', update);
  // The browser may bring back slider positions after a reload or Back.
  window.addEventListener('pageshow', update);
  document.querySelector('.vase').classList.add('ready');
  update();
})();
