import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'admin/licenses');
}
