import { removeBackground } from "https://esm.sh/@imgly/background-removal@1.7.0";

const $ = (id) => document.getElementById(id);
let DPI = 600;
const MAXSIDE = 3000;
const cm2px = (cm) => Math.round((cm / 2.54) * DPI);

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

// remove small disconnected specks left by the model (keep components that are a real part of the person)
function dropIslands(img) {
  const { data, width: W, height: H } = img, N = W * H, lab = new Int32Array(N), sizes = [0];
  const stack = new Int32Array(N); let L = 0;
  for (let s0 = 0; s0 < N; s0++) {
    if (lab[s0] || data[s0 * 4 + 3] < 40) continue;
    L++; let sp = 0, n = 0; stack[sp++] = s0; lab[s0] = L;
    while (sp) { const p = stack[--sp]; n++; const px = p % W, py = (p / W) | 0;
      if (px > 0) { const q = p - 1; if (!lab[q] && data[q * 4 + 3] >= 40) { lab[q] = L; stack[sp++] = q; } }
      if (px < W - 1) { const q = p + 1; if (!lab[q] && data[q * 4 + 3] >= 40) { lab[q] = L; stack[sp++] = q; } }
      if (py > 0) { const q = p - W; if (!lab[q] && data[q * 4 + 3] >= 40) { lab[q] = L; stack[sp++] = q; } }
      if (py < H - 1) { const q = p + W; if (!lab[q] && data[q * 4 + 3] >= 40) { lab[q] = L; stack[sp++] = q; } } }
    sizes.push(n);
  }
  const big = Math.max(...sizes), keep = Math.max(50, big * 0.01);
  for (let i = 0; i < N; i++) { const a = data[i * 4 + 3]; if (a > 0 && a < 255) data[i * 4 + 3] = Math.round(255 * sstep(0.06, 0.8, a / 255)); }
  for (let i = 0; i < N; i++) if (data[i * 4 + 3] && (!lab[i] ? true : sizes[lab[i]] < keep)) data[i * 4 + 3] = 0;
}

// bounding box of the person (rows/cols with enough opaque pixels)
function personBox(img) {
  const { data, width: W, height: H } = img, cols = new Uint32Array(W), rows = new Uint32Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 128) { cols[x]++; rows[y]++; }
  const tc = Math.max(2, H * 0.01), tr = Math.max(2, W * 0.01);
  let x0 = 0, x1 = W, y0 = 0, y1 = H;
  while (x0 < W && cols[x0] < tc) x0++; while (x1 > x0 && cols[x1 - 1] < tc) x1--;
  while (y0 < H && rows[y0] < tr) y0++; while (y1 > y0 && rows[y1 - 1] < tr) y1--;
  return { x0, x1, y0, y1 };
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
    const opts = (lo, hi) => ({
      model: "isnet",
      output: { format: "image/png", quality: 1 },
      progress: (key, cur, total) => {
        if (key.startsWith("fetch")) setProg(0.05 + 0.6 * (cur / total), "جاري تحميل نموذج الذكاء الاصطناعي (أول مرة بس)...");
        else setProg(lo, "جاري إزالة الخلفية بدقة...");
      },
    });
    const out = await removeBackground(blob, opts(0.7));
    setProg(0.8, "جاري تنضيف الحواف...");
    const bmp = await createImageBitmap(out);
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0);
    let cutImg = x.getImageData(0, 0, c.width, c.height);
    // second pass: if the person is small in the frame, crop around them so the model sees them at full resolution
    const bb = personBox(cutImg);
    const fw = bb.x1 - bb.x0, fh = bb.y1 - bb.y0;
    if (fw * fh < 0.55 * c.width * c.height) {
      const mx = Math.round(fw * 0.14), my = Math.round(fh * 0.1);
      const cx0 = Math.max(0, bb.x0 - mx), cy0 = Math.max(0, bb.y0 - my), cx1 = Math.min(c.width, bb.x1 + mx), cy1 = Math.min(c.height, bb.y1 + my);
      const cc = document.createElement("canvas"); cc.width = cx1 - cx0; cc.height = cy1 - cy0;
      cc.getContext("2d").drawImage(src, cx0, cy0, cc.width, cc.height, 0, 0, cc.width, cc.height);
      setProg(0.82, "جاري إعادة المعالجة على الشخص بدقة أعلى...");
      const out2 = await removeBackground(await new Promise((r) => cc.toBlob(r, "image/png")), opts(0.85));
      const b2 = await createImageBitmap(out2);
      const t = document.createElement("canvas"); t.width = c.width; t.height = c.height;
      const tx = t.getContext("2d", { willReadFrequently: true }); tx.drawImage(b2, cx0, cy0, cc.width, cc.height);
      cutImg = tx.getImageData(0, 0, c.width, c.height);
    }
    state.cut = cutImg;
    state.w = c.width; state.h = c.height;
    setProg(0.93, "جاري تدقيق حواف الشعر...");
    await new Promise((r) => setTimeout(r, 30));
    refineAlpha(state.cut, src);
    cleanBg(state.cut, src);
    dropIslands(state.cut);
    decontaminate(state.cut, src);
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


