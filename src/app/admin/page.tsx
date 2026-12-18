import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from '@/src/lib/adminAuth';
import { AdminDashboard } from '@/src/app/admin/AdminDashboard';
import type { ConnectionLog } from '@/src/app/admin/LogManager';

export const dynamic = 'force-dynamic';

type PhpConnectionLog = {
  id: string | number;
  caller_email?: string | null;
  email?: string | null;
  ip_address?: string | null;
  created_at?: string | null;
  user_agent?: string | null;
};

type AdminBanner = {
  active: boolean | number | string;
  payment_status?: string | null;
  amount_due?: number | string | null;
};

export default async function AdminPage() {
  const cookieStore = await cookies();
  const adminToken = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
  const userEmail = await verifyAdminSessionToken(adminToken);
  if (!userEmail) {
    redirect('/login');
  }

  const phpBase = process.env.NEXT_PUBLIC_PHP_API_URL?.replace(/\/+$/, '');
  const phpHeaders = new Headers({ Accept: 'application/json' });
  if (adminToken) {
    phpHeaders.set('Authorization', `Bearer ${adminToken}`);
  }

  let logs: ConnectionLog[] = [];
  let logsError: string | null = null;
  let banners: AdminBanner[] = [];

  if (!phpBase) {
    logsError = 'Backend PHP non configuré.';
  } else {
    try {
      const resLogs = await fetch(`${phpBase}/admin/logs?limit=200`, {
        headers: phpHeaders,
        cache: 'no-store',
      });
      const jsonLogs = await resLogs.json() as { error?: string; logs?: PhpConnectionLog[] };
      if (!resLogs.ok) {
        logsError = jsonLogs.error || `Backend PHP : erreur HTTP ${resLogs.status}.`;
      } else if (!Array.isArray(jsonLogs.logs)) {
        logsError = 'Réponse invalide du backend PHP pour les journaux.';
      } else {
        logs = jsonLogs.logs.map((log) => ({
          id: String(log.id),
          email: log.caller_email || log.email || 'inconnu',
          ip_address: log.ip_address || '127.0.0.1',
          created_at: log.created_at || '',
          connected_at: log.created_at,
          user_agent: log.user_agent,
        }));
      }
    } catch (error) {
      logsError = error instanceof Error ? error.message : 'Erreur de connexion au backend PHP.';
      console.error('Erreur de chargement des journaux administrateur :', error);
    }

    try {
      const resBanners = await fetch(`${phpBase}/admin/banners`, {
        headers: phpHeaders,
        cache: 'no-store',
      });
      if (resBanners.ok) {
        const jsonBanners = await resBanners.json() as { banners?: AdminBanner[] };
        if (Array.isArray(jsonBanners.banners)) {
          banners = jsonBanners.banners;
        } else {
          console.error('Réponse invalide du backend PHP pour les bannières administrateur.');
        }
      } else {
        console.error(`Échec du chargement des bannières administrateur : HTTP ${resBanners.status}.`);
      }
    } catch (error) {
      console.error('Erreur de chargement des bannières administrateur :', error);
    }
  }

  // Calcul des métriques clés avec typage explicite
  const totalLogs: number | null = logsError ? null : logs?.length ?? 0;
  const uniqueUsers: number | null = logsError
    ? null
    : new Set(logs?.map((l) => l.email?.toLowerCase().trim())).size;
  const activeBannersCount = banners.filter((banner) =>
    banner.active === true || banner.active === 1 || banner.active === '1'
  ).length;
  const paidBannersTotal = banners.reduce((total, banner) => {
    if (banner.payment_status !== 'paid') return total;
    const amount = Number(banner.amount_due ?? 0);
    return total + (Number.isFinite(amount) ? amount : 0);
  }, 0);

  return (
    <AdminDashboard
      userEmail={userEmail}
      totalLogs={totalLogs}
      uniqueUsers={uniqueUsers}
      activeBannersCount={activeBannersCount}
      paidBannersTotal={paidBannersTotal}
      initialLogs={(logs as ConnectionLog[]) || []}
      initialLogsError={logsError ? `Indisponibilité base de données : ${logsError}` : null}
    />
  );
}