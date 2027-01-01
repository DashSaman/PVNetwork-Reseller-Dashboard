import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { decryptSecret } from './crypto';
import { db } from './db';
import { operationInstallation } from './operation-installation';

export const connectionKey = 'ov.connection.v1';
export const grantKey = (id: string) => 'ov.grant:' + id;
export const accountPrefix = (id: string) => 'ov.account:' + id + ':';
export type Location = { id: number; name: string };
export type Connection = { installation: string; origin: string; secret: string; nodes: Location[] };
export type Job = {
  op: 'nodes' | 'create' | 'get' | 'status' | 'file' | 'bundle' | 'delete' | 'verify';
  locations?: Location[]; expectedUsed?: number;
  name?: string; id?: string; label?: string; node?: number; expire?: number; limit?: number; enabled?: boolean;
};
export type Reading = {
  error?: string; complete?: boolean; absent?: boolean; nodes?: Location[]; profile?: string; id?: string; status?: string; used: number; enabled?: boolean;
};

export async function connection(): Promise<Connection | null> {
  const setting = await db.setting.findUnique({ where: { key: connectionKey } });
  return setting ? JSON.parse(setting.value) : null;
}

export async function granted(owner: string, config: Connection | null) {
  if (!config?.installation || config.installation !== operationInstallation()) return [];
  const row = await db.setting.findUnique({ where: { key: grantKey(owner) } });
  const nodes: Location[] = JSON.parse(row?.value ?? '[]');
  return config.nodes.filter(n => nodes.some(g => g.id === n.id && g.name === n.name));
}

export async function canSellOpenVPN(owner: string) {
  return (await granted(owner, await connection())).length > 0;
}

// Fixed local executable, no shell, no inherited application secrets or proxies.
// Batch status polling keeps socket and process counts independent of account count.
export async function bridge(config: Connection, jobs: Job[]): Promise<Reading[]> {
  if (!jobs.length) return [];
  if (!config.installation || config.installation !== operationInstallation()) throw new Error('OV requires local authorization');
  const key = decryptSecret(config.secret);
  if (key.length < 32 || jobs.length > 256) throw new Error('Invalid OV configuration');
  return new Promise((resolve, reject) => {
    const child = execFile(join(process.cwd(), 'pv-openvpn'), [], {
      timeout: 20500, maxBuffer: 2 * 1024 * 1024, env: { NODE_ENV: process.env.NODE_ENV }, windowsHide: true, encoding: 'utf8',
    }, (error, stdout) => {
      try {
        if (error) throw error;
        const results = JSON.parse(stdout);
        if (!Array.isArray(results) || results.length !== jobs.length) throw new Error();
        resolve(results);
      } catch { reject(new Error('OV connector unavailable')); }
    });
    child.stdin?.on('error', () => reject(new Error('OV connector unavailable')));
    child.stdin?.end(JSON.stringify({ origin: config.origin, key, jobs }));
  });
}

export async function catalog(config: Connection) {
  const [result] = await bridge(config, [{ op: 'nodes' }]);
  if (result.error || !result.nodes?.length) throw new Error('No active OV nodes');
  return result.nodes.map(({ id, name }) => ({ id, name }));
}
