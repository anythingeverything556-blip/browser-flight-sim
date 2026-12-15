#!/usr/bin/env python3
"""Prepare a privately supplied MSFS 737 exterior for browser experiments.

Requires Pillow with DDS support. This is not an MSFS behavior, material, or
Wwise emulator. Only run it when you have permission to use the source assets.
The output directory must not already exist; the source is never modified.
"""
import argparse
import json
import math
import re
import shutil
import struct
import tempfile
from pathlib import Path

try:
    from PIL import Image, ImageChops, ImageDraw, ImageFilter
except ImportError as exc:
    raise SystemExit('Install Pillow with DDS support before running this tool.') from exc

MODEL = 'PMDG_738NG3_BW_LOD0.gltf'
TEXTURE_DIRS = ('texture.PMDGBW', 'texture.800', 'texture.common')


def basename(uri):
    if not isinstance(uri, str) or not uri or '/' in uri or '\\' in uri or uri in ('.', '..') or ':' in uri:
        raise ValueError(f'Unsupported asset URI: {uri!r}')
    return uri


def neutralize_house_paint(image, *, engine_sheet=False):
    """Experimental blue-to-grey paint transform, retaining alpha and detail.

    It is not a guarantee of trademark removal; inspect every generated livery
    in a working renderer before release. No source texture is changed.
    """
    image = image.convert('RGBA')
    r, g, b, alpha = image.split()
    blue_over_red = ImageChops.subtract(b, r).point(lambda v: 255 if v > 13 else 0)
    blue_over_green = ImageChops.subtract(b, g).point(lambda v: 255 if v > 6 else 0)
    mask = ImageChops.multiply(blue_over_red, blue_over_green).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(0.7))
    neutral = Image.composite(Image.new('RGB', image.size, (198, 198, 198)), image.convert('RGB'), mask)
    if engine_sheet:
        # The engine sheet also has a pale PMDG wordmark over neutral paint;
        # unlike the blue marks it cannot be removed by a hue mask alone.
        w, h = neutral.size
        ImageDraw.Draw(neutral).rectangle((int(w * .45), int(h * .82), int(w * .70), int(h * .90)), fill=(198, 198, 198))
    neutral.putalpha(alpha)
    return neutral


def strip_passenger_interior(gltf):
    """Remove the source exterior model's passenger compartment, not its skin.

    Keep the cockpit (a separate model), outer windows, doors, animation nodes,
    and any mesh or texture still used by the airframe. Source files are untouched.
    """
    nodes = gltf.get('nodes', [])
    roots = {'ngx_firstclass', 'ngx_economy'}
    interiors = {'overhead_compartments', 'window shades', 'cabin_floor',
                 'Object312', 'Object325', 'Object328', 'Object329', 'faseat'}
    remove = set()
    stack = [i for i, n in enumerate(nodes) if n.get('name') in roots]
    while stack:
        i = stack.pop()
        if i in remove:
            continue
        remove.add(i)
        stack.extend(nodes[i].get('children', []))
    remove.update(i for i, n in enumerate(nodes)
                  if n.get('name') in interiors or re.fullmatch(r'(?:Econ_Seat|PE_seat)\d*', n.get('name', ''), re.IGNORECASE))
    removed = sum('mesh' in nodes[i] for i in remove)
    for i in remove:
        nodes[i].pop('mesh', None)
    used = sorted({n['mesh'] for n in nodes if 'mesh' in n})
    remap = {old: new for new, old in enumerate(used)}
    gltf['meshes'] = [gltf['meshes'][i] for i in used]
    for node in nodes:
        if 'mesh' in node:
            node['mesh'] = remap[node['mesh']]
    used = sorted({p['material'] for mesh in gltf['meshes'] for p in mesh['primitives'] if 'material' in p})
    remap = {old: new for new, old in enumerate(used)}
    gltf['materials'] = [gltf['materials'][i] for i in used]
    for mesh in gltf['meshes']:
        for primitive in mesh['primitives']:
            if 'material' in primitive:
                primitive['material'] = remap[primitive['material']]

    texture_refs = []
    def visit(obj):
        if isinstance(obj, dict):
            for key, value in obj.items():
                if 'texture' in key.lower() and isinstance(value, dict) and isinstance(value.get('index'), int):
                    texture_refs.append(value)
                visit(value)
        elif isinstance(obj, list):
            for value in obj:
                visit(value)
    visit(gltf['materials'])
    used = sorted({ref['index'] for ref in texture_refs})
    remap = {old: new for new, old in enumerate(used)}
    gltf['textures'] = [gltf['textures'][i] for i in used]
    for ref in texture_refs:
        ref['index'] = remap[ref['index']]
    image_refs = []
    for texture in gltf['textures']:
        if 'source' in texture:
            image_refs.append(texture)
        dds = texture.get('extensions', {}).get('MSFT_texture_dds')
        if dds is not None:
            image_refs.append(dds)
    used = sorted({ref['source'] for ref in image_refs})
    remap = {old: new for new, old in enumerate(used)}
    gltf['images'] = [gltf['images'][i] for i in used]
    for ref in image_refs:
        ref['source'] = remap[ref['source']]
    return removed


