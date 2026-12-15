// Real asset/download telemetry tracker for the loading screen UI.

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function formatSpeed(bps) {
  if (!Number.isFinite(bps) || bps < 1024) return '';
  if (bps < 1024 * 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

export async function readResponseBytes(response, onChunk) {
  const total = Number(response.headers?.get?.('content-length')) || 0;
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = new Uint8Array(await response.arrayBuffer());
    onChunk?.(buf.byteLength, total || buf.byteLength, true);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      loaded += value.byteLength;
      onChunk?.(loaded, total, false);
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  onChunk?.(loaded, total || loaded, true);
  return out;
}

export class LoadTracker {
  constructor() {
    this.reset();
  }
  reset(now = performance.now()) {
    this.startedAt = now;
    this.items = new Map();
    this.order = [];
    this.samples = [];
  }
  update(id, { label, category = 'aircraft', loaded = 0, total = 0, done = false } = {}, now = performance.now()) {
    let item = this.items.get(id);
    if (!item) {
      item = { id, label: label || id, category, loaded: 0, total: 0, done: false, updatedAt: now };
      this.items.set(id, item);
      this.order.push(id);
    }
    if (label) item.label = label;
    if (category) item.category = category;
    if (Number.isFinite(loaded) && loaded >= item.loaded) item.loaded = loaded;
    if (Number.isFinite(total) && total > item.total) item.total = total;
    if (done) {
      item.done = true;
      if (item.total < item.loaded) item.total = item.loaded;
    }
    item.updatedAt = now;
    const totalLoaded = this.totalLoaded();
    const last = this.samples[this.samples.length - 1];
    if (!last || now - last.t >= 120) {
      this.samples.push({ t: now, bytes: totalLoaded });
      while (this.samples.length > 24 && now - this.samples[0].t > 2500) this.samples.shift();
    }
    return item;
  }
  totalLoaded() {
    let sum = 0;
    for (const it of this.items.values()) sum += it.loaded || 0;
    return sum;
  }
  snapshot(now = performance.now()) {
    let loaded = 0, total = 0, activeCount = 0, doneCount = 0;
    let activeItem = null;
    const recent = [];
    for (const id of this.order) {
      const it = this.items.get(id);
      if (!it) continue;
      loaded += it.loaded || 0;
      total += Math.max(it.total || 0, it.loaded || 0);
      if (it.done) doneCount++;
      else {
        activeCount++;
        if (!activeItem || it.updatedAt >= activeItem.updatedAt) activeItem = it;
      }
      recent.push(it);
    }
    recent.sort((a, b) => (a.done !== b.done ? (a.done ? 1 : -1) : b.updatedAt - a.updatedAt));
    let speedBps = 0;
    if (this.samples.length >= 2) {
      const first = this.samples[0], last = this.samples[this.samples.length - 1];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0.08 && now - last.t < 2200 && last.bytes > first.bytes) speedBps = (last.bytes - first.bytes) / dt;
    } else if (loaded > 0) {
      const dt = Math.max(0.2, (now - this.startedAt) / 1000);
      speedBps = loaded / dt;
    }
    return {
      loaded,
      total,
      speedBps: activeCount > 0 ? speedBps : 0,
      activeCount,
      doneCount,
      totalCount: this.items.size,
      activeItem,
      recent: recent.slice(0, 4),
      elapsedSec: Math.max(0, (now - this.startedAt) / 1000),
    };
  }
}
