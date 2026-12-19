import type { NextRequest } from 'next/server';
import { bridgeUsernameForToken } from '@/lib/bridge-api-token';
import { xui } from '@/lib/bridge';
import { GET as bridgeGet, POST as bridgePost } from '@/app/api/bridge/[username]/[[...path]]/route';

type Context = { params: Promise<{ path: string[] }> };

async function dispatch(request: NextRequest, context: Context, handler: typeof bridgeGet) {
  const auth = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i);
  const username = auth && await bridgeUsernameForToken(auth[1]);
  if (!username) return xui(false, 'توکن API فروش معتبر را وارد کنید');
  const { path } = await context.params;
  return handler(request, { params: Promise.resolve({ username, path: ['panel', ...path] }) });
}

export function GET(request: NextRequest, context: Context) {
  return dispatch(request, context, bridgeGet);
}

export function POST(request: NextRequest, context: Context) {
  return dispatch(request, context, bridgePost);
}
