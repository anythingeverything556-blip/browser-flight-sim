// Terrain DEM decode/repair and photo-balance kernels for Earthwing.
// Compiled to wasm32-freestanding (see build.sh) and driven from src/terrain-wasm.js.
// Arithmetic mirrors src/terrain-dem.js and src/terrain-worker.js exactly
// (f32 height storage, f64 intermediates) so both paths stay in parity.
const std = @import("std");

const D2R: f64 = std.math.pi / 180.0;

// Regional bathymetry clamps [south lat, north lat, west lon, east lon, clamp m]
// — the same table as in src/terrain-dem.js.
const HB = [_][5]f64{
    .{ 29.5, 32.9, 35.2, 35.8, -430.0 },
    .{ 35.5, 36.9, -117.4, -116.4, -86.0 },
    .{ 32.5, 33.6, -116.3, -115.4, -70.0 },
    .{ 36.5, 47.5, 46.5, 55.0, -28.0 },
    .{ 28.5, 30.7, 25.5, 29.5, -133.0 },
    .{ 42.4, 43.2, 88.5, 90.5, -154.0 },
    .{ 13.5, 14.6, 40.0, 41.0, -125.0 },
};

const MIN_RUN: isize = 14;
const MAX_GAP: isize = 2;

// Repair counters, cumulative like demStats in JS; the bridge tracks deltas.
var stat_lines: i32 = 0;
var stat_border: i32 = 0;
var stat_compact: i32 = 0;

export fn statLines() i32 {
    return stat_lines;
}
export fn statBorder() i32 {
    return stat_border;
}
export fn statCompact() i32 {
    return stat_compact;
}
export fn abiVersion() i32 {
    return 1;
}

// ---- linear memory: JS-visible bump allocation + per-call scratch ----

// The linker-provided heap base sits above every Zig static (mutable scalars
// included), so bump allocation can never clobber module data.
const heap_base_sym = @extern([*]u8, .{ .name = "__heap_base" });
var heap_start: usize = 0;
var bump: usize = 0;
var scratch: usize = 0;
var mem_init: bool = false;

fn pagesNow() usize {
    const p = @wasmMemoryGrow(0, 0);
    if (p < 0) return 0;
    return @as(usize, @intCast(p));
}

fn ensureBytes(bytes: usize) bool {
    const cur = pagesNow() * 65536;
    const top = bump + bytes;
    if (top <= cur) return true;
    const delta = (top - cur + 65535) / 65536;
    return @wasmMemoryGrow(0, @intCast(delta)) >= 0;
}

export fn jsalloc(n: i32) i32 {
    if (!mem_init) {
        heap_start = (@as(usize, @intFromPtr(heap_base_sym)) + 15) & ~@as(usize, 15);
        bump = heap_start;
        mem_init = true;
    }
    if (n <= 0) return 0;
    const bytes: usize = @intCast(n);
    const aligned = (bytes + 15) & ~@as(usize, 15);
    if (!ensureBytes(aligned)) return 0;
    const p = bump;
    bump += aligned;
    return @intCast(p);
}

export fn jsreset() void {
    if (mem_init) bump = heap_start;
}

// Scratch capacity is reserved by the JS caller (scratchNeed*) before each call,
// so processing never grows memory after the JS views were created.
inline fn salloc(bytes: usize) usize {
    const aligned = (bytes + 15) & ~@as(usize, 15);
    const p = scratch;
    scratch += aligned;
    return p;
}

inline fn f32s(p: usize, n: usize) []f32 {
    return @as([*]f32, @ptrFromInt(p))[0..n];
}
inline fn f64s(p: usize, n: usize) []f64 {
    return @as([*]f64, @ptrFromInt(p))[0..n];
}
inline fn u8s(p: usize, n: usize) []u8 {
    return @as([*]u8, @ptrFromInt(p))[0..n];
}

export fn scratchNeedTerrain(size: i32) i32 {
    const t: usize = @intCast(size);
    const interior: usize = if (t > 4) (t - 4) * (t - 4) else 1;
    const bytes = 12 * t * t + 8 * interior + 64 * t + 16 + 4096;
    return @intCast(bytes);
}

export fn scratchNeedPhoto(size: i32, cells: i32) i32 {
    const t: usize = @intCast(size);
    const n: usize = @intCast(cells);
    // low + r + hc gain arrays, per-row l, per-column index/weight/edge
    // arrays, and the blend LUT.
    const bytes = 36 * n * n + 12 * n + 28 * t + 8192;
    return @intCast(bytes);
}

// ---- shared numeric helpers (exact JS semantics) ----

inline fn el(s: i32, t: i32) i32 {
    return if (s < 0) 0 else if (s >= t) t - 1 else s;
}

fn opMedian(s: []f64, t: usize) f64 {
    var e: usize = 1;
    while (e < t) : (e += 1) {
        const key = s[e];
        var i: isize = @as(isize, @intCast(e)) - 1;
        while (i >= 0 and s[@intCast(i)] > key) : (i -= 1) {
            s[@intCast(i + 1)] = s[@intCast(i)];
        }
        s[@intCast(i + 1)] = key;
    }
    return if (t & 1 == 1) s[t >> 1] else (s[(t >> 1) - 1] + s[t >> 1]) / 2.0;
}

