// Runs in this dashboard's existing container. No host listener or external token.
const crypto = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
(async () => {
  const db = new PrismaClient();
  try {
    const admin = await db.adminUser.findFirst();
    if (!admin) throw Error('No administrator account exists');
    const secret = require('./runtime-secret.cjs').runtimeSecret();
    const ver = crypto.createHmac('sha256', secret).update(JSON.stringify(['pvnet-account-session-v1', 'ADMIN', admin.id, admin.username, admin.password, !!admin.totpEnabled, admin.totpEnabled ? admin.totpSecret : null])).digest('hex');
    const body = Buffer.from(JSON.stringify({ role: 'ADMIN', uid: admin.id, username: admin.username, exp: Date.now() + 600000, aud: 'dashboard', ver })).toString('base64url');
    const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    // This worker is strictly loopback-only. A long collection can outlive
    // fetch's independent response-header deadline. Keep one explicit limit,
    // shorter than the service timeout, and never follow redirects with a cookie.
    const response = await new Promise((resolve, reject) => {
      const req = require('node:http').request({
        host: '127.0.0.1', port: Number(process.env.PORT || 3000), path: '/api/admin/customer-observations',
        agent: false, method: 'POST', headers: { Cookie: `rp_session=${body}.${signature}` },
        signal: AbortSignal.timeout(900000),
      }, res => {
        const parts = [];
        let bytes = 0;
        res.on('error', reject);
        res.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) res.destroy(new Error('Oversized observation report'));
          else parts.push(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
    if (response.status !== 200 && response.status !== 409) throw Error(`Observation HTTP ${response.status}`);
    let result;
    try { result = JSON.parse(response.body); }
    catch { throw Error('Invalid observation report'); }
    if (response.status === 409 && result.busy) { console.log(JSON.stringify({ busy: true }));return; }
    if (response.status !== 200) throw Error(`Observation HTTP ${response.status}`);
    console.log(JSON.stringify({ observed: result.observed, skipped: result.skipped, failures: result.failures || 0 }));
    if (result.failures) process.exitCode = 1;
    else if (result.skipped) process.exitCode = 2;
  } finally { await db.$disconnect(); }
})().catch(e => { console.error(e.message);process.exitCode = 1; });
