/** Temporary: why gpg does not open a copy on GitHub's machine. Never merged. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMessage, encrypt, generateKey, readKey } from 'openpgp';
import { it } from 'vitest';

it('reports', async () => {
  const out: string[] = [];
  const run = (cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return { ok: r.status === 0, text: `${r.stdout}${r.stderr}`.trim() }; };
  out.push(run('gpg', ['--version']).text.split('\n').slice(0, 2).join(' '), run('sh', ['-c', 'which -a gpg gpg-agent gpgconf; uname -m; grep -m1 "model name" /proc/cpuinfo; dpkg -l | grep -E "gnupg|gpg|libgcrypt" | cut -c1-90; echo "GNUPGHOME=$GNUPGHOME TMPDIR=$TMPDIR"']).text);
  let shown = 0;
  for (const maker of ['library', 'gpg']) {
    let opened = 0; let second = 0;
    for (let i = 0; i < 25; i++) {
      const home = mkdtempSync(join(tmpdir(), 'gd-')); const base = ['--homedir', home, '--batch'];
      let pub: string;
      if (maker === 'library') { const k = await generateKey({ userIDs: [{ name: 'test' }], format: 'armored' }); pub = k.publicKey; writeFileSync(join(home, 'key'), k.privateKey); run('gpg', [...base, '--import', join(home, 'key')]); }
      else { run('gpg', [...base, '--passphrase', '', '--quick-gen-key', 't', 'default', 'default', 'never']); run('gpg', [...base, '--armor', '--output', join(home, 'pub'), '--export', 't']); pub = readFileSync(join(home, 'pub'), 'utf8'); }
      writeFileSync(join(home, 'copy'), await encrypt({ message: await createMessage({ text: 'hello' }), encryptionKeys: await readKey({ armoredKey: pub }), format: 'binary' }) as Uint8Array);
      const one = run('gpg', [...base, '--verbose', '--decrypt', join(home, 'copy')]); if (one.ok) opened++;
      else { if (shown++ < 3) out.push(`--- ${maker} ${i}`, one.text); if (run('gpg', [...base, '--decrypt', join(home, 'copy')]).ok) second++; }
      run('gpgconf', ['--homedir', home, '--kill', 'all']);
    }
    out.push(`=== ${maker} key: opened ${opened} of 25 at once, ${second} more on a second try`);
  }
  throw new Error(`DIAG\n${out.join('\n')}`);
}, 120_000);