fn tx2lon(s: f64, t: i32) f64 {
    const d: f64 = @floatFromInt(@as(i32, 1) << @as(u5, @intCast(t)));
    return (s / d) * 360.0 - 180.0;
}

fn ty2lat(s: f64, t: i32) f64 {
    const d: f64 = @floatFromInt(@as(i32, 1) << @as(u5, @intCast(t)));
    const e = std.math.pi - (2.0 * std.math.pi * s) / d;
    return std.math.atan(std.math.sinh(e)) / D2R;
}

fn absI(a: isize) isize {
    return if (a < 0) -a else a;
}

// ---- Terrarium decode + repair pipeline (src/terrain-dem.js) ----

fn ub(s: []f32, t: usize) void {
    var missing: usize = 0;
    for (s) |v| {
        if (v != v) missing += 1;
    }
    if (missing == 0) return;
    if (missing == s.len) {
        @memset(s, 0);
        return;
    }
    const cp = f32s(salloc(s.len * 4), s.len);
    var pass: usize = 0;
    while (missing > 0 and pass < 2 * t) : (pass += 1) {
        @memcpy(cp, s);
        var row: usize = 0;
        while (row < t) : (row += 1) {
            var col: usize = 0;
            while (col < t) : (col += 1) {
                const l = row * t + col;
                if (cp[l] == cp[l]) continue;
                var h: f64 = 0;
                var u: usize = 0;
                var fy: isize = -1;
                while (fy <= 1) : (fy += 1) {
                    var fx: isize = -1;
                    while (fx <= 1) : (fx += 1) {
                        const rr = @as(i32, @intCast(row)) + fy;
                        const cc = @as(i32, @intCast(col)) + fx;
                        if (rr < 0 or cc < 0 or rr >= @as(i32, @intCast(t)) or cc >= @as(i32, @intCast(t))) continue;
                        const v = cp[@as(usize, @intCast(rr)) * t + @as(usize, @intCast(cc))];
                        if (v == v) {
                            h += v;
                            u += 1;
                        }
                    }
                }
                if (u != 0) {
                    s[l] = @floatCast(h / @as(f64, @floatFromInt(u)));
                    missing -= 1;
                }
            }
        }
    }
    for (s) |*v| {
        if (v.* != v.*) v.* = 0;
    }
}

var Rl: [24]f64 = undefined;

fn db(s: []f32, t: usize, mpp: f64) void {
    const n = f32s(salloc(t * t * 4), t * t);
    @memcpy(n, s);
    const iv = 0.45 * mpp + 3.0;
    var l: usize = 0;
    while (l < t) : (l += 1) {
        var h: usize = 0;
        while (h < t) : (h += 1) {
            const u = l * t + h;
            const f: f64 = n[u];
            var dmax: f64 = -1e9;
            var pmin: f64 = 1e9;
            var v: usize = 0;
            var yy: isize = -1;
            while (yy <= 1) : (yy += 1) {
                var xx: isize = -1;
                while (xx <= 1) : (xx += 1) {
                    if (yy == 0 and xx == 0) continue;
                    const g: f64 = n[@as(usize, @intCast(el(@as(i32, @intCast(l)) + yy, @intCast(t)))) * t + @as(usize, @intCast(el(@as(i32, @intCast(h)) + xx, @intCast(t))))];
                    Rl[v] = g;
                    v += 1;
                    if (g > dmax) dmax = g;
                    if (g < pmin) pmin = g;
                }
            }
            if (f > dmax + iv or f < pmin - iv) {
                s[u] = @floatCast(opMedian(Rl[0..], 8));
            }
        }
    }
    if (mpp > 120.0) return;
    @memcpy(n, s);
    const a2 = 1.35 * mpp + 7.0;
    l = 0;
    while (l < t) : (l += 1) {
        var h: usize = 0;
        while (h < t) : (h += 1) {
            const u = l * t + h;
            const f: f64 = n[u];
            var dmax: f64 = -1e9;
            var pmin: f64 = 1e9;
            var v: usize = 0;
            var yy: isize = -2;
            while (yy <= 2) : (yy += 1) {
                var xx: isize = -2;
                while (xx <= 2) : (xx += 1) {
                    if (yy > -2 and yy < 2 and xx > -2 and xx < 2) continue;
                    const g: f64 = n[@as(usize, @intCast(el(@as(i32, @intCast(l)) + yy, @intCast(t)))) * t + @as(usize, @intCast(el(@as(i32, @intCast(h)) + xx, @intCast(t))))];
                    Rl[v] = g;
                    v += 1;
                    if (g > dmax) dmax = g;
                    if (g < pmin) pmin = g;
                }
            }
            if (f > dmax + a2 or f < pmin - a2) {
                s[u] = @floatCast(opMedian(Rl[0..], 16));
            }
        }
    }
}

