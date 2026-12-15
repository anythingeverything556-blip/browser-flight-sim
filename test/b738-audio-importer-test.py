import importlib.util
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('prepare_audio', Path(__file__).resolve().parent.parent / 'tools' / 'prepare-b738-audio.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AudioImporterTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.bank = self.root / 'input.bnk'
        self.bank.write_bytes(b'private-bank-bytes')
        self.out = self.root / 'out'

    def tearDown(self):
        self.temp.cleanup()

    def run_mock(self, argv, **kwargs):
        if '-I' in argv:
            i = int(argv[argv.index('-s') + 1])
            media = {941: '868172299', 3: '1935298', 816: '758990013'}[i]
            return types.SimpleNamespace(stdout=json.dumps({'streamInfo': {'name': media}}))
        if '-o' in argv:
            Path(argv[argv.index('-o') + 1]).write_bytes(b'fake wav')
        else:
            Path(argv[-1]).write_bytes(b'fake ogg')
        return types.SimpleNamespace(stdout='')

    def test_success_and_no_overwrite(self):
        with patch.object(module.subprocess, 'run', side_effect=self.run_mock):
            manifest = module.prepare(self.bank, self.out)
        self.assertEqual(list(manifest), ['gearUp', 'gearDown', 'flapMovement'])
        self.assertTrue(manifest['flapMovement']['loop'])
        self.assertFalse(manifest['gearUp']['loop'])
        self.assertEqual(json.loads((self.out / 'manifest.json').read_text()), manifest)
        self.assertEqual((self.out / 'gearUp.ogg').read_bytes(), b'fake ogg')
        self.assertFalse(list(self.out.glob('*.wav')))
        self.assertEqual(self.bank.read_bytes(), b'private-bank-bytes')
        with self.assertRaises(FileExistsError):
            module.prepare(self.bank, self.out)

    def test_wrong_bank_cleans_staging(self):
        wrong = types.SimpleNamespace(stdout='{"streamInfo":{"name":"wrong"}}')
        with patch.object(module.subprocess, 'run', return_value=wrong):
            with self.assertRaises(ValueError):
                module.prepare(self.bank, self.out)
        self.assertFalse(self.out.exists())
        self.assertEqual(list(self.root.glob('.b738-audio-*')), [])

    def test_cannot_target_source_parent(self):
        with self.assertRaises(FileExistsError):
            module.prepare(self.bank, self.root)


if __name__ == '__main__':
    unittest.main()
