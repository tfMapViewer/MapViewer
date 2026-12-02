// The archive is read in the existing parser worker. Only the selected .sav is inflated.
import { SaveError } from './parse.ts';
import type { ParseProgressCallback } from '../shared/types.ts';

const MAX_SAVE = 2 ** 31;
const lastPart = (name: string): string => name.split(/[\\/]/).pop() || name;

export async function saveFromArchive(
  file: File,
  choose: (names: string[]) => Promise<number>,
  progress: ParseProgressCallback,
): Promise<File> {
  const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) return file;
  progress('正在检查存档包', null);
  const { ZipReader, BlobReader, ERR_INVALID_CRC32 } = await import('@zip.js/zip.js/index-native.min.js');
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const saves = [];
    for await (const entry of reader.getEntriesGenerator()) {
      if (!entry.directory && /\.sav$/i.test(entry.filename) && !entry.filename.startsWith('__MACOSX/')) saves.push(entry);
    }
    if (!saves.length) throw new SaveError('压缩包里没有 .sav 存档。请选择包含存档的 ZIP 文件。');
    const index = saves.length === 1 ? 0 : await choose(saves.map(e => e.filename));
    const entry = saves[index];
    if (!entry || entry.encrypted) throw new SaveError('无法打开所选存档，文件可能已加密。');
    if (entry.uncompressedSize > MAX_SAVE) throw new SaveError('所选存档超过 2 GiB。');
    progress('正在解压所选存档', null);
    let total = 0;
    // Let the browser own the Blob backing as chunks arrive. Keeping every member chunk in a
    // JS array until File construction duplicates large .sav members in the worker heap.
    const stream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.length;
        if (total > MAX_SAVE || total > entry.uncompressedSize) throw new SaveError('存档包的文件大小不符。');
        controller.enqueue(chunk.slice());
      },
    });
    const writer = entry.getData(stream.writable, { checkSignature: true });
    const body = new Response(stream.readable).blob();
    try {
      const [, blob] = await Promise.all([writer, body]);
      if (total !== entry.uncompressedSize) throw new SaveError('存档包内容不完整。');
      return new File([blob], lastPart(entry.filename));
    } catch (err) {
      await stream.writable.abort(err).catch(() => {});
      throw err;
    }
  } catch (err: unknown) {
    if (err instanceof SaveError) throw err;
    if (err instanceof Error && err.message === ERR_INVALID_CRC32) {
      throw new SaveError('压缩包内的存档未通过完整性校验。请重新获取压缩包，或选择完整的 .sav 文件。');
    }
    throw new SaveError('无法解压 ZIP 存档包，文件可能损坏或压缩格式不受支持。');
  } finally { await reader.close(); }
}