fn fb(s: []f32, t: usize, e: usize) void {
    const n = f32s(salloc(t * t * 4), t * t);
    var iter: usize = 0;
    while (iter < e) : (iter += 1) {
        var r: usize = 0;
        while (r < t) : (r += 1) {
            var a: usize = 0;
            while (a < t) : (a += 1) {
                const l = r * t + a;
                const left: f64 = s[l - @as(usize, if (a > 0) 1 else 0)];
                const right: f64 = s[l + @as(usize, if (a < t - 1) 1 else 0)];
                n[l] = @floatCast((left + 2.0 * @as(f64, s[l]) + right) * 0.25);
            }
        }
        r = 0;
        while (r < t) : (r += 1) {
            var a: usize = 0;
            while (a < t) : (a += 1) {
                const l = r * t + a;
                const up: f64 = n[l - @as(usize, if (r > 0) t else 0)];
                const down: f64 = n[l + @as(usize, if (r < t - 1) t else 0)];
                s[l] = @floatCast((up + 2.0 * @as(f64, n[l]) + down) * 0.25);
            }
        }
    }
}

inline fn hAt(H: []f32, t: usize, axis: usize, a: usize, b: usize) f32 {
    return if (axis == 0) H[a * t + b] else H[b * t + a];
}
inline fn hSet(H: []f32, t: usize, axis: usize, a: usize, b: usize, v: f32) void {
    if (axis == 0) {
        H[a * t + b] = v;
    } else {
        H[b * t + a] = v;
    }
}

fn repairLines(H: []f32, t: usize, mpp: f64) void {
    const T = @max(30.0, 4.0 * mpp);
    var axis: usize = 0;
    while (axis < 2) : (axis += 1) {
        var w: usize = 1;
        while (w <= 3) : (w += 1) {
            const off: f64 = if (w > 1) 8.0 * T else T;
            var a: usize = 2;
            while (a + w < t - 1) : (a += 1) {
                const lo = a - 1;
                const hi = a + w;
                var start: isize = -1;
                var last: isize = -1;
                var b: usize = 0;
                while (b <= t) : (b += 1) {
                    var hit = false;
                    if (b < t) {
                        const L: f64 = hAt(H, t, axis, lo, b);
                        const R: f64 = hAt(H, t, axis, hi, b);
                        const sL: f64 = L - hAt(H, t, axis, lo - 1, b);
                        const sR: f64 = hAt(H, t, axis, hi + 1, b) - R;
                        const wf: f64 = @floatFromInt(w + 1);
                        if (@abs(sL - sR) <= T and @abs(R - L - 0.5 * wf * (sL + sR)) <= 2.0 * T) {
                            var i: usize = 0;
                            while (i < w and !hit) : (i += 1) {
                                const expected = L + (R - L) * @as(f64, @floatFromInt(i + 1)) / wf;
                                hit = @abs(@as(f64, hAt(H, t, axis, a + i, b)) - expected) > off;
                            }
                        }
                    }
                    if (hit) {
                        if (start < 0) start = @intCast(b);
                        last = @intCast(b);
                    }
                    if (start >= 0 and (b == t or (!hit and @as(isize, @intCast(b)) - last > MAX_GAP))) {
                        if (last - start + 1 >= MIN_RUN) {
                            var c: usize = @intCast(start);
                            while (c <= @as(usize, @intCast(last))) : (c += 1) {
                                const L: f64 = hAt(H, t, axis, lo, c);
                                const R: f64 = hAt(H, t, axis, hi, c);
                                var i: usize = 0;
                                while (i < w) : (i += 1) {
                                    hSet(H, t, axis, a + i, c, @floatCast(L + (R - L) * @as(f64, @floatFromInt(i + 1)) / @as(f64, @floatFromInt(w + 1))));
                                }
                            }
                            stat_lines += 1;
                        }
                        start = -1;
                    }
                }
            }
        }
    }
}

fn borderCheck(H: []f32, size: usize, jump: f64, relief: f64, eIdx: []u32, eVal: []f32, nE: *usize, x: usize, y: usize) void {
    var lo: f64 = std.math.inf(f64);
    var hi: f64 = -std.math.inf(f64);
    var sum: f64 = 0;
    var count: usize = 0;
    const xi: isize = @intCast(x);
    const yi: isize = @intCast(y);
    var j: isize = @max(0, yi - 2);
    const jEnd = @min(@as(isize, @intCast(size - 1)), yi + 2);
    while (j <= jEnd) : (j += 1) {
        var i: isize = @max(0, xi - 2);
        const iEnd = @min(@as(isize, @intCast(size - 1)), xi + 2);
        while (i <= iEnd) : (i += 1) {
            if (absI(i - xi) != 2 and absI(j - yi) != 2) continue;
            const h: f64 = H[@as(usize, @intCast(j)) * size + @as(usize, @intCast(i))];
            if (h < lo) lo = h;
            if (h > hi) hi = h;
            sum += h;
            count += 1;
        }
    }
    const at = y * size + x;
    const h: f64 = H[at];
    if (count >= 5 and hi - lo <= relief and (h > hi + jump or h < lo - jump)) {
        eIdx[nE.*] = @intCast(at);
        eVal[nE.*] = @floatCast(sum / @as(f64, @floatFromInt(count)));
        nE.* += 1;
    }
}

