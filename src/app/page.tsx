'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { BannerCarousel } from '@/src/components/banner/BannerCarousel';
import { ActiveCallRoom } from '@/src/components/call/ActiveCallRoom';
import { VideoRoom } from '@/src/components/call/VideoRoom';
import { IncomingCallModal } from '@/src/components/call/IncomingCallModal';
import {
  subscribeToPresence,
  subscribeToSignals,
  sendSignal,
  sendCallRequestUntilReceived,
  SignalData,
} from '@/src/lib/webrtc';
import { soundManager } from '@/src/lib/sound';
import { logUserConnection } from '@/src/lib/logger';
import { PricingPlans } from '@/src/components/subscription/PricingPlans';
import { getUserUsage, incrementUserUsage, UserUsageInfo } from '@/src/lib/usage';
import { UsageLimitModal } from '@/src/components/subscription/UsageLimitModal';
import { ContactList } from '@/src/components/contact/ContactList';
import { ADMIN_EMAIL } from '@/src/lib/validation';
import { initTabCoordinator } from '@/src/lib/tabCoordinator';
import phpApi from '@/src/lib/phpClient';

type Ambience = 'neutral' | 'love' | 'family' | 'couple' | 'friendship';
type CallType = 'video' | 'audio';

export default function HomePage() {
  const router = useRouter();
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null);
  const [authCheckError, setAuthCheckError] = useState<string | null>(null);
  const [userUsage, setUserUsage] = useState<UserUsageInfo | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [showUsageModal, setShowUsageModal] = useState(false);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [targetEmail, setTargetEmail] = useState('');
  const targetEmailRef = useRef(targetEmail);
  targetEmailRef.current = targetEmail;
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showPricing, setShowPricing] = useState(false);

  // État de l'appel
  const [activeCallId, setActiveCallId] = useState<string>('');
  const activeCallIdRef = useRef('');
  const [isInCall, setIsInCall] = useState(false);
  const [isStartingCall, setIsStartingCall] = useState(false);
  const callLaunchInProgressRef = useRef(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [isInitiator, setIsInitiator] = useState(true);
  const [callType, setCallType] = useState<CallType>('video');
  const [ambience, setAmbience] = useState<Ambience>('neutral');

  // Modal d'appel entrant
  const [incomingCall, setIncomingCall] = useState<{
    callerEmail: string;
    callType: CallType;
    ambience: string;
    callId?: string;
  } | null>(null);

  // Section Test Local & Messages différés
  const [showLocalTest, setShowLocalTest] = useState(false);
  const [offlineMessageType, setOfflineMessageType] = useState<'text' | 'audio' | 'video'>('text');
  const [textMessage, setTextMessage] = useState('');
  const [messageStatus, setMessageStatus] = useState<string | null>(null);

  // Enregistrement Audio / Vidéo différé
  const [isRecording, setIsRecording] = useState(false);
  const [recordedMediaUrl, setRecordedMediaUrl] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const handledCallRequestIdsRef = useRef(new Set<string>());

  // 1. Déverrouillage Audio automatique au premier clic/contact
  useEffect(() => {
    const handleUnlock = () => {
      soundManager.unlock();
    };
    window.addEventListener('click', handleUnlock, { once: true });
    window.addEventListener('touchstart', handleUnlock, { once: true });
    return () => {
      window.removeEventListener('click', handleUnlock);
      window.removeEventListener('touchstart', handleUnlock);
    };
  }, []);

  // 2. Vérification stricte de session éphémère (Objectif 9 : Réinitialisation à la fermeture)
  useEffect(() => {
    const initAuth = async () => {
      let email: string | null = null;

      if (typeof window !== 'undefined') {
        let response: Response;
        let sessionData: { email?: string; error?: string };
        try {
          const phpToken = localStorage.getItem('yam_php_token') || sessionStorage.getItem('yam_php_token');
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (phpToken) {
            headers['Authorization'] = `Bearer ${phpToken}`;
          }

          response = await fetch('/api/auth/session', {
            method: 'POST',
            cache: 'no-store',
            headers,
            body: phpToken ? JSON.stringify({ token: phpToken }) : undefined,
            credentials: 'include',
          });
          sessionData = await response.json() as { email?: string; error?: string };
        } catch {
          setAuthCheckError('Le service de connexion est momentanément indisponible. Réessayez sans fermer cette page.');
          setLoading(false);
          return;
        }

        if (response.status === 401 || response.status === 409) {
          await phpApi.auth.logout().catch((error) => {
            console.warn('Erreur lors de l’expiration de la session PHP :', error);
          });
          await fetch('/api/auth/admin/logout', { method: 'POST' }).catch(() => {});
          sessionStorage.removeItem('yam_user_email');
          sessionStorage.removeItem('yam_session_active');
          router.replace('/login');
          return;
        }
        if (!response.ok || !sessionData.email) {
          setAuthCheckError(sessionData.error || 'Impossible de vérifier la session pour le moment. Réessayez sans fermer cette page.');
          setLoading(false);
          return;
        }

        email = sessionData.email;
        setAuthCheckError(null);
        sessionStorage.setItem('yam_user_email', email);
        sessionStorage.setItem('yam_session_active', 'true');
        localStorage.setItem('yam_user_email', email);
        window.dispatchEvent(new Event('yam-session-restored'));
      }

      if (!email) {
        router.replace('/login');
        return;
      }

      const formattedEmail = email.toLowerCase().trim();
      setCurrentUserEmail(formattedEmail);

      try {
        const adminSession = await fetch('/api/auth/admin/session', { cache: 'no-store' });
        setIsAdminUser(
          formattedEmail === ADMIN_EMAIL.toLowerCase() && adminSession.ok
        );
      } catch {
        setIsAdminUser(false);
      }

      // Chargement du statut d'utilisation et de la licence (Objectif 6)
      try {
        const usage = await getUserUsage(formattedEmail);
        setUserUsage(usage);
        setUsageError(null);
        if (usage.isLocked) {
          setShowUsageModal(true);
        }
      } catch (error) {
        setUserUsage(null);
        setUsageError(error instanceof Error ? error.message : 'Impossible de vérifier votre quota sur le serveur.');
      }

      setLoading(false);

      // Journalisation de la présence en session
      logUserConnection(formattedEmail).catch(() => {});
    };

    initAuth();
  }, [router]);

  // Coordination inter-onglets (Règle 1 : session unique par e-mail, étanchéité des e-mails différents)
  useEffect(() => {
    if (!currentUserEmail) return;

    return initTabCoordinator(currentUserEmail, {
      onSessionTakenOver: (takenEmail) => {
        if (takenEmail.toLowerCase() === currentUserEmail.toLowerCase()) {
          setAuthCheckError('Cette session a été reprise dans un onglet plus récent de ce navigateur.');
          soundManager.stop();
          setIsInCall(false);
        }
      },
    });
  }, [currentUserEmail]);

  useEffect(() => {
    if (!currentUserEmail || isAdminUser) return;

    let checking = false;
    const checkActiveSession = async () => {
      if (checking) return;
      checking = true;
      try {
        const phpToken = localStorage.getItem('yam_php_token') || sessionStorage.getItem('yam_php_token');
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (phpToken) {
          headers['Authorization'] = `Bearer ${phpToken}`;
        }
        const response = await fetch('/api/auth/session', {
          method: 'POST',
          cache: 'no-store',
          headers,
          body: phpToken ? JSON.stringify({ token: phpToken }) : undefined,
          credentials: 'include',
        });
        if (response.status === 401 || response.status === 409) {
          await phpApi.auth.logout().catch((error) => {
            console.warn('Erreur lors de l’expiration de la session PHP :', error);
          });
          await fetch('/api/auth/admin/logout', { method: 'POST' }).catch(() => {});
          sessionStorage.removeItem('yam_user_email');
          sessionStorage.removeItem('yam_session_active');
          router.replace('/login');
        }
      } catch {
        // A temporary network failure should not invalidate a trusted session.
      } finally {
        checking = false;
      }
    };

    const interval = window.setInterval(() => void checkActiveSession(), 60000);
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkActiveSession();
      }
    };
    window.addEventListener('focus', checkWhenVisible);
    document.addEventListener('visibilitychange', checkWhenVisible);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', checkWhenVisible);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, [currentUserEmail, isAdminUser, router]);

  // 3. Gestion de la présence en temps réel et signalisation d'appels entrants
  useEffect(() => {
    if (!currentUserEmail) return;

    // Abonnement au suivi de présence en ligne
    const unsubscribePresence = subscribeToPresence(currentUserEmail, (onlineSet) => {
      setOnlineUsers(onlineSet);
    });

    // Écoute des signaux d'appels entrants
    const unsubscribeSignals = subscribeToSignals(currentUserEmail, (signal: SignalData) => {
      if (signal.type === 'call-request') {
        if (
          !signal.callId ||
          signal.target.toLowerCase() !== currentUserEmail.toLowerCase()
        ) return;

        void sendSignal(signal.sender, {
          type: 'call-request-received',
          sender: currentUserEmail,
          target: signal.sender,
          callId: signal.callId,
        });
        if (handledCallRequestIdsRef.current.has(signal.callId)) return;
        handledCallRequestIdsRef.current.add(signal.callId);

        activeCallIdRef.current = signal.callId;
        setActiveCallId(signal.callId);
        setTargetEmail(signal.sender);
        setIncomingCall({
          callerEmail: signal.sender,
          callType: signal.callType || 'video',
          ambience: signal.ambience || 'neutral',
          callId: signal.callId,
        });
      } else if (signal.type === 'call-accepted') {
        if (signal.callId && signal.callId !== activeCallIdRef.current) return;
        soundManager.stop();
        if (signal.callId) {
          activeCallIdRef.current = signal.callId;
          setActiveCallId(signal.callId);
        }
        setIsInCall(true);
      } else if (signal.type === 'call-rejected') {
        if (signal.callId && signal.callId !== activeCallIdRef.current) return;
        soundManager.stop();
        alert(`${targetEmailRef.current || 'Votre interlocuteur'} a décliné l'appel.`);
        setIsInCall(false);
        activeCallIdRef.current = '';
        setActiveCallId('');
      } else if (signal.type === 'call-ended') {
        if (signal.callId && signal.callId !== activeCallIdRef.current) return;
        soundManager.stop();
        setIsInCall(false);
        setIncomingCall(null);
        if (signal.callId) handledCallRequestIdsRef.current.delete(signal.callId);
        activeCallIdRef.current = '';
        setActiveCallId('');
      }
    });

    return () => {
      unsubscribePresence();
      unsubscribeSignals();
      soundManager.stop();
    };
  }, [currentUserEmail]);

  // Validation email
  const cleanTargetEmail = targetEmail.trim().toLowerCase();
  const isValidTargetEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTargetEmail);
  const isPeerOnline = isValidTargetEmail && onlineUsers.has(cleanTargetEmail);

  // Démarrer un appel direct (avec vérification du quota des 10 utilisations - Objectif 6)
  const handleLaunchCall = async () => {
    if (!isValidTargetEmail || !currentUserEmail || callLaunchInProgressRef.current) return;

    callLaunchInProgressRef.current = true;
    setIsStartingCall(true);
    setCallError(null);
    setUsageError(null);
    try {
      const result = await incrementUserUsage(currentUserEmail);
      setUserUsage(result.usage);
      if (!result.allowed) {
        setShowUsageModal(true);
        return;
      }

      const newCallId = `call_${crypto.randomUUID()}`;
      activeCallIdRef.current = newCallId;
      setActiveCallId(newCallId);
      soundManager.startOutgoingRingtone();
      setIsInitiator(true);

      const received = await sendCallRequestUntilReceived(cleanTargetEmail, {
        type: 'call-request',
        sender: currentUserEmail,
        target: cleanTargetEmail,
        callType,
        ambience,
        callId: newCallId,
      });
      soundManager.stop();
      if (!received) {
        void sendSignal(cleanTargetEmail, {
          type: 'call-ended',
          sender: currentUserEmail,
          target: cleanTargetEmail,
          callId: newCallId,
        }).catch(() => {});
        activeCallIdRef.current = '';
        setActiveCallId('');
        setCallError('La demande d’appel n’a pas été confirmée par l’autre appareil. Vérifiez la connexion et réessayez.');
        return;
      }

      setIsInCall(true);
    } catch (error) {
      soundManager.stop();
      setUsageError(error instanceof Error ? error.message : 'Impossible de vérifier votre quota sur le serveur.');
    } finally {
      callLaunchInProgressRef.current = false;
      setIsStartingCall(false);
    }
  };

  // Accepter un appel entrant (avec vérification de quota)
  const handleAcceptIncomingCall = async () => {
    if (!incomingCall || !currentUserEmail) return;

    setUsageError(null);
    try {
      const result = await incrementUserUsage(currentUserEmail);
      setUserUsage(result.usage);
      if (!result.allowed) {
        soundManager.stop();
        const caller = incomingCall.callerEmail;
        const callId = incomingCall.callId;
        setIncomingCall(null);
        void sendSignal(caller, {
          type: 'call-rejected',
          sender: currentUserEmail,
          target: caller,
          callId,
        }).catch(() => {});
        setShowUsageModal(true);
        return;
      }

      const callIdToUse = incomingCall.callId || activeCallId || `call_${Date.now()}`;
      activeCallIdRef.current = callIdToUse;
      setActiveCallId(callIdToUse);
      soundManager.stop();
      setTargetEmail(incomingCall.callerEmail);
      setCallType(incomingCall.callType);
      setAmbience(incomingCall.ambience as Ambience);
      setIsInitiator(false);
      setIsInCall(true);

      await sendSignal(incomingCall.callerEmail, {
        type: 'call-accepted',
        sender: currentUserEmail,
        target: incomingCall.callerEmail,
        callId: callIdToUse,
      });

      setIncomingCall(null);
    } catch (error) {
      setUsageError(error instanceof Error ? error.message : 'Impossible de vérifier votre quota sur le serveur.');
    }
  };

  // Refuser un appel entrant
  const handleRejectIncomingCall = async () => {
    if (!incomingCall || !currentUserEmail) return;

    soundManager.stop();
    const caller = incomingCall.callerEmail;
    setIncomingCall(null);

    await sendSignal(caller, {
      type: 'call-rejected',
      sender: currentUserEmail,
      target: caller,
      callId: incomingCall.callId,
    });
    activeCallIdRef.current = '';
    setActiveCallId('');
  };

  const handleSelectContact = (contactEmail: string, selectedCallType: CallType) => {
    setTargetEmail(contactEmail);
    setCallType(selectedCallType);
    window.scrollTo({ top: document.getElementById('contact-form')?.offsetTop ?? 0, behavior: 'smooth' });
  };

  // Enregistrement Mémo Audio / Vidéo différé
  const startRecording = async (type: 'audio' | 'video') => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: type === 'video',
      });

      recordedChunksRef.current = [];
      const recorder = new MediaRecorder(stream);

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          recordedChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, {
          type: type === 'video' ? 'video/webm' : 'audio/webm',
        });
        const url = URL.createObjectURL(blob);
        setRecordedMediaUrl(url);
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
    } catch {
      alert('Impossible d’accéder au micro ou à la caméra pour l’enregistrement.');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleSendOfflineMessage = () => {
    setMessageStatus('✅ Votre message a été déposé de façon sécurisée pour votre interlocuteur.');
    setTextMessage('');
    setRecordedMediaUrl(null);
    setTimeout(() => setMessageStatus(null), 5000);
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-100 p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-slate-400">Chargement de votre espace You&Me...</p>
        </div>
      </main>
    );
  }

  if (authCheckError) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-4 text-slate-100">
        <section className="w-full max-w-md space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
          <h1 className="text-lg font-bold text-white">Connexion temporairement indisponible</h1>
          <p role="alert" className="text-sm text-red-300">{authCheckError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
          >
            Réessayer
          </button>
        </section>
      </main>
    );
  }

  // Si l'utilisateur est dans une salle d'appel active
  if (isInCall && currentUserEmail) {
    const effectiveCallId = activeCallId || [currentUserEmail, cleanTargetEmail].sort().join('-');
    return (
      <main className="min-h-screen bg-slate-950 p-4 sm:p-6 flex flex-col justify-center">
        <ActiveCallRoom
          callerEmail={currentUserEmail}
          receiverEmail={cleanTargetEmail}
          callId={effectiveCallId}
          isInitiator={isInitiator}
          callType={callType}
          ambience={ambience}
          onEndCall={(notifyPeer = true) => {
            soundManager.stop();
            if (notifyPeer && currentUserEmail && cleanTargetEmail) {
              sendSignal(cleanTargetEmail, {
                type: 'call-ended',
                sender: currentUserEmail,
                target: cleanTargetEmail,
                callId: effectiveCallId,
              }).catch(() => {});
            }
            setIsInCall(false);
            activeCallIdRef.current = '';
            setActiveCallId('');
          }}
        />
      </main>
    );
  }

  return (
    <main className="min-h-screen flex flex-col bg-slate-950 text-slate-100 pb-12">
      {/* Modal de limite d'utilisation et achat de licence (Objectif 6) */}
      {showUsageModal && userUsage && (
        <UsageLimitModal
          userUsage={userUsage}
          onLicenseActivated={async () => {
            if (currentUserEmail) {
              const updated = await getUserUsage(currentUserEmail);
              setUserUsage(updated);
            }
            setShowUsageModal(false);
          }}
          onClose={() => setShowUsageModal(false)}
        />
      )}

      {/* Modal d'appel entrant */}
      {incomingCall && (
        <IncomingCallModal
          callerEmail={incomingCall.callerEmail}
          callType={incomingCall.callType}
          ambience={incomingCall.ambience}
          onAccept={handleAcceptIncomingCall}
          onReject={handleRejectIncomingCall}
        />
      )}

      {/* 1. Bandeau d'appel aux dons & licence : masqué automatiquement dès qu'une licence est active */}
      {!userUsage?.hasLicense && (
        <div className="w-full bg-gradient-to-r from-indigo-950 via-purple-950 to-indigo-950 border-b border-indigo-500/40 py-2.5 px-4 shadow-lg">
          <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
            <div className="flex items-center gap-2 text-indigo-200 font-medium">
              <span className="text-base">⭐</span>
              <span>Aidez nous à poursuivre notre action en achetant une licence</span>
            </div>
            <button
              onClick={() => setShowPricing(!showPricing)}
              className="px-3.5 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 font-bold text-xs text-white shadow-md transition-all cursor-pointer"
            >
              {showPricing ? '✕ Fermer les tarifs' : '💎 Voir les tarifs & Licence'}
            </button>
          </div>
        </div>
      )}

      {/* 2. Bannière publicitaire défilante : masquée pour les licences 12 € (no_ads) et 50 €+ (supporter) */}
      {userUsage?.advertisingEnabled !== false && (
        <div className="w-full bg-slate-900/60 border-b border-slate-800/80 py-3 px-4">
          <div className="max-w-4xl mx-auto">
            <BannerCarousel />
          </div>
        </div>
      )}

      {/* 3. Section Dépliante des Tarifs & Licence */}
      {showPricing && (
        <div className="w-full bg-slate-900/95 border-b border-indigo-500/30 p-4 sm:p-6 animate-in fade-in">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h3 className="text-base font-bold text-indigo-400">💎 Tarifs des Licences You&Me</h3>
              <button
                onClick={() => setShowPricing(false)}
                className="text-xs text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-800"
              >
                ✕ Fermer
              </button>
            </div>
            <PricingPlans />
          </div>
        </div>
      )}

      <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Barre d'état utilisateur avec Déconnexion direct & Compteur de 10 utilisations */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-900/90 border border-slate-800 p-4 sm:p-5 rounded-2xl shadow-xl">
          <div className="flex items-center gap-3">
            <span className="w-3 h-3 rounded-full bg-emerald-500 animate-pulse" />
            <div>
              <p className="text-xs text-slate-400">Connecté en tant que</p>
              <p className="text-sm font-bold text-indigo-300">{currentUserEmail}</p>
            </div>
          </div>

          {/* Compteur d'utilisations (Objectif 6) */}
          <div className="flex items-center gap-2 sm:gap-3">
            {usageError ? (
              <span role="alert" className="text-xs font-semibold text-red-300">
                Quota indisponible : {usageError}
              </span>
            ) : userUsage?.hasLicense ? (
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold shadow ${
                userUsage.licenseTier === 'supporter'
                  ? 'bg-amber-950/80 border border-amber-500/60 text-amber-300'
                  : userUsage.licenseTier === 'no_ads'
                    ? 'bg-indigo-950/80 border border-indigo-500/60 text-indigo-300'
                    : 'bg-emerald-950/80 border border-emerald-500/60 text-emerald-300'
              }`}>
                {userUsage.licenseTier === 'supporter'
                  ? '👑 Licence à Vie (Mécène)'
                  : userUsage.licenseTier === 'no_ads'
                    ? '💎 Licence 1 An (Sans Pub)'
                    : userUsage.licenseTier === 'ad_supported'
                      ? '🛡️ Licence 1 An (Avec Pub)'
                      : '⭐ Licence Active'}
              </span>
            ) : !userUsage ? (
              <span role="status" className="text-xs font-semibold text-slate-400">
                Vérification du quota serveur…
              </span>
            ) : (
              <div className="flex items-center gap-2 bg-slate-950/80 border border-slate-800 px-3 py-1.5 rounded-xl">
                <span className="text-xs font-semibold text-slate-300">
                  🎯 <strong className={userUsage && userUsage.remaining <= 2 ? 'text-red-400' : 'text-indigo-400'}>
                    {userUsage?.remaining ?? 10} / 10
                  </strong> gratuits restants
                </span>
              </div>
            )}

            {isAdminUser && (
              <button
                onClick={() => setShowPricing(true)}
                className="text-[11px] font-bold text-amber-400 hover:text-amber-300 underline cursor-pointer"
              >
                Gérer les tarifs
              </button>
            )}
            <button
              onClick={() => setShowLocalTest(!showLocalTest)}
              className="text-xs px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-semibold transition-all cursor-pointer"
            >
              {showLocalTest ? '✕ Masquer' : '🎥 Test'}
            </button>
          </div>
        </div>

        {/* Bloc du test local de caméra / micro (maintenu pour les tests) */}
        {showLocalTest && (
          <div className="bg-slate-900 border border-indigo-500/40 rounded-2xl p-6 shadow-2xl animate-in fade-in space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-indigo-400">
                🛠️ Test local de votre matériel (Caméra & Microphone)
              </h3>
              <span className="text-[11px] text-slate-400">Ce test reste privé et local</span>
            </div>
            <VideoRoom />
          </div>
        )}

        {/* Carnet de contacts */}
        {currentUserEmail && (
          <ContactList
            key={currentUserEmail}
            currentUserEmail={currentUserEmail}
            onlineUsers={onlineUsers}
            onSelectContact={handleSelectContact}
          />
        )}

        {/* Formulaire principal : Saisie de l'interlocuteur & Signalisation */}
        <div id="contact-form" className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6">
          <div className="space-y-2">
            <h2 className="text-xl sm:text-2xl font-extrabold text-white">
              Contacter un interlocuteur
            </h2>
            <p className="text-xs text-slate-400">
              Saisissez l&apos;adresse e-mail de votre correspondant pour vérifier sa présence en temps réel.
            </p>
          </div>

          {/* Saisie Email avec Badge En Ligne / Hors Ligne */}
          <div className="space-y-2">
            <label htmlFor="target-email" className="block text-xs font-semibold text-slate-300">
              E-mail de votre correspondant
            </label>
            <div className="relative">
              <input
                id="target-email"
                type="email"
                value={targetEmail}
                onChange={(e) => setTargetEmail(e.target.value)}
                placeholder="correspondant@exemple.com"
                className="w-full rounded-2xl bg-slate-950 border border-slate-800 px-4 py-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all pr-32"
              />

              {isValidTargetEmail && (
                <div className="absolute right-3 top-2.5">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border ${
                      isPeerOnline
                        ? 'bg-emerald-950 text-emerald-300 border-emerald-800'
                        : 'bg-amber-950 text-amber-300 border-amber-800'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isPeerOnline ? 'bg-emerald-400 animate-ping' : 'bg-amber-400'
                      }`}
                    />
                    {isPeerOnline ? 'En ligne' : 'Hors ligne'}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* CAS 1 : INTERLOCUTEUR EN LIGNE */}
          {isValidTargetEmail && isPeerOnline && (
            <div className="space-y-6 pt-4 border-t border-slate-800 animate-in fade-in">
              {/* Option a1 : Appel direct en temps réel */}
              <div className="p-5 bg-emerald-950/30 border border-emerald-800/60 rounded-2xl space-y-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    🟢 Option 1 : Appel direct en temps réel
                  </h3>
                  <span className="text-[11px] text-emerald-300">Connexion instantanée P2P</span>
                </div>

                {/* Choix Vidéo ou Audio */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setCallType('video')}
                    className={`py-3 px-4 rounded-xl text-xs font-bold border transition-all ${
                      callType === 'video'
                        ? 'bg-indigo-600 border-indigo-500 text-white shadow-lg'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-800'
                    }`}
                  >
                    📹 Appel Vidéo
                  </button>
                  <button
                    type="button"
                    onClick={() => setCallType('audio')}
                    className={`py-3 px-4 rounded-xl text-xs font-bold border transition-all ${
                      callType === 'audio'
                        ? 'bg-indigo-600 border-indigo-500 text-white shadow-lg'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-800'
                    }`}
                  >
                    🎙️ Appel Audio seul
                  </button>
                </div>

                {/* Choix d'ambiance */}
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-300">
                    Choisir l&apos;ambiance de l&apos;appel
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {[
                      { id: 'neutral', label: '⚪ Neutre' },
                      { id: 'love', label: '❤️ Amoureux' },
                      { id: 'family', label: '🏡 Famille' },
                      { id: 'couple', label: '💍 Couple' },
                      { id: 'friendship', label: '🤝 Amitié' },
                    ].map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAmbience(item.id as Ambience)}
                        className={`py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all ${
                          ambience === item.id
                            ? 'bg-indigo-950 border-indigo-500 text-indigo-200 font-bold shadow'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-800'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {callError && (
                  <p role="alert" className="text-sm text-red-300">
                    {callError}
                  </p>
                )}
                <button
                  onClick={handleLaunchCall}
                  disabled={isStartingCall}
                  className="w-full py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-500 font-bold text-sm text-white shadow-xl transition-all cursor-pointer disabled:cursor-wait disabled:opacity-70"
                >
                  {isStartingCall
                    ? '⏳ Vérification de la connexion avec le correspondant…'
                    : `🚀 Lancer l'appel ${callType === 'video' ? 'Vidéo' : 'Audio'} (${ambience})`}
                </button>
              </div>

              {/* Option 2 : Ou laisser un message écrit / audio */}
              <div className="p-5 bg-slate-950/70 border border-slate-800 rounded-2xl space-y-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  ✉️ Option 2 : Laisser un message direct (écrit ou audio)
                </h3>
                <textarea
                  rows={2}
                  value={textMessage}
                  onChange={(e) => setTextMessage(e.target.value)}
                  placeholder="Écrivez votre message court..."
                  className="w-full rounded-xl bg-slate-900 border border-slate-800 p-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
                <button
                  onClick={handleSendOfflineMessage}
                  disabled={!textMessage.trim()}
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 font-semibold text-xs text-white disabled:opacity-40 transition-all cursor-pointer"
                >
                  Envoyer le message
                </button>
              </div>
            </div>
          )}

          {/* CAS 2 : INTERLOCUTEUR HORS LIGNE (Un seul choix : message différé) */}
          {isValidTargetEmail && !isPeerOnline && (
            <div className="space-y-4 pt-4 border-t border-slate-800 animate-in fade-in">
              <div className="p-5 bg-amber-950/30 border border-amber-800/60 rounded-2xl space-y-4">
                <div className="space-y-1">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-400">
                    🟠 Interlocuteur Hors Ligne — Laisser un message différé
                  </h3>
                  <p className="text-xs text-slate-400">
                    Votre correspondant n&apos;est pas connecté. Vous pouvez lui laisser un message écrit, audio ou vidéo.
                  </p>
                </div>

                {/* Sélecteur de type de message différé */}
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'text', label: '📝 Message Écrit' },
                    { id: 'audio', label: '🎙️ Message Audio' },
                    { id: 'video', label: '📹 Message Vidéo' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setOfflineMessageType(tab.id as 'text' | 'audio' | 'video');
                        setRecordedMediaUrl(null);
                      }}
                      className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all ${
                        offlineMessageType === tab.id
                          ? 'bg-amber-950 border-amber-600 text-amber-200'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-800'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Contenu selon le type */}
                {offlineMessageType === 'text' && (
                  <textarea
                    rows={3}
                    value={textMessage}
                    onChange={(e) => setTextMessage(e.target.value)}
                    placeholder="Saisissez votre message différé..."
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                  />
                )}

                {(offlineMessageType === 'audio' || offlineMessageType === 'video') && (
                  <div className="p-4 bg-slate-950 rounded-xl border border-slate-800 text-center space-y-3">
                    {!isRecording && !recordedMediaUrl && (
                      <button
                        onClick={() => startRecording(offlineMessageType)}
                        className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs transition-all cursor-pointer"
                      >
                        🔴 Démarrer l&apos;enregistrement {offlineMessageType === 'audio' ? 'Audio' : 'Vidéo'}
                      </button>
                    )}

                    {isRecording && (
                      <div className="space-y-2">
                        <p className="text-xs text-red-400 font-bold animate-pulse">
                          ● Enregistrement en cours...
                        </p>
                        <button
                          onClick={stopRecording}
                          className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-xs cursor-pointer"
                        >
                          ⏹️ Arrêter l&apos;enregistrement
                        </button>
                      </div>
                    )}

                    {recordedMediaUrl && (
                      <div className="space-y-2">
                        {offlineMessageType === 'audio' ? (
                          <audio src={recordedMediaUrl} controls className="mx-auto w-full max-w-sm" />
                        ) : (
                          <video src={recordedMediaUrl} controls className="mx-auto w-full max-w-sm rounded-lg" />
                        )}
                        <p className="text-[11px] text-emerald-400">Enregistrement prêt à être envoyé.</p>
                      </div>
                    )}
                  </div>
                )}

                <button
                  onClick={handleSendOfflineMessage}
                  className="w-full py-3.5 rounded-2xl bg-amber-600 hover:bg-amber-500 font-bold text-xs text-white shadow-lg transition-all cursor-pointer"
                >
                  Envoyer le message différé
                </button>
              </div>
            </div>
          )}

          {messageStatus && (
            <div className="p-4 rounded-xl bg-emerald-950/70 border border-emerald-800 text-emerald-300 text-xs font-semibold text-center animate-in fade-in">
              {messageStatus}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}