import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export async function GET(request: Request) {
  return forwardToPhpApi(request, 'auth/magic-link/handoff');
}

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'auth/magic-link/handoff');
}
