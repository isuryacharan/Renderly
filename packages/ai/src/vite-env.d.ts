// Vite returns the URL of a file imported with `?url` (the speech runtime's WebAssembly, emitted
// as an asset and fetched only when speech recognition first runs).
declare module "*?url" {
  const url: string;
  export default url;
}
