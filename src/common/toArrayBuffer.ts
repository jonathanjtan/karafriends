// Small Buffers share one ArrayBuffer, so reading buffer.buffer from its start
// can read another Buffer's bytes.
export function toArrayBuffer(buffer: Uint8Array): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}
