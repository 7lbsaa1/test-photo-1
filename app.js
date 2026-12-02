import { removeBackground } from "https://esm.sh/@imgly/background-removal@1.7.0";

const $ = (id) => document.getElementById(id);
const DPI = 300, MAXSIDE = 2400;
const cm2px = (cm) => Math.round((cm / 2.54) * DPI);

// theme
const root = document.documentElement;
root.dataset.theme = localStorage.getItem("theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
$("theme").onclick = () => { root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"; localStorage.setItem("theme", root.dataset.theme); };

const state = { crop: null, hist: [], brush: false, cut: null, flat: null, metrics: null, w: 0, h: 0, idCanvas: null, name: "photo" };

// file input
const drop = $("drop"), fileIn = $("file");
fileIn.onchange = () => fileIn.files[0] && handle(fileIn.files[0]);
["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (ev) => ev.dataTransfer.files[0] && handle(ev.dataTransfer.files[0]));
$("again").onclick = () => { $("step-work").classList.add("hidden"); $("step-upload").classList.remove("hidden"); fileIn.value = ""; $("err").classList.add("hidden"); };

function showErr(m) { $("err").textContent = m; $("err").classList.remove("hidden"); }

async function loadScaled(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const k = Math.min(1, MAXSIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(bmp, 0, 0, w, h);
  return c;
}

async function handle(file) {
  $("err").classList.add("hidden");
  if (!file.type.startsWith("image/")) return showErr("اختار ملف صورة من فضلك.");
  state.name = file.name.replace(/\.[^.]+$/, "") || "photo";
  $("step-upload").classList.add("hidden");
  $("step-work").classList.remove("hidden");
  $("results").classList.add("hidden"); $("controls").classList.add("hidden"); $("sheetwrap").classList.add("hidden");
  $("prog").classList.remove("hidden");
  try {
    const src = await loadScaled(file);
    $("results").classList.remove("hidden");
    drawFit($("cOrig"), src, 360);
    const blob = await new Promise((r) => src.toBlob(r, "image/png"));
    setProg(0.02, "جاري تجهيز الذكاء الاصطناعي...");
    const out = await removeBackground(blob, {
      model: "isnet",
      output: { format: "image/png", quality: 1 },
      progress: (key, cur, total) => {
        if (key.startsWith("fetch")) setProg(0.05 + 0.6 * (cur / total), "جاري تحميل نموذج الذكاء الاصطناعي (أول مرة بس)...");
        else setProg(0.75, "جاري إزالة الخلفية بدقة...");
      },
    });
    setProg(0.9, "جاري تنضيف الحواف...");
    const bmp = await createImageBitmap(out);
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0);
    state.cut = x.getImageData(0, 0, c.width, c.height);
    state.w = c.width; state.h = c.height;
    decontaminate(state.cut);
    state.metrics = measure(state.cut);
    buildFlat();
    setProg(1, "تمام");
    $("prog").classList.add("hidden");
    $("controls").classList.remove("hidden"); $("sheetwrap").classList.remove("hidden");
    render();
  } catch (e) {
    console.error(e);
    $("prog").classList.add("hidden");
    showErr("حصل خطأ في المعالجة. جرّب صورة تانية أو حدّث الصفحة.");
  }
}
function setProg(p, t) { $("barfill").style.width = Math.round(p * 100) + "%"; $("progtext").textContent = t; }
function drawFit(canvas, src, maxw) {
  const k = Math.min(1, maxw / src.width);
  canvas.width = Math.round(src.width * k); canvas.height = Math.round(src.height * k);
  const x = canvas.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, canvas.width, canvas.height);
}

// replace RGB of edge pixels (contaminated by old background) with nearby solid subject colour
function decontaminate(img) {
  const { data, width: W, height: H } = img, R = 4;
  const src = new Uint8ClampedArray(data);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, a = src[i + 3];
    if (a > 235 || a < 3) continue;
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -R; dy <= R; dy++) { const yy = y + dy; if (yy < 0 || yy >= H) continue;
      for (let dx = -R; dx <= R; dx++) { const xx = x + dx; if (xx < 0 || xx >= W) continue;
        const j = (yy * W + xx) * 4; if (src[j + 3] > 245) { r += src[j]; g += src[j + 1]; b += src[j + 2]; n++; } } }
    if (n) { data[i] = r / n; data[i + 1] = g / n; data[i + 2] = b / n; }
  }
}

