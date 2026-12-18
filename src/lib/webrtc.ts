import phpApi from '@/src/lib/phpClient';

export type SignalType =
  | 'call-request'
  | 'call-request-received'
  | 'call-accepted'
  | 'call-rejected'
  | 'call-ended'
  | 'offer'
  | 'answer'
  | 'ice-candidate'
  | 'peer-ready'
  | 'ambience-changed'
  | 'whiteboard-control'
  | 'whiteboard-event'
  | 'files-updated';

export type SignalData = {
  type: SignalType;
  sender: string;
  target: string;
  callId?: string;
  payload?: unknown;
  ambience?: string;
  callType?: 'audio' | 'video';
};

const callRequestReceiptListeners = new Set<(signal: SignalData) => void>();

export function subscribeToCallRequestReceipts(onReceipt: (signal: SignalData) => void) {
  callRequestReceiptListeners.add(onReceipt);
  return () => callRequestReceiptListeners.delete(onReceipt);
}

export const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 2,
};

export async function getCallIceServers(): Promise<RTCIceServer[]> {
  const iceServers = [...(ICE_SERVERS.iceServers ?? [])];
  if (!process.env.NEXT_PUBLIC_PHP_API_URL) return iceServers;

  const turnConfig = await phpApi.webrtc.getTurnCredentials();
  if (!Array.isArray(turnConfig.iceServers) || turnConfig.iceServers.length === 0) {
    throw new Error('Le backend n’a fourni aucun serveur TURN.');
  }

  return [...iceServers, ...turnConfig.iceServers];
}

type SignalCallback = (data: SignalData) => void;
type SubscribedCallback = () => void;

interface PhpSignalHub {
  listeners: Set<SignalCallback>;
  active: boolean;
  polling: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  triggerPoll: () => void;
}

const phpSignalHubs = new Map<string, PhpSignalHub>();

interface PhpPresenceHub {
  listeners: Set<(onlineUsers: Set<string>) => void>;
  active: boolean;
  polling: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  lastOnlineSet: Set<string>;
}

const phpPresenceHubs = new Map<string, PhpPresenceHub>();
let currentSignalPollingInterval = 1000;

export function setSignalPollingMode(mode: 'fast' | 'normal') {
  currentSignalPollingInterval = mode === 'fast' ? 300 : 1000;
  triggerImmediateSignalPoll();
}

export function triggerImmediateSignalPoll() {
  phpSignalHubs.forEach((hub) => hub.triggerPoll());
}

export function subscribeToSignals(
  userEmail: string,
  onSignalReceived: (data: SignalData) => void,
  onSubscribed?: SubscribedCallback
) {
  const cleanKey = userEmail.toLowerCase().trim();
  let hub = phpSignalHubs.get(cleanKey);

  if (!hub) {
    const newHub: PhpSignalHub = {
      listeners: new Set(),
      active: true,
      polling: false,
      timer: null,
      triggerPoll: () => schedulePoll(newHub, 0),
    };
    hub = newHub;
    phpSignalHubs.set(cleanKey, hub);
    schedulePoll(hub, 0);
  }

  hub.listeners.add(onSignalReceived);
  onSubscribed?.();

  return () => {
    const currentHub = phpSignalHubs.get(cleanKey);
    if (!currentHub) return;
    currentHub.listeners.delete(onSignalReceived);
    if (currentHub.listeners.size === 0) {
      currentHub.active = false;
      if (currentHub.timer) clearTimeout(currentHub.timer);
      phpSignalHubs.delete(cleanKey);
    }
  };
}

function schedulePoll(hub: PhpSignalHub, delay: number) {
  if (!hub.active || hub.polling) return;
  if (hub.timer) clearTimeout(hub.timer);
  hub.timer = setTimeout(() => void pollSignals(hub), delay);
}

