import { PayloadError } from '../dist/node/shared/map-compression.js';

const invalid = () => new PayloadError('地图数据损坏');
const MAX_RECORD_CHARS = 1024 * 1024;
const MAX_DEPTH = 64;

// Only object keys and individually bounded records go through JSON.parse.
// The generator pauses at input boundaries, including inside strings and escapes.
export class JsonRecordReader {
  #text = '';
  #at = 0;
  #eof = false;
  #decoder = new TextDecoder('utf-8', { fatal: true });
  #parse;
  #stringEnd = /["\\]/g;
  #stringToken = /["\\\x00-\x1f]/g;
  #containerEnd = /["{}\[\]]/g;
  #scalarEnd = /[,\]} \t\r\n]/g;

  constructor(readRoot) {
    this.#parse = this.#document(readRoot);
    this.#parse.next();
  }

  write(bytes) {
    this.#resume(this.#decoder.decode(bytes, { stream: true }));
  }

  finish() {
    this.#resume(this.#decoder.decode());
    this.#eof = true;
    if (!this.#parse.next().done) throw invalid();
  }

  #resume(text) {
    this.#text = text;
    this.#at = 0;
    this.#parse.next();
  }

  *#ready() {
    while (this.#at === this.#text.length && !this.#eof) yield;
    return this.#at < this.#text.length;
  }

  *#peek() {
    while (yield* this.#ready()) {
      const ch = this.#text[this.#at];
      if (ch !== ' ' && ch !== '\n' && ch !== '\r' && ch !== '\t') return ch;
      this.#at++;
    }
    return '';
  }

  *#expect(wanted) {
    if ((yield* this.#peek()) !== wanted) throw invalid();
    this.#at++;
  }

  *#document(readRoot) {
    yield* readRoot(this);
    if (yield* this.#peek()) throw invalid();
  }

  *object(field) {
    yield* this.#expect('{');
    if ((yield* this.#peek()) !== '}') {
      while (true) {
        if ((yield* this.#peek()) !== '"') throw invalid();
        const key = yield* this.value(4096);
        yield* this.#expect(':');
        yield* field(key);
        if ((yield* this.#peek()) !== ',') break;
        this.#at++;
      }
    }
    yield* this.#expect('}');
  }

  *array(row, error = invalid, nullable = false) {
    if (nullable && (yield* this.#peek()) === 'n') {
      if ((yield* this.value()) !== null) throw error();
      return 0;
    }
    if ((yield* this.#peek()) !== '[') throw error();
    this.#at++;
    let count = 0;
    if ((yield* this.#peek()) !== ']') {
      while (true) {
        row(yield* this.value(), count++);
        if ((yield* this.#peek()) !== ',') break;
        this.#at++;
      }
    }
    yield* this.#expect(']');
    return count;
  }

  *string(onText, error = invalid) {
    if ((yield* this.#peek()) !== '"') throw error();
    this.#at++;
    while (yield* this.#ready()) {
      this.#stringToken.lastIndex = this.#at;
      const hit = this.#stringToken.exec(this.#text);
      const end = hit?.index ?? this.#text.length;
      if (end > this.#at) onText(this.#text.slice(this.#at, end));
      this.#at = end;
      if (!hit) continue;
      this.#at++;
      if (hit[0] === '"') return;
      if (hit[0] !== '\\' || !(yield* this.#ready())) throw error();
      let escape = this.#text[this.#at++];
      if (escape === 'u') {
        for (let i = 0; i < 4; i++) {
          if (!(yield* this.#ready())) throw error();
          escape += this.#text[this.#at++];
        }
      }
      onText(parseRecord('"\\' + escape + '"'));
    }
    throw error();
  }

  *value(limit = MAX_RECORD_CHARS) {
    const first = yield* this.#peek();
    if (!first || ',]}'.includes(first)) throw invalid();
    const parts = [];
    let size = 0, depth = 0, quoted = false, escaped = false, started = false;
    while (yield* this.#ready()) {
      const begin = this.#at;
      let done = false;
      while (this.#at < this.#text.length) {
        if (!started) {
          started = true;
          if (first === '"') {
            quoted = true;
            this.#at++;
          } else if (first === '{' || first === '[') {
            depth = 1;
            this.#at++;
          }
        }
        if (escaped) {
          this.#at++;
          escaped = false;
          continue;
        }
        const scanner = quoted ? this.#stringEnd : depth ? this.#containerEnd : this.#scalarEnd;
        scanner.lastIndex = this.#at;
        const hit = scanner.exec(this.#text);
        if (!hit) {
          this.#at = this.#text.length;
          break;
        }
        this.#at = hit.index;
        if (!quoted && !depth) {
          done = true; // The enclosing object/array consumes the delimiter.
          break;
        }
        this.#at++;
        switch (hit[0]) {
          case '\\': escaped = true; break;
          case '"': quoted = !quoted; done = !quoted && depth === 0; break;
          case '[':
          case '{': if (++depth > MAX_DEPTH) throw invalid(); break;
          case ']':
          case '}': done = --depth === 0; break;
        }
        if (done) break;
      }
      size += this.#at - begin;
      if (size > limit) throw invalid();
      const part = this.#text.slice(begin, this.#at);
      if (done && parts.length === 0) return parseRecord(part);
      parts.push(part);
      if (done) break;
    }
    return parseRecord(parts.join(''));
  }
}

function parseRecord(text) {
  try { return JSON.parse(text); } catch { throw invalid(); }
}