def decode_optimized_attributes(gltf, source_dir, stage):
    """Convert observed ASOBO optimized UV/colour/normal vertex encodings.

    Appends decoded attributes to a new buffer; source binary and animations
    remain untouched. Other MSFS material/behavior extensions are not emulated.
    """
    if 'ASOBO_asset_optimized' not in gltf.get('asset', {}).get('extensions', {}):
        return 0
    buffers = [(source_dir / basename(b['uri'])).read_bytes() for b in gltf.get('buffers', [])]
    new_data = bytearray()
    changed = set()
    for mesh in gltf.get('meshes', []):
        for primitive in mesh.get('primitives', []):
            meta = primitive.get('extras', {}).get('ASOBO_primitive', {})
            if meta and 'indices' in primitive and 'PrimitiveCount' in meta:
                original = gltf['accessors'][primitive['indices']]
                start = meta.get('StartIndex', 0)
                count = meta['PrimitiveCount'] * 3
                if meta.get('BaseVertexIndex', 0) != 0:
                    raise ValueError('Optimized index base vertex is not supported')
                if not isinstance(start, int) or not isinstance(count, int) or start < 0 or count < 0 or start + count > original['count']:
                    raise ValueError('Invalid optimized primitive index range')
                if start or count != original['count']:
                    size = {5121: 1, 5123: 2, 5125: 4}.get(original['componentType'])
                    if size is None or original.get('type') != 'SCALAR':
                        raise ValueError('Unsupported optimized index component type')
                    sliced = dict(original)
                    sliced.update(byteOffset=original.get('byteOffset', 0) + start * size, count=count)
                    sliced.pop('min', None)
                    sliced.pop('max', None)
                    gltf['accessors'].append(sliced)
                    primitive['indices'] = len(gltf['accessors']) - 1
            for semantic, idx in primitive.get('attributes', {}).items():
                if idx in changed or semantic not in ('TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0', 'NORMAL', 'TANGENT'):
                    continue
                acc = gltf['accessors'][idx]
                view = gltf['bufferViews'][acc['bufferView']]
                source = buffers[view['buffer']]
                count = acc['count']
                stride = view.get('byteStride')
                start = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
                if not isinstance(stride, int) or stride <= 0 or start < 0 or count < 0:
                    raise ValueError(f'Invalid optimized attribute layout: {semantic}')
                # In optimized MSFS vertices UVs and the ND colour are binary16,
                # despite their nominal glTF integer component types.
                half = ((semantic.startswith('TEXCOORD_') and acc['componentType'] == 5122 and acc['type'] == 'VEC2') or
                        (semantic == 'COLOR_0' and acc['componentType'] == 5123 and acc['type'] == 'VEC4'))
                if half:
                    n = 2 if semantic.startswith('TEXCOORD_') else 4
                    if count and start + (count - 1) * stride + n * 2 > len(source):
                        raise ValueError(f'Attribute extends beyond buffer: {semantic}')
                    while len(new_data) % 4:
                        new_data.append(0)
                    offset = len(new_data)
                    for i in range(count):
                        values = struct.unpack_from('<' + 'e' * n, source, start + i * stride)
                        if not all(math.isfinite(v) for v in values):
                            raise ValueError(f'Invalid half-float attribute: {semantic}')
                        new_data.extend(struct.pack('<' + 'f' * n, *values))
                    gltf['bufferViews'].append({'buffer': len(buffers), 'byteOffset': offset, 'byteLength': count * n * 4, 'target': 34962})
                    acc.update(bufferView=len(gltf['bufferViews']) - 1, byteOffset=0, componentType=5126)
                    acc.pop('normalized', None)
                elif semantic == 'COLOR_0' and acc['componentType'] == 5120 and acc['type'] == 'VEC4':
                    # Four bytes are unsigned RGBA (signed declaration is MSFS-specific).
                    acc.update(componentType=5121, normalized=True)
                elif semantic == 'TANGENT' and acc['componentType'] == 5120 and acc['type'] == 'VEC4':
                    acc['normalized'] = True
                elif semantic == 'NORMAL' and acc['componentType'] == 5120 and acc['type'] == 'VEC4':
                    if count and start + (count - 1) * stride + 4 > len(source):
                        raise ValueError('Normal attribute extends beyond buffer')
                    while len(new_data) % 4:
                        new_data.append(0)
                    offset = len(new_data)
                    for i in range(count):
                        new_data.extend(source[start + i * stride:start + i * stride + 3] + b'\0')
                    gltf['bufferViews'].append({'buffer': len(buffers), 'byteOffset': offset, 'byteLength': count * 4, 'byteStride': 4, 'target': 34962})
                    acc.update(bufferView=len(gltf['bufferViews']) - 1, byteOffset=0, type='VEC3', normalized=True)
                else:
                    raise ValueError(f'Unsupported optimized attribute: {semantic} {acc.get("componentType")} {acc.get("type")}')
                changed.add(idx)
    if new_data:
        filename = 'ASOBO_decoded_attributes.bin'
        if any(b.get('uri') == filename for b in gltf['buffers']):
            raise ValueError('Decoded buffer filename already exists')
        (stage / filename).write_bytes(new_data)
        gltf['buffers'].append({'uri': filename, 'byteLength': len(new_data)})
    return len(changed)


