/**
 * Creates one empty database per run with every migration applied, and drops
 * it at the end. It only ever talks to a local server and only ever drops
 * the database it created.
 */
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import pg from 'pg';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export default async function setup(): Promise<() => Promise<void>> {
  const server = new URL(process.env.TEST_DATABASE_URL ?? `postgresql://${encodeURIComponent(userInfo().username)}@localhost:5432/postgres`);
  if (!LOCAL_HOSTS.has(server.hostname)) {
    throw new Error(`Database tests run against a local Postgres only, not ${server.hostname}`);
  }
  const name = `mcl_dbtest_${process.pid}_${Date.now()}`;

  const onServer = async (sql: string): Promise<void> => {
    const client = new pg.Client({ connectionString: server.href });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  await onServer(`CREATE DATABASE ${name}`);
  const drop = () => onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  try {
    const url = new URL(server.href);
    url.pathname = `/${name}`;
    process.env.DATABASE_URL = url.href;
    // Test values: the loopback transport never reaches CBP.
    process.env.ABI_TRANSPORT = 'mock';
    // Nor does a call that a test forgot to fake reach CustomsCity.
    process.env.CC_API_BASE_URL = 'http://127.0.0.1:9';
    process.env.NODE_ENV = 'test';
    process.env.INBOND_NATIVE = 'staff';
    process.env.CLIENT_FILES = 'all';
    process.env.RELEASE_FIRST = 'staff';
    process.env.AIR_AMS_NATIVE = 'staff';
    process.env.CBP_SENDER_SITE = '1303';
    process.env.CBP_SENDER_ID = 'S7P';
    process.env.CBP_SENDER_PASSWORD = 'TEST';
    execFileSync('./node_modules/.bin/prisma', ['migrate', 'deploy'], { stdio: 'pipe', env: process.env });
  } catch (err) {
    await drop();
    throw err;
  }
  return drop;
}
