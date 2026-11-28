import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export async function GET(request: Request) {
  return forwardToPhpApi(request, 'contacts');
}

export async function POST(request: Request) {
  return forwardToPhpApi(request, 'contacts');
}

export async function DELETE(request: Request) {
  return forwardToPhpApi(request, 'contacts');
}
