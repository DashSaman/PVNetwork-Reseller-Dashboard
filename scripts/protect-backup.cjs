#!/usr/bin/env node
// Optional portable envelope for a verified dashboard ZIP. The key must be
// backed up independently. Existing server and Windows rotation remain v1 ZIPs.
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const MAGIC = Buffer.from('PVNETGCM1', 'ascii');
const HEADER_SIZE = MAGIC.length + 16 + 12;
const TAG_SIZE = 16;
const MAX_SIZE = 520 * 1024 * 1024;

async function regularFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected a regular file');
  return stat;
}
async function loadKey(file) {
  const stat = await regularFile(file);
  if (stat.size !== 32) throw Error('Recovery key must be exactly 32 bytes');
  if (process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Recovery key permissions must be private');
  return fs.readFile(file);
}
function keyId(key) { return crypto.createHash('sha256').update(key).digest().subarray(0, 16); }
async function generate(file) {
  await fs.writeFile(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
}
async function transform(mode, keyFile, input, output) {
  if (!['seal', 'open'].includes(mode)) throw Error('Unknown mode');
  if (new Set([keyFile, input, output].map(file => path.resolve(file))).size !== 3) throw Error('Separate key, input and output files required');
  const stat = await regularFile(input);
  if (stat.size <= 0 || stat.size > MAX_SIZE) throw Error('Invalid archive size');
  const key = await loadKey(keyFile);
  const temp = path.join(path.dirname(path.resolve(output)), '.pvnet-protect-' + crypto.randomBytes(16).toString('hex'));
  try {
    if (mode === 'seal') {
      const header = Buffer.concat([MAGIC, keyId(key), crypto.randomBytes(12)]);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, header.subarray(-12));
      cipher.setAAD(header);
      await fs.writeFile(temp, header, { flag: 'wx', mode: 0o600 });
      await pipeline(createReadStream(input), cipher, createWriteStream(temp, { flags: 'a' }));
      await fs.appendFile(temp, cipher.getAuthTag());
    } else {
      if (stat.size <= HEADER_SIZE + TAG_SIZE) throw Error('Encrypted archive truncated');
      const header = Buffer.alloc(HEADER_SIZE), tag = Buffer.alloc(TAG_SIZE);
      const handle = await fs.open(input, 'r');
      try {
        if ((await handle.read(header, 0, HEADER_SIZE, 0)).bytesRead !== HEADER_SIZE ||
            (await handle.read(tag, 0, TAG_SIZE, stat.size - TAG_SIZE)).bytesRead !== TAG_SIZE) throw Error('Encrypted archive truncated');
      } finally { await handle.close(); }
      if (!header.subarray(0, MAGIC.length).equals(MAGIC) ||
          !crypto.timingSafeEqual(header.subarray(MAGIC.length, MAGIC.length + 16), keyId(key))) throw Error('Unsupported archive or wrong recovery key');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(-12));
      decipher.setAAD(header); decipher.setAuthTag(tag);
      await pipeline(createReadStream(input, { start: HEADER_SIZE, end: stat.size - TAG_SIZE - 1 }), decipher,
        createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    }
    const handle = await fs.open(temp, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
    // Link is atomic in the same directory and refuses to overwrite an existing
    // output. A failed authentication never exposes a partially decrypted ZIP.
    await fs.link(temp, output);
  } finally { await fs.unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

if (require.main === module) {
  const [mode, key, input, output] = process.argv.slice(2);
  const task = mode === 'keygen' && key && !input ? generate(key)
    : key && input && output && ['seal', 'open'].includes(mode) ? transform(mode, key, input, output)
    : Promise.reject(Error('Usage: protect-backup.cjs keygen KEY | seal KEY ZIP ENCRYPTED | open KEY ENCRYPTED ZIP'));
  task.then(() => console.log('Backup envelope operation completed')).catch(error => {
    console.error(error.message); process.exitCode = 1;
  });
}
module.exports = { generate, transform };
