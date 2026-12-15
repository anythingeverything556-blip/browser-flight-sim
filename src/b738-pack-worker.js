import brotliReady from 'brotli-dec-wasm';
import { b738BytePlanes } from './b738-byte-planes.js';

self.onmessage = async ({data:{id, compressed, byteLength, deltaStride}}) => {
  try {
    const brotli = await brotliReady;
    const decoded = brotli.decompress(new Uint8Array(compressed));
    if (decoded.byteLength !== byteLength) throw Error('737 packed geometry is incomplete');
    const raw = deltaStride ? b738BytePlanes(decoded, deltaStride, true) : decoded;
    self.postMessage({id, buffer:raw.buffer}, [raw.buffer]);
  } catch (e) {
    self.postMessage({id, error:e?.message || String(e)});
  }
};
