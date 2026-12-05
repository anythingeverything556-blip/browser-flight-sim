// Keep stored settings, the range control and renderer on the same supported scale.
// Reject coercion of booleans/null/empty strings; older numeric strings are harmless.
export function normalizeRenderScale(value) {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.min(2.5, Math.max(0.75, n)) * 20) / 20;
}

export function effectiveRenderRatio(base, scale, adaptive, native, cockpit, isF27) {
  const scaled = base * (adaptive ? scale : 1);
  return !isF27 && cockpit ? Math.max(scaled, Math.min(base, native)) : scaled;
}

// Limit the full-size scene, composition and glass buffers together.
export function limitRenderRatio(requested, width, height, native, memoryGB, opts = null) {
  const area = Math.max(1, width * height);
  const pixels = opts?.maxPixels > 0 ? opts.maxPixels : (memoryGB > 0 && memoryGB <= 4 ? 3_200_000 : 5_500_000);
  const cap = Math.sqrt(pixels / area);
  if (opts?.allowSubNative) return Math.min(requested, Math.max(0.5, cap));
  return Math.min(requested, Math.max(Math.min(native, 2), cap));
}

export function syncRendererSize(renderer, ratio, width, height) {
  const size = renderer.getSize({ set(x, y) { this.x = x; this.y = y; return this; } });
  if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
  if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
}
