import { createHash } from 'node:crypto';
import { db } from './db';
import { verifySession, type SessionPayload } from './crypto';

export const fingerprint = (token:string) => createHash('sha256').update(token).digest('hex');
const prefix = (s:SessionPayload) => 'dashboardLogin:'+s.role+':'+s.uid+':';
export async function registerLogin(token:string, userAgent:string) {
  const s=verifySession(token);
  if (!s || s.aud!=='dashboard' || s.role==='SUPPORT') return;
  // Do not create operational settings on an empty restore target.
  if (s.role==='ADMIN' && !(await db.reseller.count()) && !(await db.panelConfig.count())) return;
  const device=/Android/i.test(userAgent)?'Android':/iPhone|iPad/i.test(userAgent)?'iOS':
    /Windows/i.test(userAgent)?'Windows':/Macintosh/i.test(userAgent)?'macOS':/Linux/i.test(userAgent)?'Linux':'Web';
  const key=prefix(s)+fingerprint(token);
  const value=JSON.stringify({device,exp:s.exp,createdAt:Date.now(),version:s.ver});
  await db.setting.upsert({where:{key},create:{key,value},update:{value}});
  await db.setting.deleteMany({where:{key:{startsWith:'dashboardLogin:'},updatedAt:{lt:new Date(Date.now()-86400000)}}});
}
export async function sessions(s:SessionPayload,token:string) {
  const scope=prefix(s);
  const rows=await db.setting.findMany({where:{key:{startsWith:scope}},orderBy:{updatedAt:'desc'}});
  const devices=rows.flatMap(row=>{
    const id=row.key.slice(scope.length);
    try {
      const v=JSON.parse(row.value);
      return /^[a-f0-9]{64}$/.test(id) && Number.isSafeInteger(v.exp) && v.exp>Date.now() && v.version===s.ver &&
        typeof v.device==='string' && Number.isSafeInteger(v.createdAt) ?
        [{id,device:v.device as string,exp:v.exp as number,createdAt:v.createdAt as number,current:id===fingerprint(token)}] : [];
    } catch {return [];}
  });
  const revoked=new Set((await db.setting.findMany({where:{key:{in:devices.map(d=>'sessionRevoked:'+d.id)}},select:{key:true}})).map(r=>r.key));
  return devices.filter(d=>!revoked.has('sessionRevoked:'+d.id));
}
export async function disconnect(s:SessionPayload,token:string,id:string) {
  const device=(await sessions(s,token)).find(d=>!d.current && d.id===id);
  if(!device)return false;
  const key='sessionRevoked:'+id,value=String(device.exp);
  await db.$transaction([db.setting.upsert({where:{key},create:{key,value},update:{value}}),
    db.setting.deleteMany({where:{key:prefix(s)+id}})]);
  return true;
}
