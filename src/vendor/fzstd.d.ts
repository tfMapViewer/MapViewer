export interface FzstdModule {
  Decompress: new (cb: (chunk: Uint8Array) => void) => {
    push(chunk: Uint8Array, final?: boolean): void;
  };
}

declare const fzstd: FzstdModule;
export default fzstd;
