"""Restore bundled cockpit image data at source mip size, without JPEG conversion.
Usage: python tools/restore-f18c-cockpit-textures.py PATH_TO_TEXTURE_COMMON
Requires Pillow with DDS support. Geometry, bind poses and animation bytes are retained.
"""
import io
import json
import math
import struct
import sys
from pathlib import Path
from PIL import Image, ImageOps


def build(glb, source):
    raw = glb.read_bytes()
    length = struct.unpack_from('<I', raw, 12)[0]
    model = json.loads(raw[20:20 + length])
    binary = bytearray(raw[28 + length:])
    files = {p.name.casefold(): p for p in source.iterdir() if p.suffix.lower() == '.dds'}
    # Preserve the index and order of images, textures, and every buffer view.
    # Existing image data is removed in a repack, not accumulated on reruns.
    images = {im['bufferView']: im for im in model['images']}
    source_sizes = set()
    out = bytearray()
    for i, view in enumerate(model['bufferViews']):
        start = view.get('byteOffset', 0)
        data = binary[start:start + view['byteLength']]
        if i in images:
            image = images[i]
            path = files[image['name'].casefold() + '.dds']
            with Image.open(path) as dds:
                source_sizes.add(dds.size)
                if '_NORMAL.' in path.name.upper():
                    r, g, b = dds.convert('RGB').split()
                    g = ImageOps.invert(g)  # original DirectX to glTF tangent convention
                    with path.open('rb') as source_dds:
                        is_bc5 = source_dds.read(88)[84:88] in (b'BC5S', b'BC5U', b'ATI2')
                    if is_bc5:
                        square = [((x - 127.5) / 127.5) ** 2 for x in range(256)]
                        lut = [bytes(int(127.5 + 127.5 * math.sqrt(max(0, 1-x-y))) for y in square) for x in square]
                        b = Image.frombytes('L', r.size, bytes(lut[x][y] for x, y in zip(r.tobytes(), g.tobytes())))
                    pixels = Image.merge('RGB', (r, g, b))
                else:
                    pixels = dds.convert('RGBA' if 'A' in dds.getbands() and dds.getchannel('A').getextrema()[0] < 255 else 'RGB')
                png = io.BytesIO()
                pixels.save(png, 'PNG', compress_level=7)
                data = png.getvalue()
            image['mimeType'] = 'image/png'
        view.update(byteOffset=len(out), byteLength=len(data))
        out.extend(data)
        out.extend(b'\x00' * (-len(out) % 4))
    model['buffers'][0]['byteLength'] = len(out)
    js = json.dumps(model, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    result = struct.pack('<4sIIII', b'glTF', 2, 28 + len(js) + len(out), len(js), 0x4e4f534a) + js + struct.pack('<II', len(out), 0x004e4942) + out
    glb.write_bytes(result)
    print(f'{len(images)} lossless source maps, sizes {sorted(source_sizes)}, GLB {len(result):,} bytes')


if __name__ == '__main__':
    build(Path(__file__).resolve().parents[1] / 'public/models/f18c/f18c-cockpit.glb', Path(sys.argv[1]))
