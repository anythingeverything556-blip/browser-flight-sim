#!/usr/bin/env python3
"""Prepare selected verified 737 sounds for a browser experiment.

Requires a privately extracted PMDG v3.0.112 Wwise bank, vgmstream-cli and
ffmpeg with libopus. Only use and host the results if authorized. This is not a
Wwise runtime: it omits its gain, switches, mixing, randomized choices and
loop/RTPC behavior. In particular it does not approximate the engine sounds.
The source bank remains untouched and output must not already exist.
"""
import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

# Indices and media IDs from WWiser event graphs for the supplied 3.0.112 bank.
# Verify both together; a different bank's stream ordering must not silently
# produce the wrong sound.
EVENTS = {
    'gearUp': (941, '868172299'),
    'gearDown': (3, '1935298'),
    # External flap-movement Wwise event. The browser uses a whole-file loop;
    # it does not reproduce the bank's exact loop points or RTPC mixing.
    'flapMovement': (816, '758990013'),
}


def prepare(bank, output, vgmstream='vgmstream-cli', ffmpeg='ffmpeg'):
    bank = bank.resolve(strict=True)
    output = output.absolute()
    if not bank.is_file():
        raise ValueError('The source bank must be a file.')
    if output.exists():
        raise FileExistsError(f'Output already exists: {output}')
    if output.resolve() == bank or bank.is_relative_to(output.resolve()):
        raise ValueError('Output cannot contain the source bank.')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.b738-audio-', dir=output.parent) as temp:
        stage = Path(temp)
        manifest = {}
        for name, (index, expected_media_id) in EVENTS.items():
            check = subprocess.run([vgmstream, '-I', '-s', str(index), str(bank)], check=True, capture_output=True, text=True)
            metadata = json.loads(check.stdout)
            if metadata.get('streamInfo', {}).get('name') != expected_media_id:
                raise ValueError(f'{name}: bank media ID does not match expected {expected_media_id}')
            wav = stage / (name + '.wav')
            ogg = stage / (name + '.ogg')
            subprocess.run([vgmstream, '-i', '-s', str(index), '-o', str(wav), str(bank)], check=True, capture_output=True)
            subprocess.run([ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-i', str(wav), '-c:a', 'libopus', '-b:a', '96k', str(ogg)], check=True, capture_output=True)
            wav.unlink()
            manifest[name] = {'url': ogg.name, 'loop': name == 'flapMovement', 'gain': 1}
        (stage / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
        stage.rename(output)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bank', type=Path, help='Private extracted Wwise bank')
    parser.add_argument('output', type=Path, help='New private output directory')
    parser.add_argument('--vgmstream', default='vgmstream-cli')
    parser.add_argument('--ffmpeg', default='ffmpeg')
    args = parser.parse_args()
    try:
        result = prepare(args.bank, args.output, args.vgmstream, args.ffmpeg)
    except (OSError, ValueError, json.JSONDecodeError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f'Cannot prepare audio: {exc}\n')
    print(f'Prepared {len(result)} samples in {args.output}; Wwise behavior is not emulated.')


if __name__ == '__main__':
    main()
