/**
 * The approval check is inside transmitNative and the legacy claims
 * (docs/specs/filing-approval.md). A file that sends to CBP without them would
 * go around it, so the ones that send are listed here: add one only with its
 * approval, or with the reason why it needs none.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../../', import.meta.url));
const files = (readdirSync(src, { recursive: true }) as string[])
  .filter((f) => f.endsWith('.ts') && !/__(db)?tests__/.test(f))
  .map((path) => ({ path, text: readFileSync(src + path, 'utf8') }));
const having = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();

it('messages to CBP leave through transmitNative only', () => {
  expect(having(/\btransmitNative\(/)).toEqual([
    'services/cbp/airAmsCert.ts', // test messages
    'services/cbp/nativeAirAms.ts', 'services/cbp/nativeEntry.ts', 'services/cbp/nativeInbond.ts', 'services/cbp/nativeIsf.ts',
    'services/cbp/nativeManifestQuery.ts', // a question
    'services/cbp/nativeRelease.ts', 'services/cbp/nativeTransmit.ts',
    'services/dis/cert.ts', // test messages
    'services/dis/entry.ts',
  ]);
  // The certification console sends by itself: staff only, and refused in production (certConsoleGate.test.ts).
  expect(having(/transport\.send\(/i)).toEqual(['routes/certConsole.ts', 'services/cbp/nativeTransmit.ts']);
  expect(having(/\bcreateTransport\(/).filter((f) => !f.startsWith('abi-engine/') && f !== 'services/email.ts')).toEqual(['services/cbp/transport.ts']);
});

it('messages to the legacy gateway leave where its claim refuses what needs approval', () => {
  expect(having(/abiGateway\s*\.(create|send|delete)(ABI)?Document\(/)).toEqual(['routes/filings.ts', 'services/abiWrite.ts', 'services/filingWrite.ts']);
  expect(having(/import .*\bccClient\b/)).toEqual(['services/abi/gateway.ts']);
});
