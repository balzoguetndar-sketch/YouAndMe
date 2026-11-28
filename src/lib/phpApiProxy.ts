import { NextResponse } from 'next/server';

export async function forwardToPhpApi(
  request: Request,
  endpoint: string,
  options: { authorizationOverride?: string } = {}
): Promise<Response> {
  const phpApiUrl = process.env.NEXT_PUBLIC_PHP_API_URL?.replace(/\/+$/, '');
  if (!phpApiUrl) {
    return NextResponse.json({ error: 'Backend PHP non configuré.' }, { status: 503 });
  }

  let target: URL;
  try {
    target = new URL(`${phpApiUrl}/${endpoint.replace(/^\/+/, '')}`);
  } catch {
    return NextResponse.json({ error: 'URL du backend PHP invalide.' }, { status: 503 });
  }
  target.search = new URL(request.url).search;

  const headers = new Headers({ Accept: 'application/json' });
  for (const headerName of [
    'content-type',
    'cookie',
    'authorization',
    'stripe-signature',
    'x-yam-session-action',
  ]) {
    const value = request.headers.get(headerName);
    if (value) headers.set(headerName, value);
  }
  if (options.authorizationOverride) {
    headers.set('authorization', options.authorizationOverride);
  }

  let phpResponse: Response;
  try {
    phpResponse = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : await request.arrayBuffer(),
      cache: 'no-store',
    });
  } catch (error) {
    console.error(`Échec de la requête PHP ${endpoint}:`, error);
    return NextResponse.json({ error: 'Impossible de joindre le backend PHP.' }, { status: 502 });
  }

  const responseHeaders = new Headers({ 'Cache-Control': 'no-store' });
  for (const headerName of ['content-type', 'content-disposition', 'content-length']) {
    const value = phpResponse.headers.get(headerName);
    if (value) responseHeaders.set(headerName, value);
  }
  const getSetCookie = (phpResponse.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (getSetCookie) {
    for (const cookie of getSetCookie.call(phpResponse.headers)) {
      responseHeaders.append('Set-Cookie', cookie);
    }
  }

  return new Response(phpResponse.status === 204 ? null : phpResponse.body, {
    status: phpResponse.status,
    headers: responseHeaders,
  });
}
