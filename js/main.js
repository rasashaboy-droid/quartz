/* GTTWO Quartz Harbor — one dither engine for every pixel effect on the page.
   Same grain (2 css px), same Bayer 8x8 matrix, same two inks: blue + paper. */
(() => {
  "use strict";

  const FORM_ENDPOINT = ""; // Formspree or backend URL that receives submissions; empty = preview mode, nothing is sent

  const PX = 2;
  const BLUE = [27, 71, 232];
  const PAPER = [243, 240, 231];
  const DARK = [10, 11, 16];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = matchMedia("(pointer: fine)").matches;
  document.documentElement.classList.remove("no-js");

  /* ---------- Bayer 8x8 ---------- */
  const BAYER = (() => {
    const m = [[0]];
    let s = 1, cur = m;
    while (s < 8) {
      const n = [];
      for (let y = 0; y < s * 2; y++) {
        n[y] = [];
        for (let x = 0; x < s * 2; x++) {
          const q = cur[y % s][x % s] * 4;
          const add = (y < s ? (x < s ? 0 : 2) : (x < s ? 3 : 1));
          n[y][x] = q + add;
        }
      }
      cur = n; s *= 2;
    }
    const out = new Float32Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) out[y * 8 + x] = (cur[y][x] + 0.5) / 64;
    return out;
  })();
  const thr = (x, y) => BAYER[((y & 7) << 3) | (x & 7)];
  const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

  /* ---------- static dither textures (CSS backgrounds) ---------- */
  function texture(w, h, lumFn, on, off) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(w, h), d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const col = lumFn(x, y) > thr(x, y) ? on : off;
      if (!col) continue;
      d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return `url(${c.toDataURL()})`;
  }
  const TAU = Math.PI * 2;
  const wobble = (x, w) => 0.16 * Math.sin(TAU * x / w * 3) + 0.09 * Math.sin(TAU * x / w * 7 + 1.3) + 0.05 * Math.sin(TAU * x / w * 13 + 2.1);
  const root = document.documentElement.style;
  // blue (top) dissolving into paper (bottom), and the reverse
  // bands between surfaces. They end at ~30% ink, and the sheet fields below pick the texture up from there.
  const EDGE = 0.3;
  root.setProperty("--dissolve-down", texture(512, 22, (x, y) => (1 - EDGE) * (y + 0.5) / 22 + wobble(x, 512) * 0.45, PAPER, BLUE));
  root.setProperty("--dissolve-up", texture(512, 22, (x, y) => (1 - EDGE) * (1 - (y + 0.5) / 22) + wobble(x + 90, 512) * 0.45, PAPER, BLUE));
  // blue → dark: the original torn band, fully contained (nothing spills past it)
  root.setProperty("--dissolve-dark", texture(512, 28, (x, y) => (y + 0.5) / 28 + wobble(x + 40, 512) * 0.9 - 0.02, DARK, BLUE));
  root.setProperty("--dither-fade", texture(64, 120, (x, y) => 0.32 * ((y + 0.5) / 120) ** 2.2, BLUE, null));

  /* ---------- crystal ---------- */
  const crystalCanvas = document.querySelector("[data-crystal]");
  if (crystalCanvas) crystal(crystalCanvas);

  function crystal(cv) {
    const fig = cv.parentElement;
    const ctx = cv.getContext("2d");
    const off = document.createElement("canvas");
    const octx = off.getContext("2d", { willReadFrequently: true });
    const readout = fig.querySelector("[data-readout]");
    // touch devices: the crystal levitates and the light cluster wanders by itself
    const auto = !finePointer;
    let W = 0, H = 0, out = null;

    // geometry: hexagonal prism with pyramidal terminations
    const R = 0.7, YR = 0.7, YT = 1.5, V = [[0, YT, 0]];
    for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; V.push([Math.cos(a) * R, YR, Math.sin(a) * R]); }
    for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; V.push([Math.cos(a) * R, -YR, Math.sin(a) * R]); }
    V.push([0, -YT, 0]);
    const F = [];
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6;
      F.push([0, 1 + i, 1 + j]);
      F.push([1 + i, 7 + i, 7 + j, 1 + j]);
      F.push([13, 7 + j, 7 + i]);
    }

    // the drafting frame (matches the svg: x 40..360 of 400, y 40..440 of 480)
    const frame = () => ({ x0: W * 0.1, x1: W * 0.9, y0: H * (40 / 480), y1: H * (440 / 480) });

    const resize = () => {
      const r = fig.getBoundingClientRect();
      W = Math.max(40, Math.round(r.width / PX));
      H = Math.max(48, Math.round(r.height / PX));
      cv.width = off.width = W; cv.height = off.height = H;
      out = ctx.createImageData(W, H);
    };
    resize();
    new ResizeObserver(resize).observe(fig);

    // desktop: pointer → light
    const target = { x: 0.55, y: -0.45 }, light = { x: 0.55, y: -0.45 };
    let hasPointer = false;
    const hero = fig.closest(".hero");
    hero.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = fig.getBoundingClientRect();
      target.x = clamp(((e.clientX - r.left) / r.width - 0.5) * 2.4, -1.6, 1.6);
      target.y = clamp(((e.clientY - r.top) / r.height - 0.5) * 2.4, -1.6, 1.6);
      hasPointer = true;
    });
    hero.addEventListener("pointerleave", () => { hasPointer = false; });

    // touch: a light cluster drifting inside the frame, bouncing off its edges
    const drift = { u: 0.7, v: 0.3, ang: -0.6, turn: 0 };

    let visible = true, raf = 0, t0 = performance.now(), last = t0, frameN = 0;
    new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      if (visible && !raf && !reduced) { last = performance.now(); raf = requestAnimationFrame(loop); }
    }).observe(fig);

    function rot(v, a, b, c) {
      const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
      const x0 = v[0] * ca + v[2] * sa, z0 = -v[0] * sa + v[2] * ca;
      const y1 = v[1] * cb - z0 * sb, z = v[1] * sb + z0 * cb;
      return [x0 * cc - y1 * sc, x0 * sc + y1 * cc, z];
    }

    function render(now) {
      const t = (now - t0) / 1000;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const intro = reduced ? 1 : smooth(0, 1, t / 1.8);
      const fr = frame();
      const fw = fr.x1 - fr.x0, fh = fr.y1 - fr.y0;

      // ---- motion ----
      const w = TAU / 5.2; // one slow breath every ~5 s
      const lev = auto && !reduced;
      const bob = lev ? Math.sin(t * w) * 0.85 + Math.sin(t * w * 2.1 + 1.1) * 0.15 : 0;
      const a = reduced ? 0.5 : t * 0.22 + (auto ? 0 : light.x * 0.12);
      const b = 0.16 + (lev ? Math.sin(t * w + 0.9) * 0.05 : light.y * 0.05);
      const c = lev ? Math.sin(t * w * 0.62 + 0.4) * 0.045 : 0;
      const S = auto ? Math.min(W / 2.35, H / 3.8) : Math.min(W / 2.15, H / 3.45);
      const cx = W / 2, cy = H / 2 - bob * H * 0.03;

      // ---- light ----
      let L, hx, hy, hPeak, sig;
      if (auto) {
        const hr = Math.min(fw, fh) * 0.34;        // cluster radius
        const mx = hr * 0.55 / fw, my = hr * 0.55 / fh;
        if (!reduced) {
          drift.turn += (Math.random() - 0.5) * 2.2 * dt; drift.turn *= 0.97;
          drift.ang += drift.turn * dt;
          const sp = 0.16; // frame-widths per second
          drift.u += Math.cos(drift.ang) * sp * dt;
          drift.v += Math.sin(drift.ang) * sp * dt * (fw / fh);
          if (drift.u < mx) { drift.u = mx; drift.ang = Math.PI - drift.ang; }
          if (drift.u > 1 - mx) { drift.u = 1 - mx; drift.ang = Math.PI - drift.ang; }
          if (drift.v < my) { drift.v = my; drift.ang = -drift.ang; }
          if (drift.v > 1 - my) { drift.v = 1 - my; drift.ang = -drift.ang; }
        }
        hx = fr.x0 + drift.u * fw; hy = fr.y0 + drift.v * fh;
        hPeak = 0.3; sig = 1 / (hr * hr * 0.45);
        L = [(hx - cx) / S, -(hy - cy) / S, 1.15];
      } else {
        if (!hasPointer) { target.x = Math.cos(t * 0.35) * 1.1; target.y = -0.35 + Math.sin(t * 0.27) * 0.5; }
        light.x += (target.x - light.x) * 0.07;
        light.y += (target.y - light.y) * 0.07;
        L = [light.x, -light.y, 1.0];
      }
      const ln = Math.hypot(...L); L = L.map((v) => v / ln);
      if (!auto) { hx = cx + L[0] * S * 0.95; hy = cy - L[1] * S * 1.3; hPeak = 0.11; sig = 1 / (S * S * 0.55); }

      const P = V.map((v) => rot(v, a, b, c));
      const proj = P.map(([x, y, z]) => { const k = 1 / (1 - z * 0.08); return [cx + x * S * k, cy - y * S * k, z]; });

      // faces, sorted back to front
      const faces = F.map((f) => {
        const p0 = P[f[0]], p1 = P[f[1]], p2 = P[f[2]];
        const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], q = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let n = [u[1] * q[2] - u[2] * q[1], u[2] * q[0] - u[0] * q[2], u[0] * q[1] - u[1] * q[0]];
        const ce = f.reduce((s, i) => [s[0] + P[i][0], s[1] + P[i][1], s[2] + P[i][2]], [0, 0, 0]).map((v) => v / f.length);
        if (n[0] * ce[0] + n[1] * ce[1] + n[2] * ce[2] < 0) n = n.map((v) => -v);
        const nl = Math.hypot(...n); n = n.map((v) => v / nl);
        return { f, n, z: ce[2], front: n[2] > 0 };
      }).sort((p, q) => p.z - q.z);

      // 1. luminance pass (grayscale polygons, alpha = coverage)
      octx.clearRect(0, 0, W, H);
      for (const fc of faces) {
        const d = Math.max(0, fc.n[0] * L[0] + fc.n[1] * L[1] + fc.n[2] * L[2]);
        let lum = fc.front ? 0.07 + 0.88 * Math.pow(d, 1.35) : 0.05 + 0.12 * d;
        lum *= smooth(0.35, 1, intro);
        const pts = fc.f.map((i) => proj[i]);
        let ymin = Infinity, ymax = -Infinity;
        for (const p of pts) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
        const g = octx.createLinearGradient(0, ymin, 0, ymax);
        const lo = Math.round(255 * clamp(lum * 0.72)), hi = Math.round(255 * clamp(lum * 1.12));
        const lightTop = L[1] > 0;
        g.addColorStop(0, `rgb(${lightTop ? hi : lo},0,0)`);
        g.addColorStop(1, `rgb(${lightTop ? lo : hi},0,0)`);
        octx.fillStyle = g;
        octx.beginPath();
        pts.forEach((p, k) => k ? octx.lineTo(p[0], p[1]) : octx.moveTo(p[0], p[1]));
        octx.closePath(); octx.fill();
      }

      // 2. threshold with the shared Bayer matrix; outside the crystal, the light cluster, kept inside the frame
      const src = octx.getImageData(0, 0, W, H).data, dst = out.data;
      for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
        let lum;
        if (src[i + 3] > 8) lum = src[i] / 255;
        else {
          const e = Math.min(x - fr.x0, fr.x1 - x, y - fr.y0, fr.y1 - y);
          if (e <= 0) lum = 0;
          else { const dx = x - hx, dy = y - hy; lum = hPeak * Math.exp(-(dx * dx + dy * dy) * sig) * intro * smooth(0, 3, e); }
        }
        if (lum > thr(x, y)) { dst[i] = PAPER[0]; dst[i + 1] = PAPER[1]; dst[i + 2] = PAPER[2]; dst[i + 3] = 255; }
        else dst[i + 3] = 0;
      }
      ctx.putImageData(out, 0, 0);

      // 3. edges, drawn as 1-grain lines
      ctx.lineJoin = "round";
      ctx.strokeStyle = `rgb(${PAPER})`;
      for (const fc of faces) {
        ctx.globalAlpha = (fc.front ? 1 : 0.28) * smooth(0, 0.55, intro);
        ctx.lineWidth = fc.front ? 1.25 : 0.8;
        ctx.beginPath();
        fc.f.forEach((i, k) => k ? ctx.lineTo(proj[i][0], proj[i][1]) : ctx.moveTo(proj[i][0], proj[i][1]));
        ctx.closePath(); ctx.stroke();
      }
      ctx.globalAlpha = 1;

      if (readout && (frameN++ % 8 === 0)) {
        const deg = ((a * 180 / Math.PI) % 360 + 360) % 360;
        readout.textContent = `ROT ${deg.toFixed(1).padStart(5, "0")}° · 32 768 Hz`;
      }
    }

    function loop(now) {
      raf = 0;
      if (!visible) return;
      render(now);
      raf = requestAnimationFrame(loop);
    }
    if (reduced) { render(performance.now()); new ResizeObserver(() => render(performance.now())).observe(fig); }
    else raf = requestAnimationFrame(loop);
  }

  /* drafting grid behind the crystal */
  const cells = document.querySelector(".drafting .cells");
  if (cells) {
    let d = "";
    for (let x = 80; x < 360; x += 40) d += `M${x} 40V440`;
    for (let y = 90; y < 440; y += 50) d += `M40 ${y}H360`;
    cells.innerHTML = `<path d="${d}"/>`;
    document.querySelectorAll(".drafting .draw path:not(.dash)").forEach((p) => p.style.setProperty("--len", Math.ceil(p.getTotalLength())));
  }




  /* ---------- value noise ---------- */
  function hash(i, j) {
    let h = (i * 374761393 + j * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  function vnoise(x, y) {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const fbm = (x, y) => (vnoise(x, y) * 0.57 + vnoise(x * 2.03, y * 2.03) * 0.29 + vnoise(x * 4.1, y * 4.1) * 0.14);

  /* ---------- halftone fields on paper / dark sheets ----------
     The transition texture keeps falling into the sheet, and terrains of dots run along the
     screen edges. Everything is masked away from text, so the reading column stays clean. */
  const hosts = [...document.querySelectorAll("main > section.paper")];
  const surfaceOf = (el) => el && (el.classList.contains("paper") ? "paper" : el.classList.contains("dark") ? "dark" : el.classList.contains("blue") ? "blue" : null);
  function neighbour(el, dir) {
    let n = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
    let band = false;
    while (n && n.classList.contains("dissolve")) { band = true; n = dir < 0 ? n.previousElementSibling : n.nextElementSibling; }
    if (!n && el.tagName === "SECTION" && dir > 0) n = document.querySelector("footer");
    if (!n && el.tagName === "FOOTER" && dir < 0) n = document.querySelector("main").lastElementChild;
    return { el: n, band };
  }
  const MASK_SEL = "h1,h2,h3,p,dt,dd,summary,blockquote,.label,.btn,.card,figure,form,.addr,.tb,.qa,.item,canvas";

  function field(host) {
    const theme = surfaceOf(host);
    // paper sheets only need strips where the transitions fall in; dark sheets get one full canvas
    const pool = [];
    const canvasAt = (k) => {
      if (!pool[k]) { const c = document.createElement("canvas"); c.className = "htfield"; c.setAttribute("aria-hidden", "true"); host.prepend(c); pool[k] = c; }
      return pool[k];
    };
    const prev = neighbour(host, -1), next = neighbour(host, 1);
    const fadeTop = prev.band, fadeBot = next.band;
    const topShift = theme === "dark" ? 40 : 0;
    const side = theme === "dark" ? PAPER : BLUE;
    const sideMax = theme === "dark" ? 0.34 : 0;
    let lastW = 0, lastH = 0;

    function draw(force) {
      const r = host.getBoundingClientRect();
      const cw = Math.round(r.width), chh = Math.round(r.height);
      if (!cw || !chh) return;
      if (force !== true && cw === lastW && Math.abs(chh - lastH) < 4) return;
      lastW = cw; lastH = chh;
      const W = Math.ceil(cw / PX), H = Math.ceil(chh / PX);
      const pageTop = r.top + scrollY;
      host.style.setProperty("--silk-y", `${-Math.round(pageTop)}px`);

      // text mask at 8px cells, blurred
      const C = 8, mw = Math.ceil(cw / C) + 1, mh = Math.ceil(chh / C) + 1;
      let m = new Float32Array(mw * mh);
      const pad = 16;
      host.querySelectorAll(MASK_SEL).forEach((el) => {
        if (el.closest(".htfield") || el.closest("[aria-hidden=true]:not(figure)") && el.tagName !== "FIGURE") return;
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) return;
        const x0 = Math.max(0, Math.floor((b.left - r.left - pad) / C)), x1 = Math.min(mw - 1, Math.ceil((b.right - r.left + pad) / C));
        const y0 = Math.max(0, Math.floor((b.top - r.top - pad) / C)), y1 = Math.min(mh - 1, Math.ceil((b.bottom - r.top + pad) / C));
        for (let y = y0; y <= y1; y++) m.fill(1, y * mw + x0, y * mw + x1 + 1);
      });
      const blur = (src, horiz) => {
        const o = new Float32Array(src.length), R2 = 4, n = R2 * 2 + 1;
        for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
          let acc = 0;
          for (let k = -R2; k <= R2; k++) {
            const xx = horiz ? Math.min(mw - 1, Math.max(0, x + k)) : x, yy = horiz ? y : Math.min(mh - 1, Math.max(0, y + k));
            acc += src[yy * mw + xx];
          }
          o[y * mw + x] = Math.min(1, acc / n * 1.35);
        }
        return o;
      };
      m = blur(blur(blur(blur(m, true), false), true), false);
      const mask = (px, py) => {
        const fx = px / C, fy = py / C, x = Math.min(mw - 2, fx | 0), y = Math.min(mh - 2, fy | 0), tx = fx - x, ty = fy - y;
        const a = m[y * mw + x], b = m[y * mw + x + 1], c = m[(y + 1) * mw + x], d = m[(y + 1) * mw + x + 1];
        return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
      };

      const vw = cw, mobile = vw < 700;
      const maxw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--maxw")) || 1440;
      const margin = Math.max(20, (vw - maxw) / 2);
      const base = mobile ? 22 : margin + 36, amp = mobile ? 80 : 150;
      const Ht = mobile ? 35 : 49; // how far the transition texture drips into the sheet

      const sm = mobile ? 0 : sideMax; // on phones the edge terrains break into islands; keep only the transitions
      const regions = sm ? [[0, H]] : [fadeTop && [0, Math.ceil((Ht + 8) / PX)], fadeBot && [Math.max(0, H - Math.ceil((Ht + 8) / PX)), H]].filter(Boolean);
      pool.forEach((c, k) => { if (k >= regions.length) c.hidden = true; });
      regions.forEach(([ry0, ry1], k) => {
      const cv = canvasAt(k), ctx = cv.getContext("2d"), RH = ry1 - ry0;
      cv.hidden = false; cv.width = W; cv.height = RH;
      cv.style.top = ry0 * PX + "px"; cv.style.height = RH * PX + "px";
      const img = ctx.createImageData(W, RH), d = img.data;
      for (let y = ry0; y < ry1; y++) {
        const cy = y * PX, py = pageTop + cy;
        const twL = base + amp * fbm(py / 520, 3.7), twR = base + amp * fbm(py / 470, 11.3);
        const ft = fadeTop ? 1 - smooth(0, 1, cy / Ht) : 0;
        const fb = fadeBot ? 1 - smooth(0, 1, (chh - cy) / Ht) : 0;
        for (let x = 0; x < W; x++) {
          const cx = x * PX;
          let ink = 0, col = side;
          if (sm && (cx < twL * 1.1 || cx > vw - twR * 1.1)) {
            const e = cx < vw / 2 ? 1 - smooth(0, twL, cx) : 1 - smooth(0, twR, vw - cx);
            if (e > 0) ink = sm * Math.pow(e, 1.5) * (0.55 + 0.6 * fbm(cx / 110, py / 110 + 5));
          }
          if (ft > 0) { const t = (EDGE - wobble(x + topShift, 512) * 0.45) * ft * (0.8 + 0.4 * vnoise(cx / 60, py / 60)); if (t > ink) { ink = t; col = BLUE; } }
          if (fb > 0) { const t = (EDGE - wobble(x + 90, 512) * 0.45) * fb * (0.8 + 0.4 * vnoise(cx / 60, py / 60 + 9)); if (t > ink) { ink = t; col = BLUE; } }
          if (ink < 0.008) continue;
          ink *= 1 - mask(cx, cy);
          if (ink > thr(x, y)) { const i = ((y - ry0) * W + x) * 4; d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255; }
        }
      }
      ctx.putImageData(img, 0, 0);
      });
    }
    let tm = 0;
    const schedule = () => { clearTimeout(tm); tm = setTimeout(() => draw(), 160); };
    new ResizeObserver(schedule).observe(host);
    return draw;
  }
  /* silk: a fine 45° dot screen whose density drifts softly, plus a few stray specks */
  (() => {
    const N = 128, c = document.createElement("canvas"); c.width = c.height = N;
    const x2 = c.getContext("2d"), im = x2.createImageData(N, N);
    const per = (x, y, f) => { // tileable fbm: blend four wrapped samples
      const u = x / N, v = y / N;
      const a = fbm(x * f / N, y * f / N), b = fbm((x - N) * f / N, y * f / N), cc = fbm(x * f / N, (y - N) * f / N), d = fbm((x - N) * f / N, (y - N) * f / N);
      return (a * (1 - u) + b * u) * (1 - v) + (cc * (1 - u) + d * u) * v;
    };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const n = per(x, y, 3.2), i = (y * N + x) * 4;
      im.data[i + 3] = Math.round(255 * (0.18 + 0.82 * smooth(0.28, 0.72, n)));
    }
    x2.putImageData(im, 0, 0);
    root.setProperty("--silk-mask", `url(${c.toDataURL()})`);
    const S = 240, sp = document.createElement("canvas"), dpr = 2; sp.width = sp.height = S * dpr;
    const sc = sp.getContext("2d"); sc.scale(dpr, dpr); sc.fillStyle = "rgba(21,50,184,.4)";
    for (let k = 0; k < 44; k++) { sc.beginPath(); sc.arc(hash(k, 1) * S, hash(k, 2) * S, 0.5 + hash(k, 3) * 0.55, 0, TAU); sc.fill(); }
    sp.toBlob((b) => b && root.setProperty("--silk-speck", `url(${URL.createObjectURL(b)})`));
    const sl = document.createElement("canvas"); sl.width = sl.height = S * dpr;
    const lc = sl.getContext("2d"); lc.scale(dpr, dpr); lc.fillStyle = "rgba(243,240,231,.32)";
    for (let k = 0; k < 44; k++) { lc.beginPath(); lc.arc(hash(k, 4) * S, hash(k, 5) * S, 0.5 + hash(k, 6) * 0.55, 0, TAU); lc.fill(); }
    sl.toBlob((b) => b && root.setProperty("--silk-speck-light", `url(${URL.createObjectURL(b)})`));
  })();

  const fieldDraws = hosts.map(field);
  const drawFields = () => fieldDraws.forEach((f, i) => setTimeout(f, i * 30));
  (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => setTimeout(drawFields, 60));
  // reveal transforms shift text a little; redraw once things have settled
  addEventListener("load", () => setTimeout(() => fieldDraws.forEach((f, i) => setTimeout(() => f(true), i * 30)), 900));

  /* ---------- jellyfish, rendered in binary ---------- */
  const jellyCv = document.querySelector("[data-jelly]");
  if (jellyCv) jellyfish(jellyCv);

  function jellyfish(cv) {
    const ctx = cv.getContext("2d");
    const off = document.createElement("canvas");
    const octx = off.getContext("2d", { willReadFrequently: true });
    let w = 0, h = 0, dpr = 1, cols = 0, rows = 0, cw = 9, ch = 13, fs = 11, glyph = null;
    const resize = () => {
      const r = cv.getBoundingClientRect();
      dpr = Math.min(2, devicePixelRatio || 1); w = r.width; h = r.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      const small = w < 360; cw = small ? 7.5 : 8; ch = small ? 11 : 11.5; fs = small ? 9.5 : 10;
      cols = Math.floor(w / cw); rows = Math.floor(h / ch);
      off.width = cols; off.height = rows;
      glyph = new Uint8Array(cols * rows);
      // pre-rendered "0" and "1" sprites: drawImage is far cheaper than fillText per cell
      spr.width = Math.ceil(cw * dpr) * 2; spr.height = Math.ceil(ch * dpr);
      const sc = spr.getContext("2d"); sc.setTransform(dpr, 0, 0, dpr, 0, 0);
      sc.fillStyle = `rgb(${BLUE})`; sc.font = `500 ${fs}px "Plex Mono", ui-monospace, monospace`; sc.textBaseline = "top";
      sc.fillText("0", 0, 0); sc.fillText("1", Math.ceil(cw * dpr) / dpr, 0);
    };
    const spr = document.createElement("canvas");
    resize(); new ResizeObserver(resize).observe(cv);
    if (document.fonts) document.fonts.ready.then(resize);

    let visible = false, raf = 0, t0 = performance.now(), lastDraw = 0;
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible && !raf) raf = requestAnimationFrame(loop); }, { rootMargin: "100px" }).observe(cv);

    function shape(t) {
      const c = octx;
      c.globalCompositeOperation = "source-over";
      c.fillStyle = "#000"; c.fillRect(0, 0, cols, rows);
      c.globalCompositeOperation = "lighter";
      const bob = Math.sin(t * 0.45) * rows * 0.025;
      const pulse = Math.sin(t * 1.5);
      const sway = Math.sin(t * 0.33) * cols * 0.04;
      const cx = cols * 0.5 + Math.sin(t * 0.21) * cols * 0.03, cy = rows * 0.25 + bob - pulse * rows * 0.006;
      const rx = cols * 0.38 * (1 - 0.045 * pulse), ry = rows * 0.16 * (1 + 0.05 * pulse);
      // bell membrane
      c.fillStyle = "rgb(82,0,0)";
      c.beginPath();
      c.ellipse(cx, cy, rx, ry, 0, Math.PI, 0);
      const rim = cy + ry * 0.22;
      for (let k = 0; k <= 12; k++) { const u = k / 12; c.lineTo(cx + rx - u * 2 * rx, rim + Math.sin(u * Math.PI * 5 + t * 2) * ry * 0.06 + Math.sin(u * Math.PI) * ry * 0.1); }
      c.closePath(); c.fill();
      // inner lobes
      c.fillStyle = "rgb(150,0,0)";
      for (let k = 0; k < 4; k++) {
        const a = Math.PI * (1.18 + k * 0.215);
        const lx = cx + Math.cos(a) * rx * 0.48, ly = cy + Math.sin(a) * ry * 0.42 + ry * 0.12;
        c.beginPath(); c.ellipse(lx, ly, rx * 0.2 * (1 + 0.06 * pulse), ry * 0.3, a + Math.PI / 2, 0, TAU); c.fill();
      }
      
      // tentacles and oral arms
      const strand = (x0, len, amp, ph, width, col, speed) => {
        c.strokeStyle = col; c.lineCap = "round";
        let px = x0, py = rim;
        for (let k = 1; k <= 28; k++) {
          const u = k / 28;
          const x = x0 + Math.sin(u * 3.4 - t * speed + ph) * amp * u + sway * u * u;
          const y = rim + u * len;
          c.lineWidth = Math.max(0.35, width * (1 - u * 0.75));
          c.beginPath(); c.moveTo(px, py); c.lineTo(x, y); c.stroke();
          px = x; py = y;
        }
      };
      for (let k = 0; k < 9; k++) {
        const u = k / 8;
        strand(cx - rx * 0.92 + u * rx * 1.84, rows * (0.48 + 0.18 * hash(k, 3)), cols * (0.08 + 0.06 * hash(k, 7)), k * 1.7, 0.8, "rgb(110,0,0)", 1.1 + 0.3 * hash(k, 1));
      }
      for (let k = 0; k < 4; k++) {
        strand(cx + (k - 1.5) * rx * 0.2, rows * (0.6 + 0.05 * k), cols * 0.1, k * 2.3 + 1, 2.2, "rgb(150,0,0)", 0.8);
      }
    }

    function draw(now) {
      const t = reduced ? 3 : (now - t0) / 1000;
      shape(t);
      const src = octx.getImageData(0, 0, cols, rows).data;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = `rgb(${BLUE})`;
      const sw = Math.ceil(cw * dpr), sh = Math.ceil(ch * dpr), dw = sw / dpr, dh = sh / dpr;
      const ox = (w - cols * cw) / 2, oy = (h - rows * ch) / 2;
      for (let y = 0, k = 0; y < rows; y++) for (let x = 0; x < cols; x++, k++) {
        const lum = Math.min(1, src[k * 4] / 255 * 1.15);
        let g = 0;
        if (lum > 0.52) g = 2; else if (lum > 0.3) g = 1;
        // occasional flicker near the edges of each tone, like a live readout
        if (g && Math.random() < 0.015) g = 3 - g;
        glyph[k] = g;
        const X = ox + x * cw, Y = oy + y * ch;
        if (g === 2) ctx.drawImage(spr, 0, 0, sw, sh, X, Y, dw, dh);
        else if (g === 1) ctx.drawImage(spr, sw, 0, sw, sh, X, Y, dw, dh);
        else if (lum > 0.07) {
          // smoke: the shared 2px grain
          for (let sy = 0; sy < ch; sy += PX * 2) for (let sx = 0; sx < cw; sx += PX * 2) {
            if (lum * 1.6 > thr((X + sx) / PX | 0, (Y + sy) / PX | 0)) ctx.fillRect(X + sx, Y + sy, PX, PX);
          }
        }
      }
    }

    function loop(now) {
      raf = 0;
      if (!visible) return;
      if (now - lastDraw > 66) { draw(now); lastDraw = now; }
      if (!reduced) raf = requestAnimationFrame(loop);
    }
  }

  /* ---------- services: hexagon section + leader lines ---------- */
  const coreCv = document.querySelector("[data-core]");
  if (coreCv) core(coreCv);

  function core(cv) {
    const ctx = cv.getContext("2d");
    let W = 0, H = 0, out = null, facet = null, shade = null, visible = false, raf = 0, t0 = performance.now(), last = 0;
    // geometry is fixed: precompute each pixel's facet (0-5 outer, 6 table, 255 outside) and its radial shade
    const resize = () => {
      const r = cv.getBoundingClientRect(); W = Math.round(r.width / PX); H = Math.round(r.height / PX);
      if (!W || !H) return;
      cv.width = W; cv.height = H; out = ctx.createImageData(W, H);
      facet = new Uint8Array(W * H); shade = new Float32Array(W * H);
      const cx = W / 2, cy = H / 2, R0 = W * 0.42, Ri = W * 0.21, apo = Math.cos(Math.PI / 6);
      for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k++) {
        const dx = x - cx, dy = y - cy;
        const ang = Math.atan2(dy, dx) + Math.PI / 2;
        const sec = Math.floor((((ang % TAU) + TAU) % TAU) / (Math.PI / 3)) % 6;
        const mid = -Math.PI / 2 + (sec + 0.5) * Math.PI / 3;
        const dist = dx * Math.cos(mid) + dy * Math.sin(mid);
        if (dist > R0 * apo) { facet[k] = 255; continue; }
        if (dist <= Ri * apo) { facet[k] = 6; shade[k] = 0.16 + 0.1 * (1 - dist / (Ri * apo)); }
        else { facet[k] = sec; shade[k] = 0.75 + 0.25 * (dist - Ri * apo) / ((R0 - Ri) * apo); }
      }
      draw(performance.now());
    };
    const lit = new Float32Array(7);
    function draw(now) {
      if (!facet) return;
      const t = reduced ? 1 : (now - t0) / 1000;
      let L = [Math.cos(t * 0.3) * 0.9, Math.sin(t * 0.3) * 0.9, 1];
      const ln = Math.hypot(...L); L = L.map((v) => v / ln);
      for (let f = 0; f < 6; f++) {
        const mid = -Math.PI / 2 + (f + 0.5) * Math.PI / 3, n = [Math.cos(mid) * 0.75, Math.sin(mid) * 0.75, 1], nl = Math.hypot(...n);
        const dd = Math.max(0, (n[0] * L[0] - n[1] * L[1] + n[2] * L[2]) / nl);
        lit[f] = 0.62 * Math.pow(dd, 2.4);
      }
      const d = out.data;
      for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k++) {
        const f = facet[k], i = k * 4;
        if (f === 255) { d[i + 3] = 0; continue; }
        const lum = f === 6 ? shade[k] : 0.04 + lit[f] * shade[k];
        if (lum > thr(x, y)) { d[i] = BLUE[0]; d[i + 1] = BLUE[1]; d[i + 2] = BLUE[2]; d[i + 3] = 255; } else d[i + 3] = 0;
      }
      ctx.putImageData(out, 0, 0);
    }
    resize(); new ResizeObserver(resize).observe(cv);
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible && !raf) raf = requestAnimationFrame(loop); }).observe(cv);
    function loop(now) { raf = 0; if (!visible) return; if (now - last > 60) { draw(now); last = now; } if (!reduced) raf = requestAnimationFrame(loop); }

    const HEX = (k, r) => [Math.cos(-Math.PI / 2 + k * Math.PI / 3) * r, Math.sin(-Math.PI / 2 + k * Math.PI / 3) * r];
    // leader lines from hexagon vertices to the four items
    const stage = document.querySelector("[data-stage]"), svg = stage.querySelector("[data-leaders]"), fig = stage.querySelector("[data-core-fig]");
    function leaders() {
      if (getComputedStyle(svg).display === "none") return;
      const sr = stage.getBoundingClientRect(), fr = fig.getBoundingClientRect();
      svg.setAttribute("viewBox", `0 0 ${sr.width} ${sr.height}`);
      const ccx = fr.left - sr.left + fr.width / 2, ccy = fr.top - sr.top + fr.height / 2, r = fr.width * 0.42;
      let html = "";
      stage.querySelectorAll(".item").forEach((it) => {
        const k = +it.dataset.vertex, [vx0, vy0] = HEX(k, r), vx = ccx + vx0, vy = ccy + vy0;
        const tag = it.querySelector(".item__tag").getBoundingClientRect();
        const right = vx > ccx;
        const my = tag.top - sr.top + tag.height / 2;
        const mx = right ? tag.left - sr.left - 14 : (it.querySelector(".item__k").getBoundingClientRect().right - sr.left + 14);
        const ex = right ? vx + 34 : vx - 34;
        const path = `M${vx.toFixed(1)} ${vy.toFixed(1)} L${ex.toFixed(1)} ${my.toFixed(1)} L${mx.toFixed(1)} ${my.toFixed(1)}`;
        html += `<path d="${path}"/><rect x="${(vx - 3.5).toFixed(1)}" y="${(vy - 3.5).toFixed(1)}" width="7" height="7"/><circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="3"/>`;
      });
      svg.innerHTML = html;
      svg.querySelectorAll("path").forEach((p) => p.style.setProperty("--len", Math.ceil(p.getTotalLength()) + 1));
    }
    (document.fonts ? document.fonts.ready : Promise.resolve()).then(leaders);
    new ResizeObserver(() => requestAnimationFrame(leaders)).observe(stage);
    new IntersectionObserver(([en], o) => { if (en.isIntersecting) { stage.classList.add("drawn"); o.disconnect(); } }, { threshold: 0.25 }).observe(stage);
  }

  /* ---------- headings rise out of a mask, line by line (same motion as the hero title) ---------- */
  const riseEls = [...document.querySelectorAll("[data-rise]")];
  if (!reduced) {
    riseEls.forEach((el) => {
      const parts = el.innerHTML.split(/<br\s*\/?>/i);
      el.innerHTML = parts.map((h, i) => `<span class="rise-l"><span style="transition-delay:${i * 110}ms">${h.trim()}</span></span>`).join("");
      el.classList.add("rise");
    });
    const rio = new IntersectionObserver((ents) => ents.forEach((en) => {
      if (en.isIntersecting) { rio.unobserve(en.target); en.target.classList.add("risen"); }
    }), { threshold: 0.2, rootMargin: "0px 0px -6% 0px" });
    riseEls.forEach((el) => rio.observe(el));
  }

  /* ---------- nav ---------- */
  const nav = document.querySelector("[data-nav]");
  const themed = [...document.querySelectorAll("[data-theme]")];
  let lastY = scrollY, ticking = false, upTravel = 0;
  // section bounds are cached in page coordinates; nothing is measured while scrolling
  let bounds = [], stepsBox = null, lastP = -1;
  // keep the matte texture continuous across sheets: offset each by its page position
  const sheets = [...document.querySelectorAll(".paper, .dark")];
  function measure() {
    sheets.forEach((el) => el.style.setProperty("--silk-y", `${-Math.round(el.getBoundingClientRect().top + scrollY)}px`));
    bounds = themed.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top + scrollY, bottom: r.bottom + scrollY, theme: el.dataset.theme }; });
    if (stepsEl) { const r = stepsEl.getBoundingClientRect(); stepsBox = { top: r.top + scrollY, height: r.height }; }
  }
  new ResizeObserver(() => { measure(); onScroll(); }).observe(document.body);
  function onScroll() {
    ticking = false;
    const y = scrollY;
    nav.classList.toggle("is-scrolled", y > 8);
    const probe = 32;
    const sec = bounds.find((b) => b.top - y <= probe && b.bottom - y > probe);
    nav.classList.toggle("is-paper", !!sec && sec.theme === "paper");
    nav.classList.toggle("is-dark", !!sec && sec.theme === "dark");
    // header: hide while scrolling down, stay hidden when scrolling stops,
    // come back only on a deliberate scroll up (or near the top of the page)
    const menuOpen = toggle && toggle.getAttribute("aria-expanded") === "true";
    const dy = y - lastY;
    if (menuOpen || y < 160) { nav.classList.remove("is-hidden"); upTravel = 0; }
    else if (dy > 0) { upTravel = 0; if (y > 400) nav.classList.add("is-hidden"); }
    else if (dy < 0) { upTravel -= dy; if (upTravel > 16) nav.classList.remove("is-hidden"); }
    lastY = y;
    progress();
  }
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });

  const toggle = document.querySelector("[data-menu-toggle]");
  const menu = document.querySelector("[data-menu]");
  if (toggle) {
    const isOpen = () => toggle.getAttribute("aria-expanded") === "true";
    const set = (open) => {
      toggle.setAttribute("aria-expanded", open);
      menu.hidden = !open;
      document.body.style.overflow = open ? "hidden" : "";
      nav.classList.toggle("is-paper", false);
      if (open) menu.querySelector("a")?.focus({ preventScroll: true });
    };
    toggle.addEventListener("click", () => set(!isOpen()));
    menu.addEventListener("click", (e) => { if (e.target.closest("a")) set(false); });
    addEventListener("keydown", (e) => { if (e.key === "Escape" && isOpen()) { set(false); toggle.focus(); } });
    // the menu only exists on small screens: if the window grows past the breakpoint, close it and unlock scrolling
    matchMedia("(min-width:960px)").addEventListener("change", (e) => { if (e.matches && isOpen()) set(false); });
  }

  /* ---------- process track ---------- */
  const stepsEl = document.querySelector("[data-steps]");
  const track = document.querySelector("[data-track]");
  const steps = stepsEl ? [...stepsEl.querySelectorAll(".step")] : [];
  function progress() {
    if (!stepsBox) return;
    const p = clamp((innerHeight * 0.72 - (stepsBox.top - scrollY)) / (stepsBox.height * 0.9));
    if (Math.abs(p - lastP) < 0.001) return;
    lastP = p;
    track.parentElement.style.setProperty("--p", p.toFixed(4));
    steps.forEach((s, i) => s.classList.toggle("on", p >= i / steps.length + 0.02));
  }
  measure(); onScroll();

  /* ---------- reveal ---------- */
  const io = new IntersectionObserver((ents) => ents.forEach((en) => {
    if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
  }), { rootMargin: "0px 0px -8% 0px" });
  document.querySelectorAll(".reveal").forEach((el, i) => { el.style.transitionDelay = `${(i % 3) * 70}ms`; io.observe(el); });

  /* ---------- crosshair ---------- */
  const ch = document.querySelector(".crosshair");
  if (ch && finePointer && !reduced) {
    const hero = ch.parentElement, xy = ch.querySelector("[data-xy]");
    hero.addEventListener("pointermove", (e) => {
      const r = hero.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      ch.style.setProperty("--x", x + "px"); ch.style.setProperty("--y", y + "px");
      xy.textContent = `X ${String(Math.round(x)).padStart(4, "0")} · Y ${String(Math.round(y)).padStart(4, "0")}`;
      ch.classList.add("on");
    });
    hero.addEventListener("pointerleave", () => ch.classList.remove("on"));
  }

  /* ---------- form ---------- */
  const form = document.querySelector("[data-form]");
  if (form) {
    const note = form.querySelector("[data-form-note]");
    const check = (el) => {
      if (el.type === "checkbox") { // consent to the Terms and Privacy Policy
        const c = el.closest(".consent");
        c.querySelector(".msg")?.remove();
        c.classList.toggle("err", !el.checked);
        mark(el, el.checked ? "" : "Please accept to continue", c);
        return el.checked;
      }
      const f = el.closest(".field");
      f.querySelector(".msg")?.remove();
      let msg = "";
      if (el.required && !el.value.trim()) msg = "Required";
      else if (el.type === "email" && el.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(el.value)) msg = "Enter a valid email";
      f.classList.toggle("err", !!msg);
      mark(el, msg, f);
      return !msg;
    };
    // error text is tied to its input for screen readers
    let uid = 0;
    function mark(el, msg, box) {
      if (!msg) { el.removeAttribute("aria-invalid"); el.removeAttribute("aria-describedby"); return; }
      const id = `err-${el.name}-${uid++}`;
      box.insertAdjacentHTML("beforeend", `<span class="msg" id="${id}">${msg}</span>`);
      el.setAttribute("aria-invalid", "true"); el.setAttribute("aria-describedby", id);
    }
    const holder = (el) => el.closest(".field") || el.closest(".consent");
    form.querySelectorAll("input[required],textarea[required]").forEach((el) => el.addEventListener(el.type === "checkbox" ? "change" : "input", () => holder(el).classList.contains("err") && check(el)));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fields = [...form.querySelectorAll("input[required],textarea[required]")];
      const ok = fields.map(check).every(Boolean);
      if (!ok) { fields.find((f) => holder(f).classList.contains("err"))?.focus(); return; }
      const data = Object.fromEntries(new FormData(form));
      data.need = new FormData(form).getAll("need").join(", ");
      const btn = form.querySelector("button[type=submit] span");
      if (!FORM_ENDPOINT) {
        note.textContent = "Preview mode: the form isn't connected to an inbox yet.";
        console.info("Form data (not sent):", data);
        return;
      }
      btn.textContent = "Sending…";
      try {
        const res = await fetch(FORM_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(data) });
        if (!res.ok) throw new Error(res.status);
        form.classList.add("sent");
        btn.textContent = "Request sent";
        note.textContent = "Thank you. Tabatha will reply within 1 business day to book your call.";
      } catch {
        btn.textContent = "Launch your project";
        note.textContent = "Couldn't send. Try again, or email us directly.";
      }
    });
  }

  /* ---------- cookie notice ----------
     The site sets no tracking or advertising cookies. The only thing stored is the
     visitor's choice to hide this notice (localStorage, on their device). */
  (() => {
    const KEY = "qh-cookie-notice";
    const seen = () => { try { return localStorage.getItem(KEY) === "ok"; } catch { return false; } };
    let el = null;
    function build() {
      el = document.createElement("div");
      el.className = "cookie"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Cookie notice");
      el.innerHTML = `<p class="cookie__k mono"><span>Cookie notice</span><span>No tracking</span></p>
        <p>This site uses no tracking or advertising cookies. Your browser only remembers that you closed this notice. Details in the <a href="privacy.html#cookies">Privacy Policy</a>.</p>
        <div class="cookie__row"><button type="button" class="btn btn--ink btn--sm"><span>Got it</span></button></div>`;
      document.body.appendChild(el);
      el.querySelector("button").addEventListener("click", () => {
        try { localStorage.setItem(KEY, "ok"); } catch {}
        el.classList.remove("on");
      });
    }
    function show() { if (!el) build(); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("on"))); }
    document.querySelectorAll("[data-cookie-open]").forEach((b) => b.addEventListener("click", show));
    // keep the first screen (offer + CTA) clean: appear after the hero is scrolled past, or after 12 s
    if (!seen()) {
      let done = false;
      const go = () => { if (done) return; done = true; removeEventListener("scroll", onS); show(); };
      const onS = () => { if (scrollY > innerHeight * 0.6) go(); };
      addEventListener("scroll", onS, { passive: true });
      setTimeout(go, 12000);
    }
  })();

  /* ---------- hero title: fit the longest line to the column ---------- */
  const heroTitle = document.querySelector(".hero__title");
  if (heroTitle && "ResizeObserver" in window) {
    const body = heroTitle.parentElement;
    const fit = () => {
      heroTitle.style.removeProperty("--ht");
      const spans = [...heroTitle.querySelectorAll(".line > span")];
      const widest = Math.max(...spans.map((sp) => sp.scrollWidth));
      const avail = body.clientWidth;
      if (!widest || !avail) return;
      const fs = parseFloat(getComputedStyle(heroTitle).fontSize);
      const target = Math.min(fs * (avail / widest) * 0.98, 260);
      heroTitle.style.setProperty("--ht", `${target.toFixed(1)}px`);
    };
    (document.fonts ? document.fonts.ready : Promise.resolve()).then(fit);
    let lastW = 0;
    new ResizeObserver(() => { if (body.clientWidth !== lastW) { lastW = body.clientWidth; requestAnimationFrame(fit); } }).observe(body);
  }

  /* ---------- depth gauge: where you are on the page (desktop, fine pointer only) ----------
     Everything is measured on resize; a scroll frame only moves one mark and swaps one number. */
  (() => {
    const secs = [...document.querySelectorAll("[data-gauge]")];
    if (secs.length < 3 || !matchMedia("(hover:hover) and (pointer:fine)").matches) return;
    const g = document.createElement("nav");
    g.className = "gauge"; g.setAttribute("aria-label", "Page sections");
    g.innerHTML = `<i class="gauge__rail"></i><i class="gauge__ticks"></i><i class="gauge__mark"><span>00%</span></i>` +
      secs.map((s) => `<a class="gauge__dot" href="#${s.id}"><span>${s.dataset.gauge}</span></a>`).join("");
    document.body.appendChild(g);
    const mark = g.querySelector(".gauge__mark"), num = mark.querySelector("span"), dots = [...g.querySelectorAll(".gauge__dot")];
    const sheets = [...document.querySelectorAll("[data-theme]")];
    let max = 1, H = 0, tops = [], bands = [], lastPct = -1, lastOn = -1, ticking = false;
    function measure() {
      max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
      H = g.clientHeight;
      tops = secs.map((s) => s.getBoundingClientRect().top + scrollY);
      tops.forEach((t, i) => { dots[i].style.top = `${(clamp(t / max) * 100).toFixed(2)}%`; });
      bands = sheets.map((el) => { const r = el.getBoundingClientRect(); return [r.top + scrollY, r.bottom + scrollY, el.dataset.theme]; });
      lastPct = -1; lastOn = -1;
    }
    function update() {
      ticking = false;
      const y = scrollY, p = clamp(y / max);
      mark.style.setProperty("--y", `${(p * H).toFixed(1)}px`);
      const pct = Math.round(p * 100);
      if (pct !== lastPct) { lastPct = pct; num.textContent = `${String(pct).padStart(2, "0")}%`; }
      let on = 0;
      for (let i = 0; i < tops.length; i++) if (tops[i] <= y + innerHeight * 0.4) on = i;
      if (on !== lastOn) { if (lastOn >= 0) dots[lastOn].classList.remove("on"); dots[on].classList.add("on"); lastOn = on; }
      const mid = y + innerHeight / 2, b = bands.find((x) => x[0] <= mid && x[1] > mid);
      g.classList.toggle("is-paper", !!b && b[2] === "paper");
    }
    addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    new ResizeObserver(() => { measure(); update(); }).observe(document.body);
    measure(); update();
  })();

  /* ---------- facts: numbers count up once when they come into view ---------- */
  (() => {
    const nums = [...document.querySelectorAll("[data-count]")].filter((n) => +n.dataset.count > 0);
    if (!nums.length || reduced) return;
    const run = (el) => {
      const to = +el.dataset.count, t0 = performance.now(), D = 1100;
      const step = (now) => {
        const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
        el.textContent = Math.round(to * e);
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    const cio = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) { cio.unobserve(en.target); run(en.target); } }), { threshold: 0.6 });
    nums.forEach((n) => { n.textContent = "0"; cio.observe(n); });
  })();
})();
