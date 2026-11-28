import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export async function GET(request: Request) {
  return forwardToPhpApi(request, 'collaboration/files');
}

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'collaboration/files');
}
