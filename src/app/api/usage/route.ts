import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return forwardToPhpApi(request, 'usage');
}

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'usage');
}
