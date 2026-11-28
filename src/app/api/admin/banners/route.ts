import { cookies } from 'next/headers';
import { ADMIN_SESSION_COOKIE } from '@/src/lib/adminAuth';
import { forwardToPhpApi } from '@/src/lib/phpApiProxy';

export const dynamic = 'force-dynamic';

async function forwardAdminRequest(request: Request) {
  const adminToken = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
  return forwardToPhpApi(request, 'admin/banners', {
    authorizationOverride: adminToken ? `Bearer ${adminToken}` : undefined,
  });
}

export async function GET(request: Request) {
  return forwardAdminRequest(request);
}

export async function POST(request: Request) {
  return forwardAdminRequest(request);
}

export async function PATCH(request: Request) {
  return forwardAdminRequest(request);
}

export async function DELETE(request: Request) {
  return forwardAdminRequest(request);
}
