'use client';

import { useEffect, useState } from 'react';
import phpApi from '@/src/lib/phpClient';

export function PricingToggle() {
  const [showPricing, setShowPricing] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = localStorage.getItem('yam_show_pricing_in_room');
    return saved === null ? true : saved === 'true';
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const settings = await phpApi.settings.getRoom();
        if (!active) return;
        setShowPricing(settings.showPricing);
        localStorage.setItem('yam_show_pricing_in_room', String(settings.showPricing));
      } catch (caughtError) {
        if (active) {
          setError(caughtError instanceof Error ? caughtError.message : 'Impossible de lire le réglage serveur.');
        }
      }
    };

    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const handleToggle = async () => {
    setLoading(true);
    setError(null);
    const newValue = !showPricing;

    try {
      await phpApi.settings.updateRoom({ showPricing: newValue });
      setShowPricing(newValue);
      localStorage.setItem('yam_show_pricing_in_room', String(newValue));
      document.cookie = `yam_show_pricing_in_room=${newValue}; path=/; max-age=2592000; SameSite=Lax`;
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Impossible d’enregistrer le réglage.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 p-5 bg-slate-900 border border-slate-800 rounded-2xl shadow-xl">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h4 className="text-sm sm:text-base font-bold text-slate-100">
            Affichage de la Grille Tarifaire en salle d&apos;appel
          </h4>
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
              showPricing
                ? 'bg-emerald-950 text-emerald-300 border-emerald-800'
                : 'bg-rose-950 text-rose-300 border-rose-800'
            }`}
          >
            {showPricing ? 'Actif' : 'Masqué'}
          </span>
        </div>
        <p className="text-xs text-slate-400">
          Contrôle la visibilité de l&apos;onglet et des plans d&apos;abonnement pour les participants lors des appels.
        </p>
        {error && <p className="text-xs text-red-300" role="alert">{error}</p>}
      </div>

      <button
        onClick={handleToggle}
        disabled={loading}
        className={`px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all shadow-lg cursor-pointer border flex items-center gap-2 ${
          showPricing
            ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500'
            : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
        }`}
      >
        {loading ? (
          'Mise à jour...'
        ) : showPricing ? (
          <>
            <span>👁️</span> Tarifs Visibles (Cliquez pour masquer)
          </>
        ) : (
          <>
            <span>🙈</span> Tarifs Masqués (Cliquez pour afficher)
          </>
        )}
      </button>
    </div>
  );
}
