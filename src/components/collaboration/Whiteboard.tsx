'use client';

import { useRef, useEffect, useState, useCallback } from 'react';
import { sendSignal, subscribeToSignals } from '@/src/lib/webrtc';

type WhiteboardProps = {
  callId: string;
  senderEmail: string;
  peerEmail: string;
  isInitiator: boolean;
};

type DrawSegment = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  drawColor: string;
};

export function Whiteboard({ callId, senderEmail, peerEmail, isInitiator }: WhiteboardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pendingSegmentsRef = useRef<DrawSegment[]>([]);
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [isChannelReady, setIsChannelReady] = useState(false);
  const [color, setColor] = useState('#6366f1');
  const [callerText, setCallerText] = useState('');
  const [calleeText, setCalleeText] = useState('');

  const drawSegment = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      segmentColor: string
    ) => {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = segmentColor;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.stroke();
    },
    []
  );

  const sendEvent = useCallback((event: string, payload?: Record<string, unknown>) => {
    return sendSignal(peerEmail, {
      type: 'whiteboard-event',
      sender: senderEmail,
      target: peerEmail,
      callId,
      payload: { event, ...payload },
    });
  }, [callId, peerEmail, senderEmail]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const unsubscribe = subscribeToSignals(senderEmail, (signal) => {
      if (
        signal.type !== 'whiteboard-event'
        || signal.callId !== callId
        || signal.sender.toLowerCase() !== peerEmail.toLowerCase()
        || signal.target.toLowerCase() !== senderEmail.toLowerCase()
        || !signal.payload
        || typeof signal.payload !== 'object'
      ) return;

      const payload = signal.payload as Record<string, unknown>;
      if (payload.event === 'draw-batch' && Array.isArray(payload.segments)) {
        for (const item of payload.segments.slice(0, 100)) {
          if (!item || typeof item !== 'object') continue;
          const segment = item as Record<string, unknown>;
          const coordinates = [segment.x0, segment.y0, segment.x1, segment.y1];
          if (!coordinates.every((value) => typeof value === 'number' && Number.isFinite(value))) continue;
          const drawColor = typeof segment.drawColor === 'string' && /^#[\da-f]{6}$/i.test(segment.drawColor)
            ? segment.drawColor
            : '#6366f1';
          drawSegment(
            ctx,
            segment.x0 as number,
            segment.y0 as number,
            segment.x1 as number,
            segment.y1 as number,
            drawColor
          );
        }
      } else if (payload.event === 'text-area-update' && typeof payload.value === 'string') {
        if (payload.side === 'caller') setCallerText(payload.value.slice(0, 3000));
        if (payload.side === 'callee') setCalleeText(payload.value.slice(0, 3000));
      } else if (payload.event === 'clear') {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }, () => setIsChannelReady(true));

    return () => {
      unsubscribe();
      setIsChannelReady(false);
      if (sendTimerRef.current) clearTimeout(sendTimerRef.current);
      if (textTimerRef.current) clearTimeout(textTimerRef.current);
      sendTimerRef.current = null;
      textTimerRef.current = null;
      pendingSegmentsRef.current = [];
    };
  }, [callId, drawSegment, peerEmail, senderEmail]);

  const flushPendingSegments = useCallback(() => {
    sendTimerRef.current = null;
    const segments = pendingSegmentsRef.current.splice(0, 100);
    if (segments.length > 0) void sendEvent('draw-batch', { segments });
  }, [sendEvent]);

  const getCanvasPosition = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const updateSharedText = (side: 'caller' | 'callee', value: string) => {
    const cleanText = value.slice(0, 3000);
    if (side === 'caller') setCallerText(cleanText);
    else setCalleeText(cleanText);

    if (textTimerRef.current) clearTimeout(textTimerRef.current);
    textTimerRef.current = setTimeout(() => {
      textTimerRef.current = null;
      void sendEvent('text-area-update', { side, value: cleanText });
    }, 200);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isChannelReady) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const position = getCanvasPosition(canvas, event.clientX, event.clientY);
    setIsDrawing(true);
    canvas.setPointerCapture(event.pointerId);
    canvas.dataset.lastX = position.x.toString();
    canvas.dataset.lastY = position.y.toString();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing || !isChannelReady) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const position = getCanvasPosition(canvas, event.clientX, event.clientY);
    const segment: DrawSegment = {
      x0: parseFloat(canvas.dataset.lastX || '0'),
      y0: parseFloat(canvas.dataset.lastY || '0'),
      x1: position.x,
      y1: position.y,
      drawColor: color,
    };

    drawSegment(ctx, segment.x0, segment.y0, segment.x1, segment.y1, color);
    pendingSegmentsRef.current.push(segment);
    canvas.dataset.lastX = position.x.toString();
    canvas.dataset.lastY = position.y.toString();

    if (pendingSegmentsRef.current.length >= 100) {
      if (sendTimerRef.current) clearTimeout(sendTimerRef.current);
      flushPendingSegments();
    } else if (!sendTimerRef.current) {
      sendTimerRef.current = setTimeout(flushPendingSegments, 50);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    setIsDrawing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const clearBoard = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    void sendEvent('clear');
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4 shadow-xl">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-200">Tableau partagé</h3>
        <div className="flex items-center gap-3">
          <input
            type="color"
            value={color}
            onChange={(event) => setColor(event.target.value)}
            className="w-8 h-8 rounded border-none cursor-pointer bg-transparent"
            title="Choisir la couleur"
          />
          <button
            onClick={clearBoard}
            disabled={!isChannelReady}
            className="px-3 py-1.5 text-xs font-medium text-red-400 border border-red-800/60 bg-red-950/40 hover:bg-red-900/60 rounded-lg transition-colors"
          >
            Effacer
          </button>
        </div>
      </div>

      {!isChannelReady && (
        <p className="text-xs text-slate-400" role="status">
          Connexion au tableau partagé via PHP…
        </p>
      )}

      <div className="relative w-full">
        <canvas
          ref={canvasRef}
          width={600}
          height={350}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`block w-full bg-slate-950 rounded-xl border border-slate-800 touch-none ${!isChannelReady ? 'cursor-wait opacity-60' : 'cursor-crosshair'}`}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="min-w-0 space-y-1.5">
          <span className="block text-sm font-semibold text-slate-200">
            Appelé {isInitiator ? '(correspondant)' : '(vous)'}
          </span>
          <textarea
            value={calleeText}
            onChange={(event) => updateSharedText('callee', event.target.value)}
            readOnly={isInitiator || !isChannelReady}
            maxLength={3000}
            rows={5}
            placeholder={isInitiator ? 'Le texte de votre correspondant apparaîtra ici.' : 'Écrivez ici…'}
            aria-label="Zone de texte de l’appelé"
            className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 p-3 text-base leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none read-only:cursor-default read-only:bg-slate-950/70 sm:text-lg"
          />
        </label>
        <label className="min-w-0 space-y-1.5 md:border-l md:border-slate-700 md:pl-3">
          <span className="block text-sm font-semibold text-slate-200">
            Appelant {isInitiator ? '(vous)' : '(correspondant)'}
          </span>
          <textarea
            value={callerText}
            onChange={(event) => updateSharedText('caller', event.target.value)}
            readOnly={!isInitiator || !isChannelReady}
            maxLength={3000}
            rows={5}
            placeholder={isInitiator ? 'Écrivez ici…' : 'Le texte de votre correspondant apparaîtra ici.'}
            aria-label="Zone de texte de l’appelant"
            className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 p-3 text-base leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none read-only:cursor-default read-only:bg-slate-950/70 sm:text-lg"
          />
        </label>
      </div>
    </div>
  );
}
