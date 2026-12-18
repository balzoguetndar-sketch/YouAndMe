'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { clearSessionConnectionLog, logUserConnection } from '@/src/lib/logger';
import phpApi from '@/src/lib/phpClient';

const MAGIC_HANDOFF_STORAGE_KEY = 'yam_magic_handoff';
const MAGIC_HANDOFF_TTL_MS = 15 * 60 * 1000;
const HANDOFF_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type MagicHandoff = { id: string; email: string; createdAt: number };

function getMatchingPendingHandoff(handoffId: string): MagicHandoff | null {
  try {
    const stored = sessionStorage.getItem(MAGIC_HANDOFF_STORAGE_KEY);
    if (!stored) return null;
    const handoff: unknown = JSON.parse(stored);
    if (!handoff || typeof handoff !== 'object') return null;
    const candidate = handoff as Record<string, unknown>;
    if (
      candidate.id !== handoffId
      || typeof candidate.email !== 'string'
      || typeof candidate.createdAt !== 'number'
      || Date.now() - candidate.createdAt < 0
      || Date.now() - candidate.createdAt >= MAGIC_HANDOFF_TTL_MS
    ) return null;
    return { id: handoffId, email: candidate.email, createdAt: candidate.createdAt };
  } catch {
    return null;
  }
}

export default function VerifyMagicLinkPage() {
  const started = useRef(false);
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('Vérification du lien magique…');

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const verify = async () => {
      try {
        const url = new URL(window.location.href);
        const searchParams = url.searchParams;
        const token = searchParams.get('token_hash') ?? searchParams.get('token');
        const handoffId = searchParams.get('handoff');
        const requestedTarget = searchParams.get('next') || '/';
        const targetUrl = requestedTarget.startsWith('/') && !requestedTarget.startsWith('//')
          ? requestedTarget
          : '/';

        if (!token) throw new Error('Le lien magique ne contient pas de jeton PHP valide.');
        if (handoffId && !HANDOFF_ID_PATTERN.test(handoffId)) {
          throw new Error('Identifiant de transfert invalide.');
        }

        const pendingHandoff = handoffId ? getMatchingPendingHandoff(handoffId) : null;
        window.history.replaceState(null, '', '/verify');

        const verified = await phpApi.auth.verifyMagicLink(token, handoffId || undefined);
        const session = await phpApi.auth.getSession();
        const email = session.email.toLowerCase().trim();

        if (email !== verified.email.toLowerCase().trim()) {
          phpApi.setToken(null);
          throw new Error('La session PHP ne correspond pas au lien vérifié.');
        }
        if (pendingHandoff && email !== pendingHandoff.email.toLowerCase().trim()) {
          phpApi.setToken(null);
          throw new Error('Le lien reçu ne correspond pas à l’adresse demandée.');
        }

        if (pendingHandoff) {
          localStorage.removeItem(MAGIC_HANDOFF_STORAGE_KEY);
          sessionStorage.removeItem(MAGIC_HANDOFF_STORAGE_KEY);
        }
        sessionStorage.setItem('yam_user_email', email);
        sessionStorage.setItem('yam_session_active', 'true');
        localStorage.setItem('yam_user_email', email);
        clearSessionConnectionLog(email);
        await logUserConnection(email);

        setStatus('success');
        setMessage('Connexion réussie ! Entrée dans la salle des appels…');
        window.location.href = targetUrl;
      } catch (error) {
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'Le lien est invalide ou expiré.');
      }
    };

    void verify();
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 p-4 text-slate-100">
      <section className="w-full max-w-md space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl">
        <h1 className="text-xl font-bold text-white">Vérification de votre adresse</h1>
        {status === 'error' ? (
          <>
            <p role="alert" className="text-sm text-red-300">
              {message}
            </p>
            <Link
              href="/login"
              className="inline-flex rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              Recommencer la connexion
            </Link>
          </>
        ) : (
          <p role="status" className="text-sm text-emerald-300">
            {message}
          </p>
        )}
      </section>
    </main>
  );
}