def prepare(aircraft, output, *, lod=0, image_format='png', max_size=None, quality=85, neutral=False, cockpit=False, lossless=False, no_passenger_cabin=False):
    if lod not in (0, 1, 2, 3):
        raise ValueError('LOD must be between 0 and 3; LOD 4 has no animations.')
    if image_format not in ('png', 'webp'):
        raise ValueError('Image format must be png or webp.')
    if lossless and (max_size is not None or neutral):
        raise ValueError('Lossless preparation cannot resize or recolor source textures.')
    if max_size is not None and (not isinstance(max_size, int) or max_size < 1):
        raise ValueError('Maximum texture size must be a positive integer.')
    if not isinstance(quality, int) or not 1 <= quality <= 100:
        raise ValueError('WebP quality must be between 1 and 100.')
    if cockpit and lod not in (0, 1):
        raise ValueError('Cockpit LOD must be 0 or 1.')
    model_name = ('PMDG_737-800NG_VC.gltf' if lod == 0 else 'PMDG_737-800NG_VC_LOD1.gltf') if cockpit else f'PMDG_738NG3_BW_LOD{lod}.gltf'
    texture_dirs = ('texture.vc', 'texture.common', 'texture.800', 'texture.PMDGBW') if cockpit else TEXTURE_DIRS
    aircraft = aircraft.resolve(strict=True)
    output = output.absolute()
    if output.exists():
        raise FileExistsError(f'Output already exists: {output}')
    if output.resolve().is_relative_to(aircraft):
        raise ValueError('Output must be outside the source aircraft directory.')
    source = aircraft / 'model.BW' / model_name
    gltf = json.loads(source.read_text(encoding='utf-8'))
    if no_passenger_cabin and not cockpit:
        strip_passenger_interior(gltf)
    required = gltf.get('extensionsRequired', [])
    unsupported = set(required) - {'MSFT_texture_dds'}
    if unsupported:
        raise ValueError(f'Unsupported required glTF extensions: {sorted(unsupported)}')
    image_sources = []
    for image in gltf.get('images', []):
        uri = image.get('uri')
        # Built cockpit models use exactly this MSFS sibling-texture prefix.
        # Strip only the known prefix; basename still rejects any traversal.
        if cockpit and isinstance(uri, str):
            prefix = re.match(r'^\.\.[\\\\/]TEXTURE\.VC[\\\\/]', uri, re.IGNORECASE)
            if prefix:
                uri = uri[prefix.end():]
        name = basename(uri)
        matches = []
        for dirname in texture_dirs:
            directory = aircraft / dirname
            if directory.is_dir():
                matches = [f for f in directory.iterdir() if f.is_file() and f.name.casefold() == name.casefold()]
                if len(matches) > 1:
                    raise ValueError(f'Ambiguous texture in {directory}: {name}')
                if matches:
                    break
        if not matches:
            raise FileNotFoundError(f'Could not resolve texture {name}')
        image_sources.append(matches[0])
    for buffer in gltf.get('buffers', []):
        name = basename(buffer.get('uri'))
        if not (source.parent / name).is_file():
            raise FileNotFoundError(f'Missing model buffer {name}')
    for texture in gltf.get('textures', []):
        ext = texture.get('extensions', {}).get('MSFT_texture_dds')
        if ext is not None:
            index = ext.get('source')
            if not isinstance(index, int) or not 0 <= index < len(image_sources):
                raise ValueError('Invalid DDS image index')
            texture['source'] = index
            del texture['extensions']['MSFT_texture_dds']
            if not texture['extensions']:
                del texture['extensions']
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.b738-', dir=output.parent) as staging:
        stage = Path(staging)
        tex_dir = stage / 'textures'
        tex_dir.mkdir()
        converted = {}
        for image, texture_path in zip(gltf.get('images', []), image_sources):
            key = str(texture_path.resolve())
            if key not in converted:
                target = f'{len(converted):03d}.{image_format}'
                with Image.open(texture_path) as im:
                    im.load()
                    if im.mode not in ('RGB', 'RGBA'):
                        im = im.convert('RGBA')
                    if max_size is not None:
                        im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
                    # Limit this experimental recolour to known BW house-livery
                    # albedo sheets, not normals, glass, controls or geometry.
                    if neutral and re.fullmatch(r'PMDG_NG3_(F[123]|TAIL|ENG)_ALBD\.PNG\.DDS', texture_path.name, re.IGNORECASE):
                        im = neutralize_house_paint(im, engine_sheet='_ENG_ALBD.' in texture_path.name.upper())
                    if image_format == 'webp':
                        # Lossless mode preserves decoded source pixels, including
                        # RGB under transparency. DDS is already block-compressed.
                        is_data = not any(mark in texture_path.name.upper() for mark in ('ALBD', 'ALBEDO', '_A.'))
                        im.save(tex_dir / target, format='WEBP', quality=quality, lossless=lossless or is_data, exact=lossless, method=1 if lossless else 4)
                    else:
                        im.save(tex_dir / target, format='PNG')
                converted[key] = target
            image['uri'] = 'textures/' + converted[key]
            # This MSFS string marker is not useful after conversion and glTF
            # extras is expected to be an object by Three.js.
            if image.get('extras') == 'ASOBO_image_converted_meta':
                image.pop('extras')
        for buffer in gltf.get('buffers', []):
            name = basename(buffer['uri'])
            shutil.copyfile(source.parent / name, stage / name)
        decode_optimized_attributes(gltf, source.parent, stage)
        for key in ('extensionsUsed', 'extensionsRequired'):
            gltf[key] = [name for name in gltf.get(key, []) if name not in ('MSFT_texture_dds', 'ASOBO_asset_optimized')]
            if not gltf[key]:
                gltf.pop(key, None)
        (stage / model_name).write_text(json.dumps(gltf, separators=(',', ':')), encoding='utf-8')
        # Rename after all conversion succeeds, so an error leaves no partial output.
        stage.rename(output)
    return len(image_sources), len(converted), len(gltf.get('animations', []))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aircraft', type=Path, help='Extracted PMDG 737-800 aircraft directory')
    parser.add_argument('output', type=Path, help='New private output directory')
    parser.add_argument('--lod', type=int, choices=range(4), default=0, help='Source LOD (0=highest detail; 4 has no clips)')
    parser.add_argument('--format', choices=('png', 'webp'), default='png', help='Browser texture format')
    parser.add_argument('--max-size', type=int, help='Maximum texture width or height; never upscales')
    parser.add_argument('--quality', type=int, default=85, help='Lossy WebP albedo quality, 1–100')
    parser.add_argument('--neutral', action='store_true', help='Experimental neutral house-paint conversion; visual review required')
    parser.add_argument('--lossless', action='store_true', help='Keep original decoded dimensions and pixels; no resize or recolor')
    parser.add_argument('--no-passenger-cabin', action='store_true', help='Remove passenger-cabin meshes and unused textures from exterior model')
    parser.add_argument('--cockpit', action='store_true', help='Prepare source virtual-cockpit model instead of exterior')
    args = parser.parse_args()
    try:
        references, images, clips = prepare(args.aircraft, args.output, lod=args.lod, image_format=args.format, max_size=args.max_size, quality=args.quality, neutral=args.neutral, cockpit=args.cockpit, lossless=args.lossless, no_passenger_cabin=args.no_passenger_cabin)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(1, f'Cannot prepare 737 assets: {exc}\n')
    print(f'Prepared LOD {args.lod}: {references} texture references ({images} {args.format.upper()} images), {clips} unchanged animation clips in {args.output}')


if __name__ == '__main__':
    main()