fn repairBorderSpikes(H: []f32, size: usize, mpp: f64) void {
    if (size < 5) return;
    const jump = @max(24.0, 3.2 * mpp);
    const relief = @max(8.0, 2.2 * mpp);
    const cap = 8 * size;
    const editP = salloc(cap * 8);
    const eIdx = @as([*]u32, @ptrFromInt(editP))[0..cap];
    const eVal = @as([*]f32, @ptrFromInt(editP + cap * 4))[0..cap];
    var nE: usize = 0;
    var i: usize = 0;
    while (i < size) : (i += 1) {
        borderCheck(H, size, jump, relief, eIdx, eVal, &nE, i, 0);
        borderCheck(H, size, jump, relief, eIdx, eVal, &nE, i, 1);
        borderCheck(H, size, jump, relief, eIdx, eVal, &nE, i, size - 2);
        borderCheck(H, size, jump, relief, eIdx, eVal, &nE, i, size - 1);
        if (i >= 2 and i < size - 2) {
            borderCheck(H, size, jump, relief, eIdx, eVal, &nE, 0, i);
            borderCheck(H, size, jump, relief, eIdx, eVal, &nE, 1, i);
            borderCheck(H, size, jump, relief, eIdx, eVal, &nE, size - 2, i);
            borderCheck(H, size, jump, relief, eIdx, eVal, &nE, size - 1, i);
        }
    }
    var k: usize = 0;
    while (k < nE) : (k += 1) H[eIdx[k]] = eVal[k];
    stat_border += @intCast(nE);
}

fn repairCompactSpikes(H: []f32, size: usize, mpp: f64) void {
    if (size < 5) return;
    const jump = @max(38.0, 4.5 * mpp);
    const relief = @max(12.0, 2.5 * mpp);
    const cap = (size - 4) * (size - 4);
    const editP = salloc(cap * 8);
    const eIdx = @as([*]u32, @ptrFromInt(editP))[0..cap];
    const eVal = @as([*]f32, @ptrFromInt(editP + cap * 4))[0..cap];
    var nE: usize = 0;
    var y: usize = 2;
    while (y < size - 2) : (y += 1) {
        var x: usize = 2;
        while (x < size - 2) : (x += 1) {
            const at = y * size + x;
            const h: f64 = H[at];
            if (@abs(h - @as(f64, H[at - 2])) <= jump or
                @abs(h - @as(f64, H[at + 2])) <= jump or
                @abs(h - @as(f64, H[at - 2 * size])) <= jump or
                @abs(h - @as(f64, H[at + 2 * size])) <= jump) continue;
            var lo: f64 = std.math.inf(f64);
            var hi: f64 = -std.math.inf(f64);
            var sum: f64 = 0;
            var j: isize = -2;
            while (j <= 2) : (j += 1) {
                var i: isize = -2;
                while (i <= 2) : (i += 1) {
                    if (@max(absI(j), absI(i)) != 2) continue;
                    const v: f64 = H[@as(usize, @intCast(@as(isize, @intCast(at)) + j * @as(isize, @intCast(size)) + i))];
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                    sum += v;
                }
            }
            if (hi - lo <= relief and (h > hi + jump or h < lo - jump)) {
                eIdx[nE] = @intCast(at);
                eVal[nE] = @floatCast(sum / 16.0);
                nE += 1;
            }
        }
    }
    var k: usize = 0;
    while (k < nE) : (k += 1) H[eIdx[k]] = eVal[k];
    stat_compact += @intCast(nE);

    // 3x3 outlier plateaus/needles on sloped terrain via a 7x7 outer-ring median.
    if (size >= 7 and mpp <= 90.0) {
        const jump3 = @max(55.0, 6.5 * mpp);
        var ring: [24]f64 = undefined;
        const cap3 = if (size > 6) (size - 6) * (size - 6) else 1;
        const edit3P = salloc(cap3 * 8);
        const e3Idx = @as([*]u32, @ptrFromInt(edit3P))[0..cap3];
        const e3Val = @as([*]f32, @ptrFromInt(edit3P + cap3 * 4))[0..cap3];
        var nE3: usize = 0;
        var y3: usize = 3;
        while (y3 < size - 3) : (y3 += 1) {
            var x3: usize = 3;
            while (x3 < size - 3) : (x3 += 1) {
                const at = y3 * size + x3;
                const h: f64 = H[at];
                if (@abs(h - @as(f64, H[at - 3])) <= jump3 or
                    @abs(h - @as(f64, H[at + 3])) <= jump3 or
                    @abs(h - @as(f64, H[at - 3 * size])) <= jump3 or
                    @abs(h - @as(f64, H[at + 3 * size])) <= jump3) continue;
                var lo: f64 = std.math.inf(f64);
                var hi: f64 = -std.math.inf(f64);
                var nn: usize = 0;
                var j: isize = -3;
                while (j <= 3) : (j += 1) {
                    var i: isize = -3;
                    while (i <= 3) : (i += 1) {
                        if (@max(absI(j), absI(i)) != 3) continue;
                        const v: f64 = H[@as(usize, @intCast(@as(isize, @intCast(at)) + j * @as(isize, @intCast(size)) + i))];
                        ring[nn] = v;
                        nn += 1;
                        if (v < lo) lo = v;
                        if (v > hi) hi = v;
                    }
                }
                if (h > hi + jump3 or h < lo - jump3) {
                    e3Idx[nE3] = @intCast(at);
                    e3Val[nE3] = @floatCast(opMedian(ring[0..], nn));
                    nE3 += 1;
                }
            }
        }
        var k3: usize = 0;
        while (k3 < nE3) : (k3 += 1) H[e3Idx[k3]] = e3Val[k3];
        stat_compact += @intCast(nE3);
    }
}

