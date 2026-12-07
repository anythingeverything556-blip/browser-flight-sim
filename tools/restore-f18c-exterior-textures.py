"""Rebuild Earthwing's Hornet livery catalog from the original add-on directory.
Usage: python tools/restore-f18c-exterior-textures.py PATH_TO_DCDesigns_F18
Requires Pillow with DDS and WebP. No changes to the source ZIP or to airframe geometry.
"""
import hashlib
import io
import json
import math
import struct
import sys
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1] / 'public/models/f18c'
SCHEMES = {'common':'common', 'canada':'canada', 'ba1':'BA1', 'vmfa314':'vmfa314',
           'vfa132':'vfa132', 'vfc13':'vfc13', 'australia':'australia', 'spain':'spain'}
SQUARE = [((n-127.5)/127.5)**2 for n in range(256)]
RECONSTRUCT = [bytes(round(127.5+127.5*math.sqrt(max(0.,1.-x-y))) for y in SQUARE) for x in SQUARE]


def image_bytes(path):
    with Image.open(path) as dds:
        w,h = dds.size
        name = path.name.upper()
        if '_BUMP.' in name or '_NORMAL_' in name:
            r,g,_ = dds.convert('RGB').split()
            if '_OPENGL.' not in name:
                g = ImageOps.invert(g)
            # Signed BC5 stores X and Y only. Reconstruct positive Z for glTF.
            b = Image.frombytes('L', (w,h), bytes(RECONSTRUCT[x][y] for x,y in zip(r.tobytes(),g.tobytes())))
            pixels = Image.merge('RGB',(r,g,b))
        else:
            alpha = 'A' in dds.getbands() and dds.getchannel('A').getextrema()[0] < 255 and '_LM_' not in name
            pixels = dds.convert('RGBA' if alpha else 'RGB')
    output=io.BytesIO()
    pixels.save(output, 'WEBP', lossless=True, exact=True, method=5)
    data=output.getvalue()
    with Image.open(io.BytesIO(data)) as check:
        if check.convert(pixels.mode).tobytes() != pixels.tobytes():
            raise ValueError(f'WebP did not preserve decoded pixels: {path}')
    return data,w,h


def main(source):
    destination=ROOT/'paint-hd';destination.mkdir(exist_ok=True)
    folders={k:{p.name.casefold():p for p in (source/f'texture.{v}').iterdir() if p.suffix.casefold()=='.dds'} for k,v in SCHEMES.items()}
    old=(ROOT/'f18c-exterior.glb').read_bytes();n=struct.unpack_from('<I',old,12)[0]
    model=json.loads(old[20:20+n]);catalog=json.loads((ROOT/'liveries.json').read_text())
    conversions={};files={};base_maps={};paints={}
    def convert(index,path):
        signature=hashlib.sha256(path.read_bytes()).hexdigest()
        if signature not in conversions:
            data,w,h=image_bytes(path)
            name=f'{hashlib.sha256(data).hexdigest()[:24]}.webp'
            output=destination/name
            if not output.exists():output.write_bytes(data)
            conversions[signature]=name
            files[name]=[w,h,len(data)]
        return conversions[signature]
    for i,im in enumerate(model['images']):
        name=(im['name']+'.dds').casefold()
        base_maps[str(i)]=convert(i,folders['common'][name])
    for entry in catalog:
        paint=entry['id'];overrides={}
        for i,im in enumerate(model['images']):
            name=(im['name']+'.dds').casefold()
            if name not in folders[paint]:continue
            converted=convert(i,folders[paint][name]);key=str(i)
            if converted!=base_maps[key]:overrides[key]=converted
        paints[paint]={'label':entry['label'],'finish':'gloss' if paint=='ba1' else 'service','overrides':overrides}
    result={'schema':1,'files':files,'base':base_maps,'paints':paints}
    (ROOT/'liveries-hd.json').write_text(json.dumps(result,separators=(',',':'))+'\n')
    print(f'{len(base_maps)} maps per livery, {len(files)} unique files, {sum(v[2] for v in files.values()):,} stored bytes')
    for paint,p in paints.items():
        chosen={**base_maps,**p['overrides']}
        print(paint,p['finish'],len(p['overrides']),sum(files[f][2] for f in set(chosen.values())))

if __name__=='__main__':
    main(Path(sys.argv[1]))
