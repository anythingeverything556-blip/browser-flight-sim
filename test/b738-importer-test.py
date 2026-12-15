import importlib.util
import json
import struct
from pathlib import Path
import tempfile
import unittest
from PIL import Image

module_path = Path(__file__).resolve().parent.parent / 'tools' / 'prepare-b738.py'
spec = importlib.util.spec_from_file_location('prepare_b738', module_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ImporterTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.aircraft = self.root / 'source'
        (self.aircraft / 'model.BW').mkdir(parents=True)
        (self.aircraft / 'texture.common').mkdir()
        Image.new('RGBA', (2, 2), (12, 34, 56, 255)).save(self.aircraft / 'texture.common' / 'Paint.DDS')
        (self.aircraft / 'model.BW' / 'model.bin').write_bytes(b'unchanged-buffer')
        self.model = {
            'asset': {'version': '2.0'},
            'extensionsRequired': ['MSFT_texture_dds'],
            'extensionsUsed': ['MSFT_texture_dds'],
            'buffers': [{'uri': 'model.bin', 'byteLength': 16}],
            'images': [{'uri': 'paint.dds', 'extras': 'ASOBO_image_converted_meta'}, {'uri': 'PAINT.DDS', 'extras': {'keep': True}}],
            'textures': [{'extensions': {'MSFT_texture_dds': {'source': 0}}}],
            'animations': [{'name': 'test', 'channels': [], 'samplers': []}],
        }
        self.model_path = self.aircraft / 'model.BW' / module.MODEL
        self.model_path.write_text(json.dumps(self.model))

    def tearDown(self):
        self.temp.cleanup()

    def test_model_and_animation_preserved(self):
        out = self.root / 'out'
        self.assertEqual(module.prepare(self.aircraft, out), (2, 1, 1))
        result = json.loads((out / module.MODEL).read_text())
        self.assertEqual(result['animations'], self.model['animations'])
        self.assertEqual((out / 'model.bin').read_bytes(), b'unchanged-buffer')
        self.assertEqual(result['textures'][0]['source'], 0)
        self.assertEqual(result['images'][0]['uri'], result['images'][1]['uri'])
        self.assertNotIn('extras', result['images'][0])
        self.assertEqual(result['images'][1]['extras'], {'keep': True})
        self.assertEqual(Image.open(out / result['images'][0]['uri']).getpixel((0, 0)), (12, 34, 56, 255))
        self.assertEqual(json.loads(self.model_path.read_text()), self.model)
        with self.assertRaises(FileExistsError):
            module.prepare(self.aircraft, out)

    def test_webp_lod_and_resize_preserve_animation_and_source(self):
        lod1_path = self.aircraft / 'model.BW' / 'PMDG_738NG3_BW_LOD1.gltf'
        lod1_path.write_text(json.dumps(self.model))
        out = self.root / 'out'
        self.assertEqual(module.prepare(self.aircraft, out, lod=1, image_format='webp', max_size=1), (2, 1, 1))
        result = json.loads((out / lod1_path.name).read_text())
        self.assertEqual(result['animations'], self.model['animations'])
        self.assertEqual((out / 'model.bin').read_bytes(), b'unchanged-buffer')
        self.assertTrue(result['images'][0]['uri'].endswith('.webp'))
        with Image.open(out / result['images'][0]['uri']) as image:
            self.assertEqual(image.size, (1, 1))
        self.assertEqual(json.loads(lod1_path.read_text()), self.model)

    def test_cockpit_model_and_vc_texture_resolution(self):
        (self.aircraft / 'texture.vc').mkdir()
        Image.new('RGBA', (2, 2), (50, 60, 70, 255)).save(self.aircraft / 'texture.vc' / 'Paint.DDS')
        model_path = self.aircraft / 'model.BW' / 'PMDG_737-800NG_VC.gltf'
        self.model['images'][0]['uri'] = r'..\TEXTURE.VC\paint.dds'
        model_path.write_text(json.dumps(self.model))
        out = self.root / 'cockpit'
        self.assertEqual(module.prepare(self.aircraft, out, cockpit=True), (2, 1, 1))
        result = json.loads((out / model_path.name).read_text())
        self.assertEqual(result['animations'], self.model['animations'])
        with Image.open(out / result['images'][0]['uri']) as image:
            self.assertEqual(image.getpixel((0, 0)), (50, 60, 70, 255))
        with self.assertRaises(ValueError):
            module.prepare(self.aircraft, self.root / 'bad', cockpit=True, lod=2)
        self.model['images'][0]['uri'] = r'..\TEXTURE.VC\..\paint.dds'
        model_path.write_text(json.dumps(self.model))
        with self.assertRaises(ValueError):
            module.prepare(self.aircraft, self.root / 'bad-path', cockpit=True)

    def test_decodes_optimized_vertex_attributes_and_primitive_ranges(self):
        source = self.root / 'buffers'
        stage = self.root / 'stage'
        source.mkdir()
        stage.mkdir()
        vertex = struct.pack('<eeee e e bbbb', .25, .75, 1, .5, .25, 1, 0, 127, 0, 127)
        self.assertEqual(len(vertex), 16)
        blob = vertex * 2 + struct.pack('<6H', 0, 1, 0, 1, 0, 1)
        (source / 'original.bin').write_bytes(blob)
        gltf = {
            'asset': {'extensions': {'ASOBO_asset_optimized': {}}},
            'buffers': [{'uri': 'original.bin', 'byteLength': len(blob)}],
            'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': 32, 'byteStride': 16},
                            {'buffer': 0, 'byteOffset': 32, 'byteLength': 12}],
            'accessors': [
                {'bufferView': 0, 'byteOffset': 0, 'componentType': 5122, 'type': 'VEC2', 'count': 2},
                {'bufferView': 0, 'byteOffset': 4, 'componentType': 5123, 'type': 'VEC4', 'count': 2},
                {'bufferView': 0, 'byteOffset': 12, 'componentType': 5120, 'type': 'VEC4', 'count': 2},
                {'bufferView': 1, 'componentType': 5123, 'type': 'SCALAR', 'count': 6}],
            'meshes': [{'primitives': [{'indices': 3, 'attributes': {'TEXCOORD_0': 0, 'COLOR_0': 1, 'NORMAL': 2},
                                        'extras': {'ASOBO_primitive': {'StartIndex': 3, 'PrimitiveCount': 1}}}]}],
        }
        self.assertEqual(module.decode_optimized_attributes(gltf, source, stage), 3)
        data = (stage / 'ASOBO_decoded_attributes.bin').read_bytes()
        uv = gltf['accessors'][0]
        uv_view = gltf['bufferViews'][uv['bufferView']]
        self.assertEqual(struct.unpack_from('<2f', data, uv_view['byteOffset']), (.25, .75))
        color = gltf['accessors'][1]
        color_view = gltf['bufferViews'][color['bufferView']]
        self.assertEqual(struct.unpack_from('<4f', data, color_view['byteOffset']), (1, .5, .25, 1))
        self.assertEqual(gltf['accessors'][2]['type'], 'VEC3')
        self.assertTrue(gltf['accessors'][2]['normalized'])
        sliced = gltf['accessors'][gltf['meshes'][0]['primitives'][0]['indices']]
        self.assertEqual((sliced['byteOffset'], sliced['count']), (6, 3))
        self.assertEqual((source / 'original.bin').read_bytes(), blob)

    def test_lossless_webp_matches_source_pixels_and_rejects_resize(self):
        source = self.aircraft / 'texture.common' / 'Paint.DDS'
        out = self.root / 'lossless'
        module.prepare(self.aircraft, out, image_format='webp', lossless=True)
        result = json.loads((out / module.MODEL).read_text())
        with Image.open(source) as expected, Image.open(out / result['images'][0]['uri']) as actual:
            self.assertEqual(expected.size, actual.size)
            self.assertEqual(expected.convert('RGBA').tobytes(), actual.convert('RGBA').tobytes())
        for options in ({'lossless': True, 'max_size': 1}, {'lossless': True, 'neutral': True}):
            with self.assertRaises(ValueError):
                module.prepare(self.aircraft, self.root / 'invalid', **options)

    def test_removes_passenger_compartment_but_keeps_exterior(self):
        gltf = {
            'nodes': [{'name':'ngx_economy', 'children':[1]}, {'name':'Econ_Seat001', 'mesh':0},
                      {'name':'cabin_floor', 'mesh':1}, {'name':'wing', 'mesh':2},
                      {'name':'cabin_window_shade_outer', 'mesh':2}, {'name':'Econ_Seat095', 'mesh':0}],
            'meshes': [{'primitives':[{'material':0}]}, {'primitives':[{'material':0}]},
                       {'primitives':[{'material':1}]}],
            'materials':[{'name':'seat', 'pbrMetallicRoughness':{'baseColorTexture':{'index':0}}},
                         {'name':'wing', 'pbrMetallicRoughness':{'baseColorTexture':{'index':1}}}],
            'textures':[{'extensions':{'MSFT_texture_dds':{'source':0}}},
                        {'extensions':{'MSFT_texture_dds':{'source':1}}}],
            'images':[{'uri':'seat.dds'}, {'uri':'wing.dds'}],
            'animations':[{'name':'keep-node-index', 'channels':[{'target':{'node':3}}]}],
        }
        self.assertEqual(module.strip_passenger_interior(gltf), 3)
        self.assertNotIn('mesh', gltf['nodes'][1]); self.assertNotIn('mesh', gltf['nodes'][2])
        self.assertNotIn('mesh', gltf['nodes'][5])
        self.assertEqual(gltf['nodes'][3]['mesh'], 0); self.assertEqual(gltf['nodes'][4]['mesh'], 0)
        self.assertEqual(gltf['images'], [{'uri':'wing.dds'}])
        self.assertEqual(gltf['textures'][0]['extensions']['MSFT_texture_dds']['source'], 0)
        self.assertEqual(gltf['materials'][0]['pbrMetallicRoughness']['baseColorTexture']['index'], 0)
        self.assertEqual(gltf['animations'][0]['channels'][0]['target']['node'], 3)

    def test_neutral_experiment_preserves_alpha_and_recolors_blue(self):
        image = Image.new('RGBA', (7, 7), (8, 32, 85, 117))
        result = module.neutralize_house_paint(image)
        self.assertEqual(result.getpixel((3, 3)), (198, 198, 198, 117))
        self.assertEqual(image.getpixel((3, 3)), (8, 32, 85, 117))
        grey = module.neutralize_house_paint(Image.new('RGBA', (7, 7), (80, 80, 80, 255)))
        self.assertEqual(grey.getpixel((3, 3)), (80, 80, 80, 255))

    def test_rejects_invalid_optimisation_options(self):
        out = self.root / 'out'
        for options in ({'lod': 4}, {'max_size': 0}, {'image_format': 'gif'}, {'quality': 101}):
            with self.assertRaises(ValueError):
                module.prepare(self.aircraft, out, **options)
            self.assertFalse(out.exists())

    def test_rejects_traversal_and_no_partial_output(self):
        self.model['images'][0]['uri'] = '../not-allowed.dds'
        self.model_path.write_text(json.dumps(self.model))
        out = self.root / 'out'
        with self.assertRaises(ValueError):
            module.prepare(self.aircraft, out)
        self.assertFalse(out.exists())

    def test_rejects_missing_texture(self):
        self.model['images'][0]['uri'] = 'missing.dds'
        self.model_path.write_text(json.dumps(self.model))
        out = self.root / 'out'
        with self.assertRaises(FileNotFoundError):
            module.prepare(self.aircraft, out)
        self.assertFalse(out.exists())


if __name__ == '__main__':
    unittest.main()