// ---- edge refinement: guided filter (alpha follows the real edges of the photo) ----
function box(a, W, H, r) {
  const t = new Float32Array(W * H), o = new Float32Array(W * H), P = new Float64Array(Math.max(W, H) + 1);
  for (let y = 0; y < H; y++) { const row = y * W; P[0] = 0;
    for (let x = 0; x < W; x++) P[x + 1] = P[x] + a[row + x];
    for (let x = 0; x < W; x++) { const l = Math.max(0, x - r), h = Math.min(W, x + r + 1); t[row + x] = (P[h] - P[l]) / (h - l); } }
  for (let x = 0; x < W; x++) { P[0] = 0;
    for (let y = 0; y < H; y++) P[y + 1] = P[y] + t[y * W + x];
    for (let y = 0; y < H; y++) { const l = Math.max(0, y - r), h = Math.min(H, y + r + 1); o[y * W + x] = (P[h] - P[l]) / (h - l); } }
  return o;
}
function refineAlpha(img, srcCanvas) {
  const { data, width: W, height: H } = img, N = W * H;
  let sd;
  if (srcCanvas.width === W && srcCanvas.height === H) sd = srcCanvas.getContext("2d").getImageData(0, 0, W, H).data;
  else { const t = document.createElement("canvas"); t.width = W; t.height = H; const tx = t.getContext("2d"); tx.drawImage(srcCanvas, 0, 0, W, H); sd = tx.getImageData(0, 0, W, H).data; }
  const I = new Float32Array(N), p = new Float32Array(N), Ip = new Float32Array(N), II = new Float32Array(N);
  for (let i = 0; i < N; i++) { const g = (0.299 * sd[i * 4] + 0.587 * sd[i * 4 + 1] + 0.114 * sd[i * 4 + 2]) / 255; I[i] = g; p[i] = data[i * 4 + 3] / 255; Ip[i] = g * p[i]; II[i] = g * g; }
  const r = Math.max(4, Math.round(Math.max(W, H) / 350)), eps = 1e-3;
  const mI = box(I, W, H, r), mp = box(p, W, H, r), mIp = box(Ip, W, H, r), mII = box(II, W, H, r);
  const A = new Float32Array(N), B = new Float32Array(N);
  for (let i = 0; i < N; i++) { const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i]; A[i] = c / (v + eps); B[i] = mp[i] - A[i] * mI[i]; }
  const mA = box(A, W, H, r), mB = box(B, W, H, r), mp2 = box(p, W, H, r * 2), mps = box(p, W, H, Math.max(2, Math.round(r / 3)));
  for (let i = 0; i < N; i++) {
    let q = mA[i] * I[i] + mB[i];
    if (mp2[i] < 0.004 || mps[i] < 0.03) q = 0; else if (mp2[i] > 0.996) q = 1;
    data[i * 4 + 3] = Math.round(Math.min(1, Math.max(0, q)) * 255);
  }
}

// drop semi-transparent pixels whose colour matches the surrounding old background (wall/plant patches left in the mask)
function cleanBg(img, srcCanvas) {
  const { data, width: W, height: H } = img, N = W * H;
  let sd;
  if (srcCanvas.width === W && srcCanvas.height === H) sd = srcCanvas.getContext("2d").getImageData(0, 0, W, H).data;
  else { const t = document.createElement("canvas"); t.width = W; t.height = H; const tx = t.getContext("2d"); tx.drawImage(srcCanvas, 0, 0, W, H); sd = tx.getImageData(0, 0, W, H).data; }
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = data[i * 4 + 3] < 8 ? 1 : 0;
  const r = Math.max(12, Math.round(Math.max(W, H) / 70));
  const bw = box(w, W, H, r), bc = [0, 1, 2].map((c) => { const f = new Float32Array(N); for (let i = 0; i < N; i++) f[i] = w[i] * sd[i * 4 + c]; const b = box(f, W, H, r); for (let i = 0; i < N; i++) b[i] = bw[i] > 0.01 ? b[i] / bw[i] : -1; return b; });
  const k = new Float32Array(N).fill(1);
  for (let i = 0; i < N; i++) {
    const a = data[i * 4 + 3];
    if (a < 8 || a > 240 || bc[0][i] < 0) continue;
    const dr = sd[i * 4] - bc[0][i], dg = sd[i * 4 + 1] - bc[1][i], db = sd[i * 4 + 2] - bc[2][i];
    k[i] = sstep(0.04, 0.22, Math.sqrt(dr * dr + dg * dg + db * db) / 255);
  }
  const kb = box(k, W, H, Math.max(3, Math.round(Math.max(W, H) / 700)));
  for (let i = 0; i < N; i++) { const a = data[i * 4 + 3]; if (a < 8 || a > 240) continue; data[i * 4 + 3] = Math.round(a * Math.min(k[i], kb[i] * 1.0 + 0.15 > 1 ? 1 : kb[i] + 0.15) * 1); }
}

