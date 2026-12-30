import { NextRequest } from 'next/server';
import { getSession, SESSION_COOKIE } from '@/lib/session';
import { disconnect,sessions } from '@/lib/dashboard-devices';
import { logActivity } from '@/lib/logger';
const headers={'Cache-Control':'private, no-store'};
export async function GET(req:NextRequest) {
  const session=await getSession();
  if (!session || session.role==='SUPPORT') return Response.json({error:'دسترسی غیرمجاز'},{status:401,headers});
  return Response.json({devices:await sessions(session,req.cookies.get(SESSION_COOKIE)!.value)},{headers});
}
export async function DELETE(req:NextRequest) {
  const s=await getSession();
  if (!s || s.role==='SUPPORT') return Response.json({error:'دسترسی غیرمجاز'},{status:401,headers});
  const id=(await req.json().catch(()=>null))?.id;
  if (typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id) || !await disconnect(s,req.cookies.get(SESSION_COOKIE)!.value,id))
    return Response.json({error:'نشست دیگر فعال نیست یا متعلق به همین دستگاه است.'},{status:409,headers});
  await logActivity({actorType:s.role,actorName:s.username,resellerId:s.role==='RESELLER'?s.uid:null,action:'خروج دستگاه دیگر از پنل'});
  return Response.json({ok:true},{headers});
}
