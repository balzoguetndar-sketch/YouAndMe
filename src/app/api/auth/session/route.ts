import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'auth/session');
}