// head top, centroid, estimated head height from the person mask
function measure(img) {
  const { data, width: W, height: H } = img;
  const rowW = new Float32Array(H), rowX = new Float32Array(H), rowC = new Float32Array(H);
  let y0 = -1, y1 = -1;
  for (let y = 0; y < H; y++) { let n = 0, sx = 0, mn = W, mx = 0;
    for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 128) { n++; sx += x; if (x < mn) mn = x; if (x > mx) mx = x; }
    rowC[y] = (mn + mx) / 2;
    rowW[y] = n; rowX[y] = n ? sx / n : 0;
    if (n > W * 0.01) { if (y0 < 0) y0 = y; y1 = y; } }
  if (y0 < 0) { y0 = 0; y1 = H - 1; }
  const bh = y1 - y0 + 1;
  let headW = 0; for (let y = y0 + Math.round(bh * 0.04); y < y0 + bh * 0.22; y++) headW = Math.max(headW, rowW[y]);
  let ys = y0 + bh * 0.75;
  for (let y = y0 + Math.round(bh * 0.15); y <= y1; y++) if (rowW[y] > headW * 1.5) { ys = y; break; }
  const headH = Math.min(Math.max((ys - y0) * 0.9, bh * 0.3), bh * 0.95);
  let cx = 0, cn = 0; for (let y = y0 + Math.round(bh * 0.1); y < Math.max(ys, y0 + bh * 0.2); y++) if (rowW[y]) { cx += rowC[y]; cn++; }
  return { y0, y1, headH, cx: cn ? cx / cn : W / 2 };
}

const sstep = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
function buildFlat() {
  const e = +$("edge").value, c = 0.5 - e * 0.03, w = 0.35;
  const { data, width: W, height: H } = state.cut;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const x = cv.getContext("2d"); const out = x.createImageData(W, H), o = out.data;
  for (let i = 0; i < data.length; i += 4) {
    const a = sstep(c - w, c + w, data[i + 3] / 255);
    o[i] = data[i] * a + 255 * (1 - a); o[i + 1] = data[i + 1] * a + 255 * (1 - a); o[i + 2] = data[i + 2] * a + 255 * (1 - a); o[i + 3] = 255;
  }
  x.putImageData(out, 0, 0); state.flat = cv;
}

function sizeCm() { return $("size").value.split("x").map(Number); }

function renderId() {
  const [wc, hc] = sizeCm(), pw = cm2px(wc), ph = cm2px(hc), m = state.metrics;
  let H = (m.headH / 0.72) * (100 / +$("zoom").value);
  const W = H * (pw / ph);
  let top = m.y0 - 0.12 * H + (+$("shift").value / 100) * H;
  let left = m.cx - W / 2 + (+$("hshift").value / 100) * W;
  // clip to the image, white elsewhere
  const c = document.createElement("canvas"); c.width = pw; c.height = ph;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, pw, ph);
  const k = pw / W; state.crop = { left, top, k };
  const sx = Math.max(0, left), sy = Math.max(0, top), ex = Math.min(state.w, left + W), ey = Math.min(state.h, top + H);
  if (ex > sx && ey > sy) {
    const tile = stepResize(state.flat, sx, sy, ex - sx, ey - sy, Math.round((ex - sx) * k), Math.round((ey - sy) * k));
    x.drawImage(tile, Math.round((sx - left) * k), Math.round((sy - top) * k));
  }
  sharpen(c, +$("sharp").value / 100);
  state.idCanvas = c;
  const view = $("cId"); view.width = c.width; view.height = c.height; view.style.width = Math.min(300, c.width) + "px";
  view.getContext("2d").drawImage(c, 0, 0);
}
// resize in steps of at most 2x for smooth, ringing-free results
function stepResize(srcCanvas, sx, sy, sw, sh, tw, th) {
  let cur = document.createElement("canvas"); cur.width = Math.max(1, Math.round(sw)); cur.height = Math.max(1, Math.round(sh));
  let cx = cur.getContext("2d"); cx.imageSmoothingQuality = "high"; cx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, cur.width, cur.height);
  while (cur.width !== tw || cur.height !== th) {
    const nw = tw > cur.width ? Math.min(tw, cur.width * 2) : Math.max(tw, Math.round(cur.width / 2));
    const nh = th > cur.height ? Math.min(th, cur.height * 2) : Math.max(th, Math.round(cur.height / 2));
    const n = document.createElement("canvas"); n.width = nw; n.height = nh;
    const nx = n.getContext("2d"); nx.imageSmoothingQuality = "high"; nx.drawImage(cur, 0, 0, nw, nh); cur = n;
  }
  return cur;
}
function sharpen(canvas, amt) {
  if (amt <= 0) return;
  const x = canvas.getContext("2d"), W = canvas.width, H = canvas.height, id = x.getImageData(0, 0, W, H), s = id.data, o = new Uint8ClampedArray(s);
  for (let y = 1; y < H - 1; y++) for (let xx = 1; xx < W - 1; xx++) { const i = (y * W + xx) * 4;
    for (let ch = 0; ch < 3; ch++) { const v = s[i + ch], nb = (s[i + ch - 4] + s[i + ch + 4] + s[i + ch - W * 4] + s[i + ch + W * 4]) / 4;
      o[i + ch] = v + (v - nb) * amt * 1.2; } }
  id.data.set(o); x.putImageData(id, 0, 0);
}

