// Sequential reader that keeps at most the current chunk plus a requested field.
export class ByteStream {
  #reader;
  #chunk = new Uint8Array(0);
  #received = 0;
  #eof = false;

  constructor(stream, tooLarge, limit = Infinity) {
    this.#reader = stream.getReader();
    this.tooLarge = tooLarge;
    this.limit = limit;
    this.offset = 0;
  }

  async #ready() {
    while (!this.#chunk.length && !this.#eof) {
      const { value, done } = await this.#reader.read();
      this.#eof = done;
      if (done) break;
      this.#received += value.byteLength;
      if (this.#received > this.limit) throw this.tooLarge();
      this.#chunk = value;
    }
    return !!this.#chunk.length;
  }

  async consume(length, incomplete, onChunk) {
    if (length > this.limit - this.offset) throw this.tooLarge();
    while (length > 0) {
      if (!await this.#ready()) throw incomplete();
      const size = Math.min(this.#chunk.length, length);
      if (onChunk) onChunk(this.#take(size));
      else this.#take(size);
      length -= size;
    }
  }

  #take(size) {
    const part = this.#chunk.subarray(0, size);
    this.#chunk = this.#chunk.subarray(size);
    this.offset += size;
    return part;
  }

  async read(length, incomplete) {
    if (length > this.limit - this.offset) throw this.tooLarge();
    if (length === 0) return new Uint8Array(0);
    if (await this.#ready() && length <= this.#chunk.length) return this.#take(length);
    const bytes = new Uint8Array(length);
    let offset = 0;
    await this.consume(length, incomplete, chunk => {
      bytes.set(chunk, offset);
      offset += chunk.length;
    });
    return bytes;
  }

  async end() {
    return !await this.#ready();
  }

  remainder(chunkSize, onError) {
    return new ReadableStream({
      pull: async controller => {
        try {
          if (await this.#ready()) controller.enqueue(this.#take(Math.min(chunkSize, this.#chunk.length)));
          else controller.close();
        } catch (error) {
          onError(error);
          controller.error(error);
        }
      },
      cancel: () => this.close(),
    }, { highWaterMark: 0 });
  }

  async close() {
    try { await this.#reader.cancel(); } catch {}
  }
}
