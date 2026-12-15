import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('inspect_b738_sound', Path(__file__).resolve().parent.parent / 'tools' / 'inspect-b738-sound.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def chunk(name, payload):
    return struct.pack('<4sI', name, len(payload)) + payload


class SoundInspectionTest(unittest.TestCase):
    def test_event_match_and_index(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            event = module.wwise_id('Play_PMDG_738_TestEvent')
            hirc = struct.pack('<IBII', 1, 4, 4, event)
            bnk = chunk(b'BKHD', b'1234') + chunk(b'DIDX', bytes(24)) + chunk(b'HIRC', hirc)
            header = struct.pack('<4s6I', b'AKPK', 72, 1, 20, 24, 4, 4)
            package = header + bytes(20) + struct.pack('<6I', 1, 7, 1, len(bnk), 80, 0) + bytes(8) + bnk
            pck = root / 'sound.pck'; pck.write_bytes(package)
            xml = root / 'sound.xml'; xml.write_text('<SoundInfo><Sound WwiseEvent="TestEvent"/><Sound WwiseEvent="Missing"/></SoundInfo>')
            info = module.inspect(pck, xml)
            self.assertEqual(info['embedded_media_count'], 2)
            self.assertEqual(info['bank_event_count'], 1)
            self.assertEqual(info['matched'][0]['name'], 'TestEvent')
            self.assertEqual(info['unmatched'], ['Missing'])
            pck.write_bytes(package[:-1])
            with self.assertRaises(ValueError):
                module.inspect(pck, xml)


if __name__ == '__main__':
    unittest.main()