fn terrariumCore(data: []const u8, out: []f32, t: usize, z: i32, x: i32, y: i32) void {
    const topLat = ty2lat(@floatFromInt(y), z);
    const botLat = ty2lat(@floatFromInt(y + 1), z);
    const leftLon = tx2lon(@floatFromInt(x), z);
    const rightLon = tx2lon(@floatFromInt(x + 1), z);

    var hbN: usize = 0;
    var hbSel: [HB.len]usize = undefined;
    for (HB, 0..) |b, i| {
        if (b[0] < topLat and b[1] > botLat and b[2] < rightLon and b[3] > leftLon) {
            hbSel[hbN] = i;
            hbN += 1;
        }
    }

    const tf: f64 = @floatFromInt(t);
    const d = f64s(salloc(t * 8), t);
    const p = f64s(salloc(t * 8), t);
    var k: usize = 0;
    while (k < t) : (k += 1) {
        const half: f64 = (@as(f64, @floatFromInt(k)) + 0.5) / tf;
        d[k] = ty2lat(@as(f64, @floatFromInt(y)) + half, z);
        p[k] = tx2lon(@as(f64, @floatFromInt(x)) + half, z);
    }

    var minv: f64 = std.math.inf(f64);
    var maxv: f64 = -std.math.inf(f64);
    var idx: usize = 0;
    var g: usize = 0;
    var row: usize = 0;
    while (row < t) : (row += 1) {
        var col: usize = 0;
        while (col < t) : (col += 1) {
            var w = @as(f64, @floatFromInt(data[g])) * 256.0 + @as(f64, @floatFromInt(data[g + 1])) + @as(f64, @floatFromInt(data[g + 2])) / 256.0 - 32768.0;
            if (data[g + 3] < 250 or w < -12000.0 or w > 9000.0) {
                out[idx] = std.math.nan(f32);
                idx += 1;
                g += 4;
                continue;
            }
            if (w < 0) {
                var b: f64 = 0;
                var si: usize = 0;
                while (si < hbN) : (si += 1) {
                    const e = HB[hbSel[si]];
                    if (d[row] > e[0] and d[row] < e[1] and p[col] > e[2] and p[col] < e[3] and e[4] < b) {
                        b = e[4];
                    }
                }
                if (w < b) w = b;
            }
            out[idx] = @floatCast(w);
            if (w < minv) minv = w;
            if (w > maxv) maxv = w;
            idx += 1;
            g += 4;
        }
    }

    // Constant tiles (including most of the ocean) need no repair, sorting or blur.
    if (minv == maxv or minv == std.math.inf(f64)) {
        const fill: f32 = if (minv == std.math.inf(f64)) 0 else @floatCast(minv);
        @memset(out, fill);
        return;
    }
    ub(out, t);
    const mpp = (40075016.686 * std.math.cos(ty2lat(@as(f64, @floatFromInt(y)) + 0.5, z) * D2R)) / (tf * @as(f64, @floatFromInt(@as(i32, 1) << @as(u5, @intCast(z)))));
    repairLines(out, t, mpp);
    repairBorderSpikes(out, t, mpp);
    repairCompactSpikes(out, t, mpp);
    db(out, t, mpp);
    const iters: usize = if (mpp < 25.0) 2 else if (mpp < 90.0) 1 else 0;
    fb(out, t, iters);
}

export fn terrainDecode(dataPtr: i32, hPtr: i32, scratchPtr: i32, dataLen: i32, size: i32, zoom: i32, tx: i32, ty: i32) i32 {
    const t: usize = @intCast(size);
    if (t == 0 or zoom < 0 or zoom > 30) return 0;
    if (@as(usize, @intCast(dataLen)) != t * t * 4) return 0;
    const data = u8s(@as(usize, @intCast(dataPtr)), @as(usize, @intCast(dataLen)));
    const heights = f32s(@as(usize, @intCast(hPtr)), t * t);
    scratch = @intCast(scratchPtr);
    terrariumCore(data, heights, t, zoom, tx, ty);
    return 1;
}

// ---- photo balance (src/terrain-worker.js balancePhoto) ----