async function pollSignals(hub: PhpSignalHub) {
  if (!hub.active || hub.polling) return;
  hub.polling = true;
  let receivedSignals = false;

  try {
    const data = await phpApi.webrtc.pollSignals();
    if (hub.active && Array.isArray(data.signals)) {
      receivedSignals = data.signals.length > 0;
      for (const signal of data.signals) {
        hub.listeners.forEach((listener) => {
          try {
            listener(signal as SignalData);
          } catch (error) {
            console.error('Erreur listener signal PHP :', error);
          }
        });
        if (signal.type === 'call-request-received') {
          callRequestReceiptListeners.forEach((listener) => listener(signal as SignalData));
        }
      }
    }
  } catch (error) {
    console.warn('Erreur lors de la lecture des signaux PHP :', error);
  } finally {
    hub.polling = false;
    if (hub.active) {
      const interval = receivedSignals
        ? Math.min(250, currentSignalPollingInterval)
        : currentSignalPollingInterval;
      schedulePoll(hub, interval);
    }
  }
}

export async function sendSignal(targetEmail: string, signal: SignalData): Promise<boolean> {
  try {
    const response = await phpApi.webrtc.sendSignal(targetEmail, signal);
    triggerImmediateSignalPoll();
    return response.success;
  } catch (error) {
    console.error('Erreur envoi signal WebRTC PHP :', error);
    return false;
  }
}

export function sendCallRequestUntilReceived(
  targetEmail: string,
  signal: SignalData,
  maxWaitMs = 15000,
  retryIntervalMs = 1200
): Promise<boolean> {
  if (signal.type !== 'call-request' || !signal.callId) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    let finished = false;
    let sending = false;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setInterval> | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;

    const finish = (received: boolean) => {
      if (finished) return;
      finished = true;
      if (retryTimer) clearInterval(retryTimer);
      if (timeout) clearTimeout(timeout);
      unsubscribe?.();
      resolve(received);
    };

    const transmit = async () => {
      if (finished || sending || attempts >= 12) return;
      sending = true;
      attempts += 1;
      try {
        const sent = await sendSignal(targetEmail, signal);
        if (!sent && attempts >= 12) finish(false);
      } finally {
        sending = false;
      }
    };

    unsubscribe = subscribeToCallRequestReceipts((reply) => {
      if (
        reply.type === 'call-request-received'
        && reply.callId === signal.callId
        && reply.sender.toLowerCase() === targetEmail.toLowerCase()
        && reply.target.toLowerCase() === signal.sender.toLowerCase()
      ) {
        finish(true);
      }
    });

    void transmit();
    retryTimer = setInterval(() => void transmit(), retryIntervalMs);
    timeout = setTimeout(() => finish(false), maxWaitMs);
  });
}

export function subscribeToPresence(
  myEmail: string,
  onPresenceUpdate: (onlineUsers: Set<string>) => void
) {
  const cleanMyEmail = myEmail.toLowerCase().trim();
  let hub = phpPresenceHubs.get(cleanMyEmail);

  if (!hub) {
    const newHub: PhpPresenceHub = {
      listeners: new Set(),
      active: true,
      polling: false,
      timer: null,
      lastOnlineSet: new Set([cleanMyEmail]),
    };
    hub = newHub;
    phpPresenceHubs.set(cleanMyEmail, hub);
    void pollPresence(cleanMyEmail, hub);
  }

  hub.listeners.add(onPresenceUpdate);
  onPresenceUpdate(new Set(hub.lastOnlineSet));

  return () => {
    const currentHub = phpPresenceHubs.get(cleanMyEmail);
    if (!currentHub) return;
    currentHub.listeners.delete(onPresenceUpdate);
    if (currentHub.listeners.size === 0) {
      currentHub.active = false;
      if (currentHub.timer) clearTimeout(currentHub.timer);
      phpPresenceHubs.delete(cleanMyEmail);
    }
  };
}

async function pollPresence(email: string, hub: PhpPresenceHub) {
  if (!hub.active || hub.polling) return;
  hub.polling = true;

  try {
    const data = await phpApi.webrtc.getPresence();
    if (hub.active && Array.isArray(data.online_users)) {
      const onlineUsers = new Set(data.online_users.map((item) => item.toLowerCase().trim()));
      onlineUsers.add(email);
      hub.lastOnlineSet = onlineUsers;
      hub.listeners.forEach((listener) => {
        try {
          listener(new Set(onlineUsers));
        } catch (error) {
          console.warn('Erreur listener présence PHP :', error);
        }
      });
    }
  } catch (error) {
    console.warn('Erreur lors de la lecture de la présence PHP :', error);
  } finally {
    hub.polling = false;
    if (hub.active) {
      hub.timer = setTimeout(() => void pollPresence(email, hub), 2000);
    }
  }
}
