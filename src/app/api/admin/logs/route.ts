import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return forwardToPhpApi(request, 'admin/logs');
}

export function POST(request: Request) {
  return forwardToPhpApi(request, 'admin/logs');
}

export function DELETE(request: Request) {
  return forwardToPhpApi(request, 'admin/logs');
}
