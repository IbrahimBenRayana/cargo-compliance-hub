/** Stand-in for the off-site storage: adds files, refuses a name it has, as Azure did on Dec 25 2026. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { decrypt, generateKey, readMessage, readPrivateKey } from 'openpgp';

export type Fault = 'ok' | 'down' | 'refuses' | 'stores-then-drops' | 'silent';

export async function startFakeStorage() {
  const keys = await generateKey({ userIDs: [{ name: 'test' }], format: 'armored' });
  const files = new Map<string, Buffer>();
  const requests: Array<{ path: string; headers: Record<string, unknown> }> = [];
  const faults: Fault[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
      const url = new URL(req.url!, 'http://x');
      requests.push({ path: url.pathname, headers: req.headers });
      const answer = (status: number, code?: string) => { res.writeHead(status, code ? { 'x-ms-error-code': code } : {}); res.end(); };
      const fault = faults.shift();
      if (fault === 'silent') return;
      if (fault === 'down') return answer(503, 'ServerBusy');
      if (fault === 'refuses' || url.searchParams.get('sig') !== 'token') return answer(403, 'AuthenticationFailed');
      if (files.has(url.pathname)) return answer(403, 'UnauthorizedBlobOverwrite');
      files.set(url.pathname, Buffer.concat(chunks));
      if (fault === 'stores-then-drops') { req.socket.destroy(); return; }
      answer(201);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const read = async (path: string): Promise<any> => {
    const privateKey = await readPrivateKey({ armoredKey: keys.privateKey });
    const { data } = await decrypt({ message: await readMessage({ binaryMessage: new Uint8Array(files.get(path)!) }), decryptionKeys: privateKey });
    return JSON.parse(data as string);
  };
  return {
    files, requests, faults, privateKey: keys.privateKey,
    config: { on: true, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/nightly`, token: 'sig=token', prefix: 'test', publicKey: Buffer.from(keys.publicKey).toString('base64') },
    /** Every copy, in order. */
    copies: () => Promise.all([...files.keys()].map(read)),
    stop: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}
