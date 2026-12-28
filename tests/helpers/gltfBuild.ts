/**
 * Builds a self-contained .gltf (one data-URI buffer) from typed accessor
 * values, for tests that need integer or strided attributes.
 */

export interface AccessorSpec {
  values: number[];
  /** 5120 byte, 5121 unsigned byte, 5122 short, 5123 unsigned short, 5125 unsigned int (indices), 5126 float. */
  componentType: 5120 | 5121 | 5122 | 5123 | 5125 | 5126;
  type: 'SCALAR' | 'VEC3' | 'VEC4';
  normalized?: boolean;
}

const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const COMPONENTS = { SCALAR: 1, VEC3: 3, VEC4: 4 } as const;

export class GltfBuilder {
  private readonly chunks: Uint8Array[] = [];
  private length = 0;
  readonly bufferViews: Record<string, unknown>[] = [];
  readonly accessors: Record<string, unknown>[] = [];

  /** Add an accessor; each element is padded to a 4-byte stride, as the format requires for vertex attributes. */
  add(spec: AccessorSpec): number {
    const size = BYTES[spec.componentType];
    const n = COMPONENTS[spec.type];
    const stride = Math.ceil((size * n) / 4) * 4;
    const count = spec.values.length / n;
    const bytes = new Uint8Array(stride * count);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < n; k++) {
        const at = i * stride + k * size;
        const v = spec.values[i * n + k];
        switch (spec.componentType) {
          case 5120: view.setInt8(at, v); break;
          case 5121: view.setUint8(at, v); break;
          case 5122: view.setInt16(at, v, true); break;
          case 5123: view.setUint16(at, v, true); break;
          case 5125: view.setUint32(at, v, true); break;
          case 5126: view.setFloat32(at, v, true); break;
        }
      }
    }
    this.bufferViews.push({
      buffer: 0, byteOffset: this.length, byteLength: bytes.length,
      ...(stride !== size * n ? { byteStride: stride } : {}),
    });
    this.chunks.push(bytes);
    this.length += bytes.length;
    this.accessors.push({
      bufferView: this.bufferViews.length - 1, componentType: spec.componentType, count, type: spec.type,
      ...(spec.normalized ? { normalized: true } : {}),
    });
    return this.accessors.length - 1;
  }

  /** The .gltf bytes with `rest` (meshes, nodes, materials, ...) merged into the document. */
  build(rest: Record<string, unknown>): ArrayBuffer {
    const all = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) { all.set(c, at); at += c.length; }
    const doc = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: all.length, uri: `data:application/octet-stream;base64,${Buffer.from(all).toString('base64')}` }],
      bufferViews: this.bufferViews,
      accessors: this.accessors,
      scenes: [{ nodes: [0] }],
      scene: 0,
      ...rest,
    };
    return new TextEncoder().encode(JSON.stringify(doc)).buffer as ArrayBuffer;
  }
}
