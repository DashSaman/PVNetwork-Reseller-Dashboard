import { readdir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { dataDirectory } from '../../scripts/runtime-secret.cjs';

const status = globalThis as typeof globalThis & {
  __panelStorage?: { checkedAt:number; freeBytes: number | null; low:boolean; lastBackup:number | null };
  __panelAlerts?: Map<string, {owner:string; channel:string; at:number}>;
};
const alerts = status.__panelAlerts ??= new Map();
export function recordDelivery(owner:string,channel:string,ok:boolean) {
  const key = JSON.stringify([owner,channel]);
  if (ok) alerts.delete(key);
  else alerts.set(key,{owner,channel,at:Date.now()});
}
export async function panelHealth() {
  const now=Date.now();
  if (!status.__panelStorage || now-status.__panelStorage.checkedAt>=60000) {
    const dir=dataDirectory();
    const disk=await statfs(dir).catch(()=>null);
    const freeBytes=disk ? disk.bavail*disk.bsize : null;
    const backups=path.join(dir,'backups');
    const files=(await readdir(backups).catch(()=>[] as string[])).filter(n=>/^pvnet-\d{8}T\d{6}Z-[a-f0-9]{12}\.zip$/.test(n)).sort();
    const latest=files.at(-1);
    const lastBackup=latest ? (await stat(path.join(backups,latest)).catch(()=>null))?.mtimeMs ?? null : null;
    status.__panelStorage={checkedAt:now,freeBytes,low:!!disk && (disk.bavail<disk.blocks*.1 || disk.bavail*disk.bsize<2*1024**3),lastBackup};
  }
  for(const [key,value] of alerts) if(now-value.at>86400000) alerts.delete(key);
  return {...status.__panelStorage,delivery:[...alerts.values()].slice(-30)};
}
