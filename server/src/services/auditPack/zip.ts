/** A zip that is written while it is made: one file after the other, each with its checksum. */
import { createHash } from 'node:crypto';
import type { Writable } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

/** Whoever downloads went away. */
export class Gone extends Error {}

export class ZipOut {
  /** `<sha256>  <name>`, as sha256sum writes it. */
  readonly sums: string[] = [];
  private failed: Error | null = null;
  private readonly zip: Zip;

  constructor(private readonly out: Writable) {
    out.on('error', () => undefined);
    this.zip = new Zip((err, chunk, last) => {
      if (err) this.failed = err;
      else if (!out.destroyed) { out.write(chunk); if (last) out.end(); }
    });
  }

  async add(name: string, content: Buffer | string): Promise<void> {
    // What a plain zip can count.
    if (this.sums.length >= 65_000) throw new Error('Too many files for one pack');
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    this.sums.push(`${createHash('sha256').update(bytes).digest('hex')}  ${name}`);
    // A PDF or picture does not get smaller.
    const file = /\.(html|txt|csv)$/.test(name) ? new ZipDeflate(name) : new ZipPassThrough(name);
    this.zip.add(file);
    file.push(bytes, true);
    if (this.failed) throw this.failed;
    await this.taken();
  }

  async end(): Promise<void> {
    this.zip.end();
    if (this.failed) throw this.failed;
  }

  /** Waits until the reader took what was written, so that a slow one does not fill the memory. */
  private async taken(): Promise<void> {
    if (this.out.destroyed) throw new Gone();
    if (!this.out.writableNeedDrain) return;
    await new Promise<void>((done, fail) => {
      const over = (then: () => void) => () => { this.out.off('drain', drained); this.out.off('close', closed); then(); };
      const drained = over(done);
      const closed = over(() => fail(new Gone()));
      this.out.on('drain', drained); this.out.on('close', closed);
    });
  }
}
