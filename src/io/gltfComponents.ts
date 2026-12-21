/**
 * The component types and element shapes glTF 2.0 defines for accessors, for
 * the modules that check or read accessor bytes.
 */

/** Bytes per component, by `componentType`. */
export const GLTF_COMPONENT_BYTES: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/** Components per element, by `type`. */
export const GLTF_TYPE_COMPONENTS: Readonly<Record<string, number>> = {
  SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16,
};

/** The `componentType` of 32-bit floats. */
export const GLTF_FLOAT = 5126;
