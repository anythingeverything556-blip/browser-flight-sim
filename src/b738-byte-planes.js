// Reversible byte-plane delta filter: no vertex quantization or rounding.
// Used by the offline packer and the off-main-thread preview decoder.
export function b738BytePlanes(input, stride, inverse = false) {
  if (!Number.isInteger(stride) || stride < 2 || stride > 64 || input.byteLength % stride) {
    throw Error('Invalid 737 packed geometry stride');
  }
  const output = new Uint8Array(input.byteLength);
  const count = input.byteLength / stride;
  for (let lane = 0; lane < stride; lane++) {
    let prev = 0;
    for (let i = 0, row = lane, plane = lane * count; i < count; i++, row += stride, plane++) {
      if (inverse) {
        prev = (prev + input[plane]) & 255;
        output[row] = prev;
      } else {
        const next = input[row];
        output[plane] = next - prev;
        prev = next;
      }
    }
  }
  return output;
}