// foreground colour estimation (blur-fusion): recover the true person colour at semi-transparent edges
function decontaminate(img, srcCanvas) {
  const { data, width: W, height: H } = img, N = W * H;
  let sd;
  if (srcCanvas.width === W && srcCanvas.height === H) sd = srcCanvas.getContext("2d").getImageData(0, 0, W, H).data;
  else { const t = document.createElement("canvas"); t.width = W; t.height = H; const tx = t.getContext("2d"); tx.drawImage(srcCanvas, 0, 0, W, H); sd = tx.getImageData(0, 0, W, H).data; }
  const a = new Float32Array(N), ia = new Float32Array(N);
  for (let i = 0; i < N; i++) { a[i] = data[i * 4 + 3] / 255; ia[i] = 1 - a[i]; }
  const F = [0, 1, 2].map((c) => { const f = new Float32Array(N); for (let i = 0; i < N; i++) f[i] = sd[i * 4 + c]; return f; });
  const I = F.map((f) => Float32Array.from(f));
  const rad = [Math.max(6, Math.round(Math.max(W, H) / 150)), 2];
  for (const r of rad) {
    const ba = box(a, W, H, r), bia = box(ia, W, H, r);
    for (let c = 0; c < 3; c++) {
      const fa = new Float32Array(N), fb = new Float32Array(N);
      for (let i = 0; i < N; i++) { fa[i] = F[c][i] * a[i]; fb[i] = I[c][i] * ia[i]; }
      const bf = box(fa, W, H, r), bb = box(fb, W, H, r);
      for (let i = 0; i < N; i++) {
        if (a[i] > 0.995 || a[i] < 0.002) continue;
        const Fb = ba[i] > 1e-4 ? bf[i] / ba[i] : I[c][i], Bb = bia[i] > 1e-4 ? bb[i] / bia[i] : I[c][i];
        const v = Fb + a[i] * (I[c][i] - a[i] * Fb - (1 - a[i]) * Bb);
        F[c][i] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
  for (let i = 0; i < N; i++) { if (a[i] < 0.002) continue; data[i * 4] = F[0][i]; data[i * 4 + 1] = F[1][i]; data[i * 4 + 2] = F[2][i]; }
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

$("dpi").addEventListener("change", () => { DPI = +$("dpi").value; });
function sizeCm() { return $("size").value.split("x").map(Number); }

function renderId() {
  DPI = +$("dpi").value;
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
  const view = $("cId"); view.width = c.width; view.height = c.height; view.style.width = "min(340px, 100%)";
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
  const W = canvas.width, H = canvas.height, x = canvas.getContext("2d");
  const blurC = document.createElement("canvas"); blurC.width = W; blurC.height = H;
  const bx = blurC.getContext("2d"); bx.filter = `blur(${(0.9 * DPI / 300).toFixed(2)}px)`; bx.drawImage(canvas, 0, 0);
  if (bx.filter === "none") return;
  const o = x.getImageData(0, 0, W, H), s = o.data, b = bx.getImageData(0, 0, W, H).data, k = amt * 1.4;
  for (let i = 0; i < s.length; i += 4) for (let c = 0; c < 3; c++) s[i + c] = s[i + c] + (s[i + c] - b[i + c]) * k;
  x.putImageData(o, 0, 0);
}

function renderSheet() {
  DPI = +$("dpi").value;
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
  $("sheetcap").textContent = `ورقة الطباعة ${land ? "15×10" : "10×15"} سم، ${cols * rows} صور (${wc}×${hc} سم) - ${DPI} DPI`;
}

let raf = 0;
function render() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { renderId(); renderSheet(); }); }
["zoom", "shift", "hshift", "sharp", "size", "orient", "dpi"].forEach((id) => $(id).addEventListener("input", () => state.cut && render()));
$("edge").addEventListener("input", () => { if (!state.cut) return; buildFlat(); render(); });

// exports carry the real DPI so the print shop prints at true size
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = crcT[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function encode(canvas) {
  const png = $("fmt").value === "png";
  const b = await new Promise((r) => canvas.toBlob(r, png ? "image/png" : "image/jpeg", 0.98));
  const u = new Uint8Array(await b.arrayBuffer());
  if (!png) {
    if (u[2] === 0xff && u[3] === 0xe0) { u[13] = 1; u[14] = DPI >> 8; u[15] = DPI & 255; u[16] = DPI >> 8; u[17] = DPI & 255; }
    return { blob: new Blob([u], { type: "image/jpeg" }), ext: "jpg" };
  }
  const ppm = Math.round(DPI / 0.0254), chunk = new Uint8Array(21), dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1; dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(u.length + 21); out.set(u.subarray(0, 33)); out.set(chunk, 33); out.set(u.subarray(33), 54);
  return { blob: new Blob([out], { type: "image/png" }), ext: "png" };
}
async function save(canvas, name) {
  const { blob, ext } = await encode(canvas), a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `${name}.${ext}`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$("dlId").onclick = () => save(state.idCanvas, `${state.name}-official`);
$("dlSheet").onclick = () => save($("cSheet"), `${state.name}-print-sheet`);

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
