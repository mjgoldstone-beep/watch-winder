// Centers, sizes and straightens a watch photo. The original is never changed:
// a "framing" only records where the watch is, and the clean picture is drawn
// from it. x, y and r (the case radius) are fractions of the photo's width;
// angle is how far the watch is turned clockwise, in degrees.

export const FILL = 0.8; // the case fills this share of the round window
const BACK = '#0d1012';
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
export const normAngle = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

export const plain = (w, h) => ({ x: 0.5, y: h / w / 2, r: (Math.min(w, h) / w / 2) * FILL, angle: 0, tone: false, backdrop: false });

// Raise this when automatic framing improves, and every photo that wasn't
// adjusted by hand is done again the next time the app opens.
export const VERSION = 2;
export const needsFixing = (f) => !f || (!f.hand && !f.original && f.v !== VERSION);

// Turns the points Claude found into a framing, or null if there is no watch.
export function fromPoints(p, w, h) {
  if (!p?.watch_visible) return null;
  const { twelve: a, six: b, center: c, case_box: box } = p;
  const good = (...n) => n.every(Number.isFinite);
  const make = (x, y, r, angle) => (x < 0 || y < 0 || x > w || y > h || r < Math.min(w, h) * 0.04 || r > Math.max(w, h) ? null
    : { x: x / w, y: y / w, r: r / w, angle, tone: true, backdrop: true, v: VERSION });
  if (!good(box?.left, box?.top, box?.right, box?.bottom)) return null;
  const boxR = (box.right - box.left + box.bottom - box.top) / 4;
  if (good(a?.x, a?.y, b?.x, b?.y, c?.x, c?.y)) {
    const r = Math.hypot(a.x - b.x, a.y - b.y) / 2;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // The three measurements should agree before the tilt is trusted.
    if (r / boxR >= 0.6 && r / boxR <= 1.5 && Math.hypot(mid.x - c.x, mid.y - c.y) <= r * 0.45) {
      return make((mid.x + c.x) / 2, (mid.y + c.y) / 2, r, normAngle((Math.atan2(a.x - b.x, b.y - a.y) * 180) / Math.PI));
    }
  }
  // Otherwise still center and size it from the box, without turning it.
  return make((box.left + box.right) / 2, (box.top + box.bottom) / 2, boxR, 0);
}

// The second look: `again` was measured on a straightened close-up (a square
// picture drawn with `first`), so it is converted back to the original photo.
export function refine(first, again) {
  if (!again) return first;
  const unit = first.r / (0.5 * FILL);
  const dx = (again.x - 0.5) * unit, dy = (again.y - 0.5) * unit;
  const a = (first.angle * Math.PI) / 180;
  return { ...first, x: first.x + dx * Math.cos(a) - dy * Math.sin(a), y: first.y + dx * Math.sin(a) + dy * Math.cos(a), r: again.r * unit, angle: normAngle(first.angle + again.angle) };
}

// Gentle light correction, measured on the watch only so a bright table or a
// dark sleeve doesn't affect it. Colors keep their balance: gold stays gold.
export function toneRange(data, size, radius) {
  const hist = new Uint32Array(256);
  let n = 0;
  const c = size / 2;
  for (let y = 0; y < size; y += 2) for (let x = 0; x < size; x += 2) {
    if ((x - c) ** 2 + (y - c) ** 2 > radius ** 2) continue;
    const i = (y * size + x) * 4;
    hist[Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114)]++;
    n++;
  }
  const at = (share) => { let sum = 0; for (let v = 0; v < 256; v++) { sum += hist[v]; if (sum >= n * share) return v; } return 255; };
  const low = Math.min(at(0.01), 36);
  const high = Math.max(at(0.99), low + 175);
  return [low, Math.min(high, 255)];
}

export function draw(canvas, img, f) {
  const size = canvas.width, c = size / 2;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const w = img.naturalWidth || img.width;
  const k = (c * FILL) / (f.r * w);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = BACK;
  g.fillRect(0, 0, size, size);
  g.imageSmoothingQuality = 'high';
  g.translate(c, c);
  g.rotate((-f.angle * Math.PI) / 180);
  g.scale(k, k);
  g.drawImage(img, -f.x * w, -f.y * w);
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (f.tone) {
    const px = g.getImageData(0, 0, size, size);
    const [low, high] = toneRange(px.data, size, c * FILL);
    const map = new Uint8ClampedArray(256).map((_, v) => ((v - low) * 255) / (high - low));
    for (let i = 0; i < px.data.length; i += 4) for (let j = 0; j < 3; j++) px.data[i + j] = map[px.data[i + j]];
    g.putImageData(px, 0, 0);
  }
  if (f.backdrop) {
    // Fades whatever is behind the watch into the dark of the winder.
    const fade = g.createRadialGradient(c, c, c * FILL * 1.07, c, c, c);
    fade.addColorStop(0, '#0d101200'); fade.addColorStop(0.55, '#0d1012b8'); fade.addColorStop(1, '#0d1012fa');
    g.fillStyle = fade;
    g.fillRect(0, 0, size, size);
  }
}

export async function openImage(blob) {
  const url = URL.createObjectURL(blob);
  try { const img = new Image(); img.src = url; await img.decode(); return img; } finally { URL.revokeObjectURL(url); }
}

export async function cleanPicture(blob, framing, size = 760) {
  const img = await openImage(blob);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas, img, framing);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('Could not draw the photo'))), 'image/jpeg', 0.9));
}

export const limit = (f, w, h) => ({ ...f, x: clamp(f.x, 0, 1), y: clamp(f.y, 0, h / w), r: clamp(f.r, 0.04, Math.max(1, h / w)) });
