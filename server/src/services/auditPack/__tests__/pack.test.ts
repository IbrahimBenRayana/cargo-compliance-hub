import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { withoutPassword } from '../messages.js';
import { html, page } from '../pages.js';
import { safe } from '../filing.js';
import { Gone, ZipOut } from '../zip.js';

describe('the password', () => {
  const A = 'A1303S7PSECRET123126     AE';
  it('is blanked in the first and last record, and nothing else moves', () => {
    const text = `${A}\nB1303S7PAE\n10AS7PSECRE1\nY1303S7PAE\nZ1303S7PSECRET123126`;
    expect(withoutPassword(text, '')).toBe(`A1303S7P******123126     AE\nB1303S7PAE\n10AS7PSECRE1\nY1303S7PAE\nZ1303S7P******123126`);
  });
  it('is blanked in the envelope only: a record inside can start with A as well', () => {
    expect(withoutPassword(`${A}\nB1303S7PAE\nA0123456ABCDEF99`, '')).toMatch(/\nA0123456ABCDEF99$/);
  });
  it('is blanked in every envelope of a text, and wherever CBP repeats it', () => {
    const got = withoutPassword(`${A}\nB1\nZ1303S7PSECRET\n${A}\nX1 BAD PASSWORD SECRET`, 'SECRET');
    expect(got).not.toContain('SECRET');
    expect(got.split('\n')).toHaveLength(5);
  });
  it('leaves an empty place empty', () => expect(withoutPassword('Z1303S7P      123126', '')).toBe('Z1303S7P      123126'));
});

describe('a page', () => {
  it('holds what people typed as text, never as HTML', () => {
    const got = page('<b>', html`<p title="${'"x'}">${"<script>alert('1')</script>"}${['&', null, false, 0]}${html`<i>ok</i>`}</p>`);
    expect(got).toContain('<title>&lt;b&gt;</title>');
    expect(got).toContain('<p title="&quot;x">&lt;script&gt;alert(&#39;1&#39;)&lt;/script&gt;&amp;0<i>ok</i></p>');
    expect(got).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
  });
});

it('names of files stay inside the pack', () => {
  expect(safe('../../etc/passwd')).toBe('etc-passwd');
  expect(safe('C:\\x\u0000 facture n°12 é')).toMatch(/^C-x-facture-n-12-e/);
  expect(safe('///')).toBe('');
});

describe('the zip', () => {
  const collect = (s: PassThrough) => new Promise<Buffer>((done, fail) => { const got: Buffer[] = []; s.on('data', (c) => got.push(c)); s.on('end', () => done(Buffer.concat(got))); s.on('error', fail); });

  it('gives back what went in, with the checksums, also to a slow reader', async () => {
    const out = new PassThrough({ highWaterMark: 1024 });
    const got = collect(out);
    const zip = new ZipOut(out);
    const big = Buffer.alloc(3_000_000, 'abc');
    await zip.add('a/index.html', 'Ünï'); await zip.add('a/x.pdf', big); await zip.add('empty.txt', '');
    await zip.end();
    const files = unzipSync(await got);
    expect(Object.keys(files)).toEqual(['a/index.html', 'a/x.pdf', 'empty.txt']);
    expect(Buffer.from(files['a/index.html']).toString('utf8')).toBe('Ünï');
    expect(Buffer.compare(Buffer.from(files['a/x.pdf']), big)).toBe(0);
    expect(zip.sums[1]).toBe(`${createHash('sha256').update(big).digest('hex')}  a/x.pdf`);
  });

  it('waits for a reader that is slow, and stops when it goes away', async () => {
    const out = new PassThrough({ highWaterMark: 1024 });
    const zip = new ZipOut(out);
    const adding = zip.add('x.pdf', Buffer.alloc(100_000));
    expect(await Promise.race([adding.then(() => 'done'), new Promise((r) => setTimeout(r, 50, 'waiting'))])).toBe('waiting');
    out.destroy();
    await expect(adding).rejects.toBeInstanceOf(Gone);
    await expect(zip.add('y.pdf', Buffer.alloc(1))).rejects.toBeInstanceOf(Gone);
  });
});