function renderSheet() {
  const [wc, hc] = sizeCm(), land = $("orient").value === "l";
  const SW = cm2px(land ? 15 : 10), SH = cm2px(land ? 10 : 15), pw = cm2px(wc), ph = cm2px(hc);
  const gap = cm2px(0.2), mar = cm2px(0.3);
  const cols = Math.max(0, Math.floor((SW - 2 * mar + gap) / (pw + gap))), rows = Math.max(0, Math.floor((SH - 2 * mar + gap) / (ph + gap)));
  const c = $("cSheet"); c.width = SW; c.height = SH;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, SW, SH);
  const gw = cols * pw + (cols - 1) * gap, gh = rows * ph + (rows - 1) * gap, ox = Math.round((SW - gw) / 2), oy = Math.round((SH - gh) / 2);
  x.strokeStyle = "#b8b8b8"; x.lineWidth = 1;
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const px = ox + q * (pw + gap), py = oy + r * (ph + gap);
    x.drawImage(state.idCanvas, px, py); x.strokeRect(px - 0.5, py - 0.5, pw + 1, ph + 1);
  }
  $("sheetcap").textContent = `ورقة الطباعة ${land ? "15×10" : "10×15"} سم، ${cols * rows} صور (${wc}×${hc} سم)`;
}

let raf = 0;
function render() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { renderId(); renderSheet(); }); }
["zoom", "shift", "hshift", "sharp", "size", "orient"].forEach((id) => $(id).addEventListener("input", () => state.cut && render()));
$("edge").addEventListener("input", () => { if (!state.cut) return; buildFlat(); render(); });

// JPEG with real 300 DPI so the print shop prints at true size
async function jpg300(canvas) {
  const b = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.95));
  const u = new Uint8Array(await b.arrayBuffer());
  if (u[2] === 0xff && u[3] === 0xe0) { u[13] = 1; u[14] = DPI >> 8; u[15] = DPI & 255; u[16] = DPI >> 8; u[17] = DPI & 255; }
  return new Blob([u], { type: "image/jpeg" });
}
async function save(canvas, name) {
  const b = await jpg300(canvas), a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$("dlId").onclick = () => save(state.idCanvas, `${state.name}-official.jpg`);
$("dlSheet").onclick = () => save($("cSheet"), `${state.name}-print-sheet.jpg`);

// manual eraser for leftovers (e.g. an object touching the hair)
$("brush").onclick = () => { state.brush = !state.brush; $("brush").textContent = state.brush ? "إيقاف الفرشاة" : "تفعيل الفرشاة"; $("cId").style.cursor = state.brush ? "crosshair" : ""; $("cId").style.touchAction = state.brush ? "none" : ""; };
$("undo").onclick = () => { const p = state.hist.pop(); if (p) { state.cut.data.set(p); buildFlat(); render(); } };
let painting = false;
function erase(ev) { 
  const v = $("cId"), r = v.getBoundingClientRect(), s = v.width / r.width;
  const px = (ev.clientX - r.left) * s, py = (ev.clientY - r.top) * s;
  const sx = state.crop.left + px / state.crop.k, sy = state.crop.top + py / state.crop.k, rad = (+$("bsize").value * s) / state.crop.k;
  const { data, width: W, height: H } = state.cut;
  for (let y = Math.max(0, Math.floor(sy - rad)); y < Math.min(H, sy + rad); y++) for (let x = Math.max(0, Math.floor(sx - rad)); x < Math.min(W, sx + rad); x++)
    if ((x - sx) ** 2 + (y - sy) ** 2 <= rad * rad) data[(y * W + x) * 4 + 3] = 0;
  buildFlat(); renderId();
}
$("cId").addEventListener("pointerdown", (ev) => { if (!state.brush) return; ev.preventDefault(); painting = true; $("cId").setPointerCapture(ev.pointerId);
  state.hist.push(new Uint8ClampedArray(state.cut.data)); if (state.hist.length > 6) state.hist.shift(); erase(ev); });
$("cId").addEventListener("pointermove", (ev) => { if (painting) erase(ev); });
$("cId").addEventListener("pointerup", () => { if (painting) { painting = false; state.metrics = measure(state.cut); render(); } });