fn l0(s: []const u8, t: usize, e: usize, out: []f32) void {
    const i_f: f64 = @as(f64, @floatFromInt(t)) / @as(f64, @floatFromInt(e));
    const i_int: i32 = @intFromFloat(i_f);
    const step: f64 = @floatFromInt(@max(1, i_int >> 3));
    var a: usize = 0;
    while (a < e) : (a += 1) {
        var l: usize = 0;
        while (l < e) : (l += 1) {
            var h: f64 = 0;
            var u: f64 = 0;
            var f: f64 = 0;
            var d: f64 = 0;
            var v: f64 = @as(f64, @floatFromInt(a)) * i_f;
            const v_end: f64 = @as(f64, @floatFromInt(a + 1)) * i_f;
            while (v < v_end) : (v += step) {
                var y: f64 = @as(f64, @floatFromInt(l)) * i_f;
                const y_end: f64 = @as(f64, @floatFromInt(l + 1)) * i_f;
                while (y < y_end) : (y += step) {
                    const x = (@as(usize, @intFromFloat(v)) * t + @as(usize, @intFromFloat(y))) * 4;
                    h += @as(f64, @floatFromInt(s[x]));
                    u += @as(f64, @floatFromInt(s[x + 1]));
                    f += @as(f64, @floatFromInt(s[x + 2]));
                    d += 1.0;
                }
            }
            const p = (a * e + l) * 3;
            out[p] = @floatCast(h / d);
            out[p + 1] = @floatCast(u / d);
            out[p + 2] = @floatCast(f / d);
        }
    }
}

// Round-to-nearest-even via the 1.5*2^52 magic add; input is a finite value
// in [0, 255) here, so this matches Uint8ClampedArray assignment exactly.
fn clampRoundU8(x: f64) u8 {
    // y = x + 1.5*2^52 lands in [2^52, 2^53) with ulp 1; its mantissa holds
    // round-half-to-even(x) + 2^51.
    const bits: u64 = @bitCast(x + 6755399441055744.0);
    const ir: i64 = @as(i64, @intCast(bits & 0xFFFFFFFFFFFFF)) - 2251799813685248;
    return if (ir > 255) 255 else @intCast(@max(0, ir));
}


fn photoBalanceCore(px: []u8, t: usize, ref: []const f32, n: usize) void {
    const cells3 = n * n * 3;
    const low = f32s(salloc(cells3 * 4), cells3);
    l0(px, t, n, low);
    const r = f32s(salloc(cells3 * 4), cells3);
    var h0: usize = 0;
    while (h0 < cells3) : (h0 += 3) {
        const lumaRef = @as(f64, ref[h0]) * 0.2126 + @as(f64, ref[h0 + 1]) * 0.7152 + @as(f64, ref[h0 + 2]) * 0.0722;
        const lumaLow = @as(f64, low[h0]) * 0.2126 + @as(f64, low[h0 + 1]) * 0.7152 + @as(f64, low[h0 + 2]) * 0.0722;
        const lum = @max(0.78, @min(1.20, (lumaRef + 24.0) / (lumaLow + 24.0)));
        var c: usize = 0;
        while (c < 3) : (c += 1) {
            const raw = (@as(f64, ref[h0 + c]) + 24.0) / (@as(f64, low[h0 + c]) + 24.0);
            r[h0 + c] = @floatCast(lum * @max(0.94, @min(1.06, raw / lum)));
        }
    }
    if (n > 2) {
        const hc = f32s(salloc(cells3 * 4), cells3);
        @memcpy(hc, r);
        var uu: usize = 0;
        while (uu < n) : (uu += 1) {
            var ff: usize = 0;
            while (ff < n) : (ff += 1) {
                var d: usize = 0;
                while (d < 3) : (d += 1) {
                    var p: f64 = 0;
                    var v: f64 = 0;
                    var y: isize = -1;
                    while (y <= 1) : (y += 1) {
                        var x: isize = -1;
                        while (x <= 1) : (x += 1) {
                            const g = @as(isize, @intCast(uu)) + y;
                            const w = @as(isize, @intCast(ff)) + x;
                            if (g < 0 or w < 0 or g >= @as(isize, @intCast(n)) or w >= @as(isize, @intCast(n))) continue;
                            p += @as(f64, hc[@as(usize, @intCast(g)) * n * 3 + @as(usize, @intCast(w)) * 3 + d]);
                            v += 1;
                        }
                    }
                    r[(uu * n + ff) * 3 + d] = @floatCast(p / v);
                }
            }
        }
    }
    const a: f64 = @as(f64, @floatFromInt(t)) / @as(f64, @floatFromInt(n));
    const l = f32s(salloc(n * 3 * 4), n * 3);
    const nf: f64 = @floatFromInt(n);
    // Column-dependent work (cell indices, weights, edge falloff) is identical
    // for every row: precompute it once so the per-pixel loop stays tight.
    const colArr = salloc(t * 20);
    const x3c = @as([*]u32, @ptrFromInt(colArr))[0..t];
    const g3c = @as([*]u32, @ptrFromInt(colArr + t * 4))[0..t];
    const wgtc = @as([*]f64, @ptrFromInt(colArr + t * 8))[0..t];
    const edgec = @as([*]u32, @ptrFromInt(colArr + t * 16))[0..t];
    var vv0: usize = 0;
    while (vv0 < t) : (vv0 += 1) {
        const y = @min(nf - 1.0, @max(0.0, (@as(f64, @floatFromInt(vv0)) + 0.5) / a - 0.5));
        const x = @floor(y);
        const g = @min(nf - 1.0, x + 1.0);
        x3c[vv0] = @intCast(@as(usize, @intFromFloat(x)) * 3);
        g3c[vv0] = @intCast(@as(usize, @intFromFloat(g)) * 3);
        wgtc[vv0] = y - x;
        edgec[vv0] = @intCast(@min(vv0, t - 1 - vv0));
    }
    // blend depends only on the integer edge distance: LUT it once (the entry
    // math is identical to the JS expression, so results stay bit-exact).
    const lutN = t / 2 + 2;
    const blendLUT = f64s(salloc(lutN * 8), lutN);
    const denom: f64 = @as(f64, @floatFromInt(t)) * 0.24;
    var e0: usize = 0;
    while (e0 < lutN) : (e0 += 1) {
        const edge: f64 = @floatFromInt(e0);
        blendLUT[e0] = 0.16 + 0.62 * @max(0.0, 1.0 - edge / denom);
    }
    var hh: usize = 0;
    while (hh < t) : (hh += 1) {
        const u = @min(nf - 1.0, @max(0.0, (@as(f64, @floatFromInt(hh)) + 0.5) / a - 0.5));
        const f = @floor(u);
        const d = @min(nf - 1.0, f + 1.0);
        const p = u - f;
        var v: usize = 0;
        while (v < n * 3) : (v += 1) {
            l[v] = @floatCast(@as(f64, r[@as(usize, @intFromFloat(f)) * n * 3 + v]) * (1.0 - p) + @as(f64, r[@as(usize, @intFromFloat(d)) * n * 3 + v]) * p);
        }
        const edgeRow: u32 = @intCast(@min(hh, t - 1 - hh));
        var vv: usize = 0;
        var pix: usize = hh * t * 4;
        while (vv < t) : (vv += 1) {
            const blend = blendLUT[@min(edgeRow, edgec[vv])];
            const w = wgtc[vv];
            const x3 = x3c[vv];
            const g3 = g3c[vv];
            const w1 = 1.0 - w;
            inline for (0..3) |b| {
                const gain = @as(f64, l[x3 + b]) * w1 + @as(f64, l[g3 + b]) * w;
                const mult = 1.0 + (gain - 1.0) * blend;
                const x0: f64 = @as(f64, @floatFromInt(px[pix + b])) * mult;
                px[pix + b] = if (x0 >= 255.0) 255 else clampRoundU8(x0);
            }
            pix += 4;
        }
    }
}

