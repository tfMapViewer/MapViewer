export interface Sha256Hash {
  update(data: Uint8Array | string): this;
  digest(): Uint8Array;
  clone(): Sha256Hash;
}

export interface Sha256Fn {
  (data: Uint8Array | string): Uint8Array;
  create(): Sha256Hash;
  outputLen: number;
  blockLen: number;
}

export declare const sha256: Sha256Fn;
export declare function bytesToHex(bytes: Uint8Array): string;
