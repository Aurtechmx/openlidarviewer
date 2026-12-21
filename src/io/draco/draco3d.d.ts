/** draco3d's decoder build: a factory that resolves to the Emscripten module. */
declare module 'draco3d/draco_decoder_nodejs.js' {
  const createDecoderModule: (options: { instantiateWasm: (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => object }) => Promise<unknown>;
  export default createDecoderModule;
}
