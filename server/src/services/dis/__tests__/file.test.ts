import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { testFile } from '../certFiles.js';
import { DIS_FILE_LIMIT, readFileForCbp, sha256 } from '../file.js';

const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'dis-'));
afterAll(() => fs.rmSync(uploads, { recursive: true }));

const stored = (bytes: Buffer, name = 'a') => {
  fs.writeFileSync(path.join(uploads, name), bytes);
  return { storagePath: name, sha256: sha256(bytes), fileSizeBytes: bytes.length };
};

describe('readFileForCbp', () => {
  it.each(['pdf', 'jpg', 'png'] as const)('gives a %s as it was uploaded, typed by its content', async (kind) => {
    const { bytes, extension } = testFile(kind);
    expect(await readFileForCbp(stored(bytes), uploads)).toEqual({ bytes, extension, sha256: sha256(bytes) });
  });

  it('refuses a file that changed since, also one of the same size', async () => {
    const document = stored(testFile('pdf').bytes);
    const changed = Buffer.from(testFile('pdf').bytes);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(path.join(uploads, document.storagePath), changed);
    await expect(readFileForCbp(document, uploads)).rejects.toThrow('no longer the one that was uploaded');
  });

  it('refuses one that is missing, not checked yet, too large, or of a type CBP does not take', async () => {
    const pdf = stored(testFile('pdf').bytes);
    await expect(readFileForCbp({ ...pdf, storagePath: 'gone' }, uploads)).rejects.toThrow('missing');
    await expect(readFileForCbp({ ...pdf, sha256: null }, uploads)).rejects.toThrow('still being checked');
    await expect(readFileForCbp({ ...pdf, fileSizeBytes: DIS_FILE_LIMIT + 1 }, uploads)).rejects.toThrow('10 MB');
    await expect(readFileForCbp(stored(Buffer.from('a,b\n1,2\n'), 'x.pdf'), uploads)).rejects.toThrow('Save it as PDF');
  });

  it('never leaves the uploads folder', async () => {
    await expect(readFileForCbp({ ...stored(testFile('pdf').bytes), storagePath: '../../etc/hosts' }, uploads)).rejects.toThrow('outside the uploads folder');
  });
});

it('the large test file is just under the limit', () => {
  const { length } = testFile('large pdf').bytes;
  expect(length).toBeLessThanOrEqual(DIS_FILE_LIMIT);
  expect(length).toBeGreaterThan(DIS_FILE_LIMIT - 1000);
});
