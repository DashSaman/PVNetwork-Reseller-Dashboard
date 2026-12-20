import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import envelope from './protect-backup.cjs';
test('authenticated backup envelope round trips, rejects wrong key and damage without overwriting', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pvnet-envelope-test-'));
  try {
    const key = path.join(dir,'key'), other = path.join(dir,'other'), input=path.join(dir,'fixture.zip'),
      sealed=path.join(dir,'fixture.enc'), restored=path.join(dir,'restored.zip'), invalid=path.join(dir,'invalid.zip');
    await envelope.generate(key); await envelope.generate(other);
    const bytes=crypto.randomBytes(51200); await fs.writeFile(input,bytes);
    await envelope.transform('seal',key,input,sealed);
    await assert.rejects(envelope.transform('open',other,sealed,invalid));
    await assert.rejects(fs.stat(invalid),{code:'ENOENT'});
    await envelope.transform('open',key,sealed,restored);
    assert.deepEqual(await fs.readFile(restored),bytes);
    await assert.rejects(envelope.transform('open',key,sealed,restored),{code:'EEXIST'});
    assert.deepEqual(await fs.readFile(restored),bytes);
    const damaged=await fs.readFile(sealed); damaged[100]^=1; await fs.writeFile(sealed,damaged);
    await assert.rejects(envelope.transform('open',key,sealed,invalid));
    await assert.rejects(fs.stat(invalid),{code:'ENOENT'});
    assert.equal((await fs.readdir(dir)).filter(n=>n.startsWith('.pvnet-protect-')).length,0);
  } finally {
    const resolved = await fs.realpath(dir), parent = await fs.realpath(os.tmpdir());
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith('pvnet-envelope-test-'));
    await fs.rm(resolved,{recursive:true,force:true});
  }
});
