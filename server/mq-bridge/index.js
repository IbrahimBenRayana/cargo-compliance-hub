/**
 * CBP MQIPT bridge — the one process that speaks IBM MQ.
 *
 * The main app image is Alpine (musl); IBM's MQ client is glibc-only, so the
 * MQ binding lives in this Debian sidecar instead. The server's MqiptTransport
 * calls this bridge over the internal Docker network; nothing here is ever
 * exposed to the internet (no published ports, shared-token auth as depth).
 *
 * MQ specifics (CBP SIGMATP trade package, Aug 2026):
 *   - Connection is CCDT-driven: MQCHLLIB/MQCHLTAB point at the environment's
 *     channel table (QGC1_SIGMATP.TAB for CERT, QGP2_SIGMATP.TAB for PROD),
 *     which carries channel, host:port, and cipher. MQCLNTCF points at CBP's
 *     mqclient.ini (OCSP bypass). All three are plain MQ-client env vars.
 *   - CBP_ENVIRONMENT (CERT|PROD) is required; envCheck.js derives or checks
 *     the queue manager and channel table against it and refuses to start on
 *     a mismatch, so a bridge can never serve the other environment.
 *   - TLS keystore is CMS (sigmatp.kdb + .sth stash); MQ_KEY_REPOSITORY is
 *     the path WITHOUT the .kdb extension, per GSKit convention.
 *   - One MQ message = one complete ABI batch (A…Z records). Outbound we
 *     join 80-char records with MQ_RECORD_DELIMITER (lf|crlf|none); inbound
 *     we split on newlines. Delimiter is env-tunable so a CERT-floor surprise
 *     is a config change, not a redeploy.
 *   - A second business queue pair carries ACE Air Manifest (CAMIR-Air) when
 *     MQ_AIR_SEND_QUEUE and MQ_AIR_RECEIVE_QUEUE are set (channels.js). Callers
 *     pick it with channel: "air"; air messages travel as raw text. Without
 *     those variables every air call answers 503 and ABI is unchanged. A second
 *     bridge can serve air alone: leave the two ABI queue variables out.
 */
'use strict';

const { resolveBridgeEnvironment } = require('./envCheck.js');
const { resolveChannels } = require('./channels.js');
const { createBridge, DELIMITERS } = require('./app.js');

// ── CBP environment (refuse to start on a CERT/PROD mismatch) ──────────
// Checked before the MQ client library loads, so a misconfigured bridge
// fails fast and never opens a connection.
const cbp = resolveBridgeEnvironment(process.env);
if (cbp.problems.length > 0) {
  console.error(`mq-bridge: refusing to start: ${cbp.problems.join('; ')}`);
  process.exit(1);
}
// The IBM MQ client reads MQCHLTAB from the environment at connect time.
process.env.MQCHLTAB = cbp.chltab;

const mq = require('ibmmq');

// ── config ──────────────────────────────────────────────────────────────
const env = (name, fallback) => {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
};

const CONFIG = {
  port: Number(env('PORT', '8080')),
  token: env('MQ_BRIDGE_TOKEN', ''),
  environment: cbp.environment,
  qmgr: cbp.qmgr,
  verifyPutQueue: env('MQ_VERIFY_PUT_QUEUE', 'TRADE.VERIFY.QR'),
  verifyGetQueue: env('MQ_VERIFY_GET_QUEUE', 'TRADE.VERIFY.QL'),
  keyRepository: env('MQ_KEY_REPOSITORY', ''),
  recordDelimiter: env('MQ_RECORD_DELIMITER', 'lf'),
};

const REQUIRED = ['qmgr', 'keyRepository'];
const missing = REQUIRED.filter((k) => !CONFIG[k]);
if (missing.length > 0) {
  console.error(`mq-bridge: missing required config: ${missing.map((k) => 'MQ_' + k.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase()).join(', ')}`);
  process.exit(1);
}

const CHANNELS = resolveChannels(process.env);
if (CHANNELS.problems.length > 0) {
  console.error(`mq-bridge: refusing to start: ${CHANNELS.problems.join('; ')}`);
  process.exit(1);
}

if (!(CONFIG.recordDelimiter in DELIMITERS)) {
  console.error(`mq-bridge: MQ_RECORD_DELIMITER must be lf|crlf|none, got '${CONFIG.recordDelimiter}'`);
  process.exit(1);
}
const { server, session } = createBridge({ mq, config: CONFIG, channels: CHANNELS });

server.listen(CONFIG.port, () => {
  console.log(
    `mq-bridge listening on :${CONFIG.port} — env=${CONFIG.environment} qmgr=${CONFIG.qmgr} chltab=${process.env.MQCHLTAB} send=${CHANNELS.abi?.send ?? 'off'} receive=${CHANNELS.abi?.receive ?? 'off'} delimiter=${CONFIG.recordDelimiter} air=${CHANNELS.air ? 'on' : 'off'} dis=${CHANNELS.dis ? 'on' : 'off'}`
  );
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => {
      session.reset().finally(() => process.exit(0));
    });
  });
}