export fn photoBalance(pxPtr: i32, refPtr: i32, scratchPtr: i32, size: i32, cells: i32) i32 {
    const t: usize = @intCast(size);
    const n: usize = @intCast(cells);
    if (t == 0 or n == 0) return 0;
    const px = u8s(@as(usize, @intCast(pxPtr)), t * t * 4);
    const ref = f32s(@as(usize, @intCast(refPtr)), n * n * 3);
    scratch = @intCast(scratchPtr);
    photoBalanceCore(px, t, ref, n);
    return 1;
}




// ---- grid mesh builder (src/terrain-worker.js terrainBuildMeshJS) ----
//
// Vertex positions, smooth central-difference normals, UVs and a skirt ring,
// mirrored 1:1 by the JS reference: f64 intermediates, f32 storage, identical
// loop order so both paths stay in parity.
//
// Layout: grid vertices row-major (x = col*spacing, y = height, z = row*spacing),
// then 4 skirt edges (top -z, bottom +z, left -x, right +x) of `size` vertices
// lowered by skirtDepth. Indices: two CCW triangles per grid quad plus two per
// skirt segment, all u32; skirt windings face the outward normal (checked by
// cross products in the terrain parity test).

fn clampi(s: i32, t: i32) i32 {
    return if (s < 0) 0 else if (s >= t) t - 1 else s;
}

