'use client';

import { useRouter } from 'next/navigation';
import phpApi from '@/src/lib/phpClient';

export function LogoutButton() {
  const router = useRouter();
  const handleLogout = async () => {
    try {
      await fetch('/api/auth/admin/logout', { method: 'POST', credentials: 'include' });
    } catch (error) {
      console.warn('Erreur lors de la déconnexion administrateur PHP :', error);
    }
    phpApi.setToken(null);
    document.cookie = 'yam_user_email=; path=/; max-age=0;';
    document.cookie = 'yam_admin_2fa=; path=/; max-age=0;';
    document.cookie = 'yam_admin_session=; path=/; max-age=0;';
    localStorage.removeItem('yam_user_email');
    localStorage.removeItem('yam_admin_2fa');
    sessionStorage.removeItem('yam_user_email');
    sessionStorage.removeItem('yam_session_active');
    sessionStorage.removeItem('yam_admin_2fa');
    router.replace('/login');
  };

  return (
    <button
      onClick={handleLogout}
      className="px-4 py-2 rounded-xl bg-red-600/80 hover:bg-red-500 text-white font-semibold text-xs border border-red-500 shadow-md transition-all"
    >
      Déconnexion
    </button>
  );
}