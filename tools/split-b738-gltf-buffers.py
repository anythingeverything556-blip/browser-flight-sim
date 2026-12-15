#!/usr/bin/env python3
"""Repack prepared glTF buffer views into <=20 MiB files for static hosting.

The output is a separate directory. Large interleaved views are split only at
4-byte-aligned points between accessors, with all references rewritten. Texture
files are copied unchanged. Never runs, downloads, or overwrites source assets.
"""
import json
import shutil
import sys
from pathlib import Path

LIMIT = 20 * 1024 * 1024
SIZES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
COUNTS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT2': 4, 'MAT3': 9, 'MAT4': 16}


def split(source, output):
    source = source.resolve(strict=True)
    output = output.absolute()
    if output.exists():
        raise FileExistsError(output)
    if output.resolve().is_relative_to(source.parent):
        raise ValueError('Output must not be inside the source directory')
    data = json.loads(source.read_text())
    buffers = []
    for b in data['buffers']:
        name = b['uri']
        if Path(name).name != name:
            raise ValueError('Buffers must be local files')
        content = (source.parent / name).read_bytes()
        if len(content) < b['byteLength']:
            raise ValueError('Truncated buffer')
        buffers.append(content)
    views = data['bufferViews']
    original_count = len(views)
    refs = [[] for _ in views]
    for a in data.get('accessors', []):
        if 'sparse' in a:
            raise ValueError('Sparse accessors are not supported')
        if 'bufferView' in a:
            refs[a['bufferView']].append(a)
    new_buffers = [bytearray()]
    for view_index in range(original_count):
        view = views[view_index]
        length = view['byteLength']
        start = view.get('byteOffset', 0)
        content = buffers[view['buffer']][start:start + length]
        if len(content) != length:
            raise ValueError('Buffer view is truncated')
        intervals = []
        for a in refs[view_index]:
            offset = a.get('byteOffset', 0)
            element = SIZES[a['componentType']] * COUNTS[a['type']]
            end = offset + (a['count'] - 1) * view.get('byteStride', element) + element
            if offset < 0 or end > length:
                raise ValueError('Accessor exceeds its view')
            intervals.append((offset, end, a))
        if length > LIMIT and not intervals:
            raise ValueError('Cannot split an unreferenced large view')
        splits, cursor = [], 0
        while cursor < length:
            cut = min(length, cursor + LIMIT)
            if cut < length:
                cut -= cut % 4
                while True:
                    crosses = [lo for lo, hi, _ in intervals if lo < cut < hi]
                    if not crosses:
                        break
                    cut = min(crosses) // 4 * 4
                if cut <= cursor:
                    raise ValueError('An accessor exceeds the maximum file size')
            splits.append((cursor, cut))
            cursor = cut
        for part, (lo, hi) in enumerate(splits):
            if len(new_buffers[-1]) + (hi - lo) + 3 > LIMIT:
                new_buffers.append(bytearray())
            buf = new_buffers[-1]
            buf.extend(b'\0' * (-len(buf) % 4))
            offset = len(buf)
            buf.extend(content[lo:hi])
            new = dict(view, buffer=len(new_buffers)-1, byteOffset=offset, byteLength=hi-lo)
            if part == 0:
                views[view_index] = new
                target = view_index
            else:
                target = len(views)
                views.append(new)
            for a_lo, a_hi, accessor in intervals:
                if lo <= a_lo and a_hi <= hi:
                    accessor['bufferView'] = target
                    accessor['byteOffset'] = a_lo - lo
    data['buffers'] = [{'uri': f'cockpit-buffer-{i:02d}.bin', 'byteLength': len(b)} for i, b in enumerate(new_buffers)]
    output.mkdir(parents=True)
    try:
        for i, b in enumerate(new_buffers):
            (output / f'cockpit-buffer-{i:02d}.bin').write_bytes(b)
        (output / source.name).write_text(json.dumps(data, separators=(',', ':')))
        if (source.parent / 'textures').exists():
            shutil.copytree(source.parent / 'textures', output / 'textures')
    except Exception:
        shutil.rmtree(output)
        raise
    return len(new_buffers), sum(map(len, new_buffers))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: split-b738-gltf-buffers.py INPUT.gltf NEW_OUTPUT_DIR')
    count, size = split(Path(sys.argv[1]), Path(sys.argv[2]))
    print(f'Prepared {count} buffers, {size} bytes')