export fn terrainBuildMesh(hPtr: i32, size: i32, spacing: f32, skirt: i32, skirtDepth: f32,
    posPtr: i32, norPtr: i32, uvPtr: i32, idxPtr: i32) i32 {
    if (size < 2) return 0;
    const t: usize = @intCast(size);
    const h = f32s(@intCast(hPtr), t * t);
    const skirt_on = skirt != 0;
    const grid_v = t * t;
    const verts: usize = grid_v + (if (skirt_on) @as(usize, 4) * t else 0);
    const pos = f32s(@intCast(posPtr), verts * 3);
    const nor = f32s(@intCast(norPtr), verts * 3);
    const uv = f32s(@intCast(uvPtr), verts * 2);
    const idx_count: usize = (t - 1) * (t - 1) * 6 + (if (skirt_on) @as(usize, 4) * (t - 1) * 6 else 0);
    const idx = @as([*]u32, @ptrFromInt(@as(usize, @intCast(idxPtr))))[0..idx_count];

    const sp: f64 = spacing;
    const sd: f64 = skirtDepth;

    var row: usize = 0;
    while (row < t) : (row += 1) {
        var col: usize = 0;
        while (col < t) : (col += 1) {
            const v = row * t + col;
            pos[v * 3] = @floatCast(@as(f64, @floatFromInt(col)) * sp);
            pos[v * 3 + 1] = h[v];
            pos[v * 3 + 2] = @floatCast(@as(f64, @floatFromInt(row)) * sp);
            const hl: f64 = h[row * t + @as(usize, @intCast(clampi(@as(i32, @intCast(col)) - 1, size)))];
            const hr: f64 = h[row * t + @as(usize, @intCast(clampi(@as(i32, @intCast(col)) + 1, size)))];
            const hb: f64 = h[@as(usize, @intCast(clampi(@as(i32, @intCast(row)) - 1, size))) * t + col];
            const hf: f64 = h[@as(usize, @intCast(clampi(@as(i32, @intCast(row)) + 1, size))) * t + col];
            const dhdx = (hr - hl) / (2.0 * sp);
            const dhdz = (hf - hb) / (2.0 * sp);
            const len = @sqrt(dhdx * dhdx + 1.0 + dhdz * dhdz);
            nor[v * 3] = @floatCast(-dhdx / len);
            nor[v * 3 + 1] = @floatCast(1.0 / len);
            nor[v * 3 + 2] = @floatCast(-dhdz / len);
            uv[v * 2] = @floatCast(@as(f64, @floatFromInt(col)) / @as(f64, @floatFromInt(size - 1)));
            uv[v * 2 + 1] = @floatCast(@as(f64, @floatFromInt(row)) / @as(f64, @floatFromInt(size - 1)));
        }
    }

    var w: usize = 0;
    // grid quads: two CCW triangles each
    var r2: usize = 0;
    while (r2 < t - 1) : (r2 += 1) {
        var c2: usize = 0;
        while (c2 < t - 1) : (c2 += 1) {
            const a = r2 * t + c2;
            const b = a + 1;
            const cu = a + t;
            const d = cu + 1;
            idx[w] = @intCast(a);
            idx[w + 1] = @intCast(cu);
            idx[w + 2] = @intCast(d);
            idx[w + 3] = @intCast(a);
            idx[w + 4] = @intCast(d);
            idx[w + 5] = @intCast(b);
            w += 6;
        }
    }

    if (skirt_on) {
        const outward = [4][3]f64{
            .{ 0.0, 0.0, -1.0 }, // top row, outward -z
            .{ 0.0, 0.0, 1.0 },  // bottom row, outward +z
            .{ -1.0, 0.0, 0.0 }, // left column, outward -x
            .{ 1.0, 0.0, 0.0 },  // right column, outward +x
        };
        // duplicate one lowered vertex per edge vertex, with the outward normal
        var e: usize = 0;
        while (e < 4) : (e += 1) {
            var k: usize = 0;
            while (k < t) : (k += 1) {
                const g: usize = switch (e) {
                    0 => k,
                    1 => (t - 1) * t + k,
                    2 => k * t,
                    else => k * t + (t - 1),
                };
                const s = grid_v + e * t + k;
                pos[s * 3] = pos[g * 3];
                pos[s * 3 + 1] = @floatCast(@as(f64, pos[g * 3 + 1]) - sd);
                pos[s * 3 + 2] = pos[g * 3 + 2];
                nor[s * 3] = @floatCast(outward[e][0]);
                nor[s * 3 + 1] = @floatCast(outward[e][1]);
                nor[s * 3 + 2] = @floatCast(outward[e][2]);
                uv[s * 2] = uv[g * 2];
                uv[s * 2 + 1] = uv[g * 2 + 1];
            }
        }
        // two triangles per edge segment, wound to face outward
        w = skirtTris(idx, w, t, grid_v);
    }
    return 1;
}

fn skirtTris(idx: []u32, wIn: usize, t: usize, grid_v: usize) usize {
    var w = wIn;
    var k: usize = 0;
    while (k < t - 1) : (k += 1) {
        // top row (outward -z)
        {
            const a = k;
            const b = a + 1;
            const s0 = grid_v + k;
            const s1 = s0 + 1;
            idx[w] = @intCast(s1); idx[w + 1] = @intCast(s0); idx[w + 2] = @intCast(a);
            idx[w + 3] = @intCast(s1); idx[w + 4] = @intCast(a); idx[w + 5] = @intCast(b);
            w += 6;
        }
        // bottom row (outward +z)
        {
            const a = (t - 1) * t + k;
            const b = a + 1;
            const s0 = grid_v + t + k;
            const s1 = s0 + 1;
            idx[w] = @intCast(s0); idx[w + 1] = @intCast(s1); idx[w + 2] = @intCast(a);
            idx[w + 3] = @intCast(b); idx[w + 4] = @intCast(a); idx[w + 5] = @intCast(s0);
            w += 6;
        }
        // left column (outward -x)
        {
            const a = k * t;
            const b = a + t;
            const s0 = grid_v + 2 * t + k;
            const s1 = s0 + 1;
            idx[w] = @intCast(a); idx[w + 1] = @intCast(s0); idx[w + 2] = @intCast(s1);
            idx[w + 3] = @intCast(a); idx[w + 4] = @intCast(s1); idx[w + 5] = @intCast(b);
            w += 6;
        }
        // right column (outward +x)
        {
            const a = k * t + (t - 1);
            const b = a + t;
            const s0 = grid_v + 3 * t + k;
            const s1 = s0 + 1;
            idx[w] = @intCast(a); idx[w + 1] = @intCast(s1); idx[w + 2] = @intCast(s0);
            idx[w + 3] = @intCast(a); idx[w + 4] = @intCast(b); idx[w + 5] = @intCast(s1);
            w += 6;
        }
    }
    return w;
}
