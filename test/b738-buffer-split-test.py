import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('split', Path(__file__).resolve().parents[1] / 'tools/split-b738-gltf-buffers.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class BufferSplitTest(unittest.TestCase):
    def test_large_interleaved_view_and_overwrite_protection(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); src = root / 'source'; src.mkdir(); out = root / 'output'
            raw = bytes(range(96)); (src / 'a.bin').write_bytes(raw)
            gltf = {'buffers': [{'uri': 'a.bin', 'byteLength': 96}],
                    'bufferViews': [{'buffer': 0, 'byteLength': 96, 'byteStride': 8}],
                    'accessors': [{'bufferView': 0, 'byteOffset': i, 'componentType': 5126, 'count': 4, 'type': 'VEC2'} for i in (0, 32, 64)],
                    'animations': []}
            (src / 'a.gltf').write_text(json.dumps(gltf))
            old = module.LIMIT; module.LIMIT = 32
            try:
                module.split(src / 'a.gltf', out)
                result = json.loads((out / 'a.gltf').read_text())
                self.assertTrue(all(x['byteLength'] <= 32 for x in result['buffers']))
                for before, after in zip(gltf['accessors'], result['accessors']):
                    view = result['bufferViews'][after['bufferView']]
                    buf = (out / result['buffers'][view['buffer']]['uri']).read_bytes()
                    start = view['byteOffset'] + after['byteOffset']
                    self.assertEqual(buf[start:start+32], raw[before['byteOffset']:before['byteOffset']+32])
                with self.assertRaises(FileExistsError): module.split(src / 'a.gltf', out)
                self.assertEqual((src / 'a.bin').read_bytes(), raw)
            finally: module.LIMIT = old

if __name__ == '__main__': unittest.main()
