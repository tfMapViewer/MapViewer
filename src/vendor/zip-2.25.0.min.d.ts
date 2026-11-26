export declare const ERR_INVALID_CRC32: string;

export declare class BlobReader {
  constructor(blob: Blob);
}

export interface ZipEntry {
  filename: string;
  directory: boolean;
  encrypted: boolean;
  uncompressedSize: number;
  getData(writer: WritableStream<Uint8Array>, options?: { checkSignature?: boolean }): Promise<unknown>;
}

export declare class ZipReader {
  constructor(reader: BlobReader, options?: { useWebWorkers?: boolean });
  getEntriesGenerator(): AsyncGenerator<ZipEntry, void, unknown>;
  close(): Promise<void>;
}
