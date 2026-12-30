import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('production never logs each SQL query, even with debug requested', () => {
  const js = ts.transpileModule(readFileSync('src/lib/db.ts', 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  for (const [mode,debug,expected] of [['production','1',[]],['development','1',['query']],['development','0',[]]]) {
    const out = {};
    new Function('exports','require','process','globalThis',js)(out,()=>({PrismaClient:class {constructor(o){this.log=o.log}}}),{env:{NODE_ENV:mode,PV_DEBUG_SQL:debug}},{});
    assert.deepEqual(out.db.log, expected);
  }
});
test('dashboard installs bound their own logs and prohibit privilege escalation', () => {
  const installer=readFileSync('install.sh','utf8').split('run_dashboard_container() {')[1].split('\n}')[0];
  assert.match(installer,/--log-driver json-file --log-opt max-size=20m --log-opt max-file=5/);
  assert.match(installer,/--security-opt no-new-privileges:true/);
  assert.match(installer,/--user 24430:24430 --cap-drop ALL/);
  assert.match(installer,/unprivileged-v1/);
  assert.match(readFileSync('docker/Dockerfile','utf8'), /ir\.softarg\.pv\.runtime="unprivileged-v1"/);
  assert.doesNotMatch(readFileSync('src/app/api/auth/login/route.ts','utf8'), /console\.log\(.*password/i);
});
