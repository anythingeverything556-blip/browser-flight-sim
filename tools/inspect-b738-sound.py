#!/usr/bin/env python3
"""Match an MSFS sound XML's event names to an embedded Wwise bank.

Inspection only. No samples are copied or decoded and no sound is played.
This handles the single-bank little-endian AKPK layout observed in this package.
"""
import argparse
import json
import struct
import xml.etree.ElementTree as ET
from pathlib import Path


def wwise_id(name):
    value = 2166136261
    for byte in name.lower().encode('utf-8'):
        value = ((value * 16777619) & 0xffffffff) ^ byte
    return value


def read_exact(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ValueError('Unexpected end of Wwise package')
    return data


def inspect(pck, xml):
    with pck.open('rb') as f:
        size = pck.stat().st_size
        magic, header, flag, langs, banks, sounds, externals = struct.unpack('<4s6I', read_exact(f, 28))
        if magic != b'AKPK' or flag != 1 or 8 + header > size:
            raise ValueError('Unsupported or invalid AKPK header')
        if 28 + langs + banks + sounds + externals > header + 8 or banks != 24:
            raise ValueError('Unsupported AKPK section layout')
        f.seek(28 + langs)
        count, bank_id, block_size, bank_size, block_offset, lang = struct.unpack('<6I', read_exact(f, 24))
        offset = block_offset * (block_size or 1)
        if count != 1 or bank_size < 8 or offset < header + 8 or offset + bank_size > size:
            raise ValueError('Unsupported AKPK bank table')
        end = offset + bank_size
        f.seek(offset)
        media_count = None
        event_ids = set()
        while f.tell() < end:
            if end - f.tell() < 8:
                raise ValueError('Truncated bank chunk')
            chunk, length = struct.unpack('<4sI', read_exact(f, 8))
            start = f.tell()
            if start + length > end:
                raise ValueError('Bank chunk extends past bank')
            if chunk == b'DIDX':
                if length % 12:
                    raise ValueError('Invalid media index')
                media_count = length // 12
            elif chunk == b'HIRC':
                if length < 4:
                    raise ValueError('Invalid HIRC chunk')
                objects = struct.unpack('<I', read_exact(f, 4))[0]
                for _ in range(objects):
                    if f.tell() + 5 > start + length:
                        raise ValueError('Truncated HIRC object')
                    kind, objsize = struct.unpack('<BI', read_exact(f, 5))
                    objstart = f.tell()
                    if objsize < 4 or objstart + objsize > start + length:
                        raise ValueError('Invalid HIRC object length')
                    ident = struct.unpack('<I', read_exact(f, 4))[0]
                    if kind == 4:
                        event_ids.add(ident)
                    f.seek(objstart + objsize)
            f.seek(start + length)
    if media_count is None or not event_ids:
        raise ValueError('Missing media index or events')
    names = sorted({el.attrib['WwiseEvent'] for el in ET.parse(xml).iter() if 'WwiseEvent' in el.attrib})
    matched = [{'name': name, 'wwise_event_id': wwise_id('Play_PMDG_738_' + name)} for name in names if wwise_id('Play_PMDG_738_' + name) in event_ids]
    unmatched = [name for name in names if wwise_id('Play_PMDG_738_' + name) not in event_ids]
    return {'bank_id': bank_id, 'embedded_media_count': media_count, 'bank_event_count': len(event_ids),
            'declared_event_count': len(names), 'matched': matched, 'unmatched': unmatched}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('sound_xml', type=Path)
    parser.add_argument('output', type=Path, help='New private JSON report; not overwritten')
    args = parser.parse_args()
    try:
        report = inspect(args.package, args.sound_xml)
        with args.output.open('x', encoding='utf-8') as out:
            json.dump(report, out, indent=2)
            out.write('\n')
    except (OSError, ValueError, ET.ParseError, struct.error) as exc:
        parser.exit(1, f'Cannot inspect Wwise package: {exc}\n')
    print(f"Matched {len(report['matched'])}/{report['declared_event_count']} declared events; "
          f"{report['embedded_media_count']} embedded media entries; report: {args.output}")


if __name__ == '__main__':
    main()
