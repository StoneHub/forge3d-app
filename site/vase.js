// The vessel at the top of the page: four sliders, the numbers in the code
// beside them, and an SVG drawing that follows. It is the same shape as
// scripts/site-demos/models/twisted_vessel.scad, drawn here without OpenSCAD.
(function () {
  const svg = document.getElementById('vase');
  const knobs = document.getElementById('knobs');
  if (!svg || !knobs) return;
  const inputs = [...knobs.querySelectorAll('input')];

  const AROUND = 84; // faces around the vessel
  const UP = 14; // faces up the wall
  const SCALE = 5; // SVG units per mm
  const RADIUS = 26; // mm at the base, as in the .scad file
  const WALL = 2;
  const CENTER = 320;
  const FLOOR = 470;
  const TILT = 0.42; // camera looking down, in radians
  const cosTilt = Math.cos(TILT);
  const sinTilt = Math.sin(TILT);

  function draw({ height, lobes, twist, flare }) {
    const radius = (a) => RADIUS * Math.pow(
      Math.pow(Math.abs(Math.cos(lobes * a / 4)), 1.3) + Math.pow(Math.abs(Math.sin(lobes * a / 4)), 1.3), -1 / 0.7);
    const point = (i, j, inset) => {
      const up = j / UP;
      const a = i / AROUND * 2 * Math.PI;
      const r = (radius(a) - inset) * (1 + (flare - 1) * up);
      const turned = a - twist * up * Math.PI / 180 + 0.35;
      return [r * Math.cos(turned), r * Math.sin(turned), height * up];
    };
    const project = (p) => [CENTER + p[0] * SCALE, FLOOR - p[2] * SCALE * cosTilt + p[1] * SCALE * sinTilt];
    const depth = (p) => p[1] * cosTilt + p[2] * sinTilt;

    const faces = [];
    // side is 1 for the outside of the wall and the rim, -1 for the inside.
    function face(corners, side) {
      const [a, b, , d] = corners;
      const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const f = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      let n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
      const length = Math.hypot(...n) || 1;
      n = n.map((x) => x / length * side);
      if (n[1] * cosTilt + n[2] * sinTilt <= 0) return; // facing away
      const lit = Math.max(0, n[0] * -0.55 + n[1] * 0.55 + n[2] * 0.63);
      const shade = side < 0 ? 0.34 + 0.36 * lit : 0.5 + 0.56 * lit;
      const shine = Math.max(0, shade - 0.85) * 160;
      const color = `rgb(${[240, 104, 40].map((x) => Math.min(255, Math.round(x * shade + shine))).join(',')})`;
      const path = corners.map((p) => project(p).map((x) => x.toFixed(1)).join(' ')).join('L');
      faces.push({
        depth: corners.reduce((sum, p) => sum + depth(p), 0),
        markup: `<path d="M${path}Z" fill="${color}" stroke="${color}"/>`,
      });
    }
    for (let i = 0; i < AROUND; i++) {
      for (let j = 0; j < UP; j++) {
        for (const [inset, side] of [[0, 1], [WALL, -1]]) {
          face([point(i, j, inset), point(i + 1, j, inset), point(i + 1, j + 1, inset), point(i, j + 1, inset)], side);
        }
      }
      face([point(i, UP, WALL), point(i, UP, 0), point(i + 1, UP, 0), point(i + 1, UP, WALL)], 1);
    }
    faces.sort((a, b) => a.depth - b.depth);

    const wide = 2 * RADIUS * Math.max(1, flare);
    const half = wide / 2 * SCALE;
    const top = FLOOR - height * SCALE * cosTilt;
    const x = CENTER + half + 46;
    const y = FLOOR + RADIUS * SCALE * sinTilt + 44;
    const shadow = RADIUS * SCALE * 1.15;
    svg.innerHTML = `<ellipse cx="${CENTER}" cy="${FLOOR + 6}" rx="${shadow}" ry="${shadow * sinTilt}"/>`
      + `<g class="faces">${faces.map((f) => f.markup).join('')}</g>`
      + `<path class="brackets" d="M${x - 10} ${top}h20M${x - 10} ${FLOOR}h20M${x} ${top}V${FLOOR}`
      + `M${CENTER - half} ${y - 10}v20M${CENTER + half} ${y - 10}v20M${CENTER - half} ${y}H${CENTER + half}"/>`
      + `<text x="${x + 14}" y="${(top + FLOOR) / 2 + 6}">${height} mm</text>`
      + `<text x="${CENTER}" y="${y + 32}" text-anchor="middle">${wide.toFixed(1)} mm across</text>`;
    svg.setAttribute('aria-label', `Orange twisted vessel, ${height} mm tall and ${wide.toFixed(1)} mm across`);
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
  knobs.classList.add('ready');
  update();
})();
