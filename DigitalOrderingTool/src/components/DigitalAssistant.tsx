import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Mic, MicOff } from 'lucide-react';
import type { Message, CartItem } from '../App';

interface DigitalAssistantProps {
  messages: Message[];
  cartItems: CartItem[];
  onAddMessage: (text: string, type: 'customer' | 'assistant') => string;
  onUpdateMessage: (id: string, patch: Partial<Pick<Message, 'text'>>) => void;
  onAddToCart: (item: Omit<CartItem, 'quantity'>) => void;
  onUpsertCartItem: (item: Omit<CartItem, 'quantity'>, quantity: number) => void;
  onUpdateQuantity: (id: string, quantity: number) => void;
  onClearCart: () => void;
}

function placeholderFor(text: string) {
  return '听到了您的想法，让我看看';
}

function extractBlock(full: string, tag: 'TALK' | 'DATA') {
  const startToken = `[${tag}]`;
  const endToken = `[/${tag}]`;
  const start = full.indexOf(startToken);
  if (start === -1) return null;
  const afterStart = start + startToken.length;
  const end = full.indexOf(endToken, afterStart);
  if (end === -1) return { content: full.slice(afterStart), complete: false };
  return { content: full.slice(afterStart, end), complete: true };
}

function findLastSentenceBoundaryIndex(s: string) {
  const re = /[。！？!?]\s*|\n+/g;
  let m: RegExpExecArray | null;
  let lastEnd = -1;
  while ((m = re.exec(s))) lastEnd = re.lastIndex;
  return lastEnd;
}

function safeJsonParse(s: string) {
  const t = String(s || '').trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit & { timeoutMs?: number } = {}) {
  const { timeoutMs = 10_000, ...rest } = init as any;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(input, { ...rest, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeName(s: string) {
  return String(s || '')
    .trim()
    .replace(/\s+/g, '')
    // common fillers/suffixes from LLM outputs
    .replace(/[的]/g, '')
    .replace(/套餐|套?餐|一份|一套|份/g, '')
    // punctuation
    .replace(/[，。！？!?,.\-—_~`'"/\\()[\]{}<>《》【】]/g, '');
}

function isSubsequence(needle: string, haystack: string) {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

export function DigitalAssistant({
  messages,
  cartItems,
  onAddMessage,
  onUpdateMessage,
  onAddToCart,
  onUpsertCartItem,
  onUpdateQuantity,
  onClearCart,
}: DigitalAssistantProps) {
  const [isListening, setIsListening] = useState(false);
  const [customerInput, setCustomerInput] = useState('');
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);
  const messagesEndRef = useRef(null as HTMLDivElement | null);
  const messagesListRef = useRef(null as HTMLDivElement | null);
  const videoRef = useRef(null as HTMLVideoElement | null);
  const audioRef = useRef(null as HTMLAudioElement | null);
  const [connectState, setConnectState] = useState('idle' as 'idle' | 'connecting' | 'connected' | 'failed');
  const pcRef = useRef(null as RTCPeerConnection | null);
  const sessionIdRef = useRef(0);
  const connectPromiseRef = useRef(null as Promise<void> | null);
  const conversationIdRef = useRef(null as string | null);
  const priceMapRef = useRef({} as Record<string, number>);
  const comboDetailsMapRef = useRef({} as Record<string, { includes?: string | null; description?: string | null }>);
  const menuLoadPromiseRef = useRef(null as Promise<void> | null);
  const [menuReady, setMenuReady] = useState(false);
  const recognitionRef = useRef(null as any);
  const lastFinalTextRef = useRef('');
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(true);

  useEffect(() => {
    if (!autoScrollEnabled) return;
    const el = messagesListRef.current;
    if (!el) return;
    // Keep the newest message in view while the user stays near bottom.
    el.scrollTop = el.scrollHeight;
  }, [messages, autoScrollEnabled]);

  useEffect(() => {
    // auto-connect LiveTalking on mount and keep until page exit
    connectLiveTalking().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop?.();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Start menu loading early, but also allow on-demand loading (see ensureMenuLoaded()).
    void ensureMenuLoaded();
  }, []);

  async function ensureMenuLoaded() {
    // Ensure we always kick off loading even if user interacts before the mount effect runs.
    if (!menuLoadPromiseRef.current) {
      menuLoadPromiseRef.current = (async () => {
        try {
          const resp = await fetch('/api/menu');
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || data?.ok === false) return;
          if (data?.priceMap && typeof data.priceMap === 'object') priceMapRef.current = data.priceMap;
          if (data?.comboDetailsMap && typeof data.comboDetailsMap === 'object') comboDetailsMapRef.current = data.comboDetailsMap;
          setMenuReady(true);
        } catch {
          // ignore (fallback: price=0)
        }
      })();
    }
    await menuLoadPromiseRef.current.catch(() => {});
  }

  function lookupPriceAndName(rawName: string) {
    const name = String(rawName || '').trim();
    if (!name) return { name: '', price: 0 };
    const map = priceMapRef.current || {};
    const direct = Number(map[name]);
    if (Number.isFinite(direct) && direct > 0) return { name, price: direct };

    const q = normalizeName(name);
    if (!q) return { name, price: 0 };

    let best: { name: string; price: number; score: number } | null = null;
    for (const k of Object.keys(map)) {
      const p = Number(map[k]);
      if (!Number.isFinite(p) || p <= 0) continue;
      const kn = normalizeName(k);
      if (!kn) continue;
      const ok = isSubsequence(q, kn) || isSubsequence(kn, q);
      if (!ok) continue;
      const score = 1000 - Math.abs(kn.length - q.length); // prefer closer length
      if (!best || score > best.score) best = { name: k, price: p, score };
    }
    if (best) return { name: best.name, price: best.price };
    return { name, price: 0 };
  }

  // Once menu is ready, keep cart item prices in sync (especially for items added before menu load finished).
  useEffect(() => {
    if (!menuReady) return;
    if (!cartItems || cartItems.length === 0) return;
    const map = priceMapRef.current || {};
    const comboMap = comboDetailsMapRef.current || {};
    for (const c of cartItems) {
      const name = String(c?.name || '').trim();
      if (!name) continue;
      const { name: matchedName, price: mapped } = lookupPriceAndName(name);
      if (!Number.isFinite(mapped) || mapped <= 0) continue;
      const nextDetails =
        (comboMap[matchedName]?.includes && String(comboMap[matchedName]?.includes).trim()) ||
        undefined;
      const shouldUpdatePrice = !Number.isFinite(Number(c.price)) || Number(c.price) !== mapped;
      const shouldUpdateDetails = !c.details && !!nextDetails;
      const shouldUpdateName = matchedName && matchedName !== c.name;
      if (!shouldUpdatePrice && !shouldUpdateDetails && !shouldUpdateName) continue;
      onUpsertCartItem(
        {
          id: matchedName || c.id,
          name: matchedName || c.name,
          image: c.image,
          price: mapped,
          ...(nextDetails ? { details: nextDetails } : {}),
        },
        c.quantity
      );
    }
  }, [menuReady, cartItems, onUpsertCartItem]);

  async function negotiate() {
    const pc = pcRef.current;
    if (!pc) throw new Error('pc not ready');
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const check = () => {
        if (pc.iceGatheringState === 'complete') {
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', check);
    });

    let resp: Response;
    try {
      resp = await fetch('/api/livetalking/offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: pc.localDescription?.sdp, type: pc.localDescription?.type }),
      });
    } catch (e: any) {
      throw new Error(`fetch failed: /api/livetalking/offer (${e?.message || 'network error'})`);
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data?.ok === false) throw new Error(data?.error || 'offer failed');
    sessionIdRef.current = Number(data.sessionid) || 0;
    await pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
  }

  async function connectLiveTalking() {
    if (connectPromiseRef.current) return await connectPromiseRef.current;
    if (pcRef.current && pcRef.current.connectionState === 'connected') return;

    setConnectState('connecting');
    const p = (async () => {
      const pc = new RTCPeerConnection({ sdpSemantics: 'unified-plan' } as any);
      pcRef.current = pc;
      if (videoRef.current) videoRef.current.muted = true;

      pc.addEventListener('track', async (evt) => {
        const stream = (evt.streams && evt.streams[0]) ? evt.streams[0] : new MediaStream([evt.track]);
        if (evt.track.kind === 'video' && videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        if (evt.track.kind === 'audio' && audioRef.current) {
          audioRef.current.srcObject = stream;
          audioRef.current.muted = false;
          audioRef.current.volume = 1;
          await audioRef.current.play().then(
            () => setNeedsAudioUnlock(false),
            () => setNeedsAudioUnlock(true)
          );
        }
      });
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'connected') setConnectState('connected');
        else if (pc.connectionState === 'failed') setConnectState('failed');
      });
      await negotiate();
      setConnectState('connected');
    })();

    connectPromiseRef.current = p.finally(() => {
      connectPromiseRef.current = null;
    });
    return await connectPromiseRef.current;
  }

  function resetLiveTalking() {
    try {
      pcRef.current?.close?.();
    } catch {
      // ignore
    }
    pcRef.current = null;
    sessionIdRef.current = 0;
    connectPromiseRef.current = null;
    setConnectState('idle');
  }

  async function liveSay(text: string, interrupt = true) {
    const t = String(text || '').trim();
    if (!t) return;
    await connectLiveTalking();
    const sessionid = sessionIdRef.current;
    if (!sessionid) throw new Error('invalid session');
    let resp: Response;
    try {
      resp = await fetch('/api/livetalking/human', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: t, type: 'echo', interrupt, sessionid }),
      });
    } catch (e: any) {
      throw new Error(`fetch failed: /api/livetalking/human (${e?.message || 'network error'})`);
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data?.ok === false) throw new Error(data?.error || 'human failed');
    if (data?.code === -1) throw new Error(data?.msg || 'invalid session');
  }

  async function safeLiveSay(text: string, interrupt = true) {
    try {
      await liveSay(text, interrupt);
    } catch (e: any) {
      const msg = String(e?.message || e || '');
      // Common cases: session invalid, LiveTalking not reachable, or transient network failure.
      if (/invalid session|fetch failed: \/api\/livetalking\//i.test(msg)) {
        resetLiveTalking();
        // Retry once after reset.
        try {
          await liveSay(text, interrupt);
          return;
        } catch {
          // fall through to swallow
        }
      }
      // Swallow: voice/video is best-effort; don't fail the whole turn.
      onAddMessage(`（语音播放失败，但文本已返回）${msg ? `：${msg}` : ''}`, 'assistant');
    }
  }

  async function runDifyStream(
    query: string,
    onPartialTalk?: (t: string) => void,
    speakGate?: Promise<any>
  ) {
    let resp: Response;
    try {
      resp = await fetch('/api/dify/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, conversation_id: conversationIdRef.current }),
      });
    } catch (e: any) {
      throw new Error(`fetch failed: /api/dify/stream (${e?.message || 'network error'})`);
    }
    if (!resp.ok) throw new Error(`dify stream http ${resp.status}`);
    const reader = resp.body?.getReader?.();
    if (!reader) throw new Error('no stream body');

    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let full = '';
    let talkSentLen = 0;
    let talkCompleteText = '';
    let dataCompleteObj: any = null;
    let didSpeak = false;
    let gate = speakGate ? speakGate.catch(() => {}) : null;

    const nextBoundary = (s: string) => {
      const n1 = s.indexOf('\n\n');
      const n2 = s.indexOf('\r\n\r\n');
      if (n1 === -1) return n2 === -1 ? null : { idx: n2, sepLen: 4 };
      if (n2 === -1) return { idx: n1, sepLen: 2 };
      return n1 < n2 ? { idx: n1, sepLen: 2 } : { idx: n2, sepLen: 4 };
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      while (true) {
        const b = nextBoundary(buf);
        if (!b) break;
        const rawEvent = buf.slice(0, b.idx);
        buf = buf.slice(b.idx + b.sepLen);

        const lines = rawEvent
          .split(/\r?\n/)
          .map((l) => l.replace(/\r$/, '').trimEnd())
          .filter(Boolean);

        let eventName: string | null = null;
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        const dataStr = dataLines.join('\n');
        if (dataStr === '[DONE]') break;

        let obj: any = null;
        try {
          obj = JSON.parse(dataStr);
        } catch {
          obj = null;
        }
        if (eventName === 'error' && obj?.error) throw new Error(obj.error);

        if (obj?.conversation_id && typeof obj.conversation_id === 'string') {
          conversationIdRef.current = obj.conversation_id;
        }

        if (eventName === 'answer' && typeof obj?.answer === 'string') {
          full += obj.answer;

          const talk = extractBlock(full, 'TALK');
          if (talk) {
            const talkNow = talk.content.trimStart();
            onPartialTalk?.(talkNow);
            const delta = talkNow.slice(talkSentLen);
            const boundaryEnd = findLastSentenceBoundaryIndex(delta);
            if (boundaryEnd !== -1 && boundaryEnd > 0) {
              const chunk = delta.slice(0, boundaryEnd).trim();
              if (chunk) {
                if (!didSpeak && gate) {
                  await gate;
                  gate = null;
                }
                didSpeak = true;
                await liveSay(chunk, talkSentLen === 0);
              }
              talkSentLen += boundaryEnd;
            } else if (talk.complete) {
              const tail = delta.trim();
              if (tail) {
                if (!didSpeak && gate) {
                  await gate;
                  gate = null;
                }
                didSpeak = true;
                await liveSay(tail, talkSentLen === 0);
              }
              talkSentLen = talkNow.length;
              talkCompleteText = talkNow.trim();
            }
          } else {
            // If workflow doesn't wrap in [TALK], still stream something into chat UI.
            const dataBlock = extractBlock(full, 'DATA');
            let base = full;
            if (dataBlock) {
              const startToken = '[DATA]';
              const endToken = '[/DATA]';
              const s = base.indexOf(startToken);
              const e = base.indexOf(endToken, s + startToken.length);
              if (s !== -1 && e !== -1) base = (base.slice(0, s) + base.slice(e + endToken.length)).trim();
            }
            base = base.replace(/\[\/?(TALK|DATA)\]/g, '').trim();
            if (base) onPartialTalk?.(base);
          }

          const data = extractBlock(full, 'DATA');
          if (data && data.complete) {
            const parsed = safeJsonParse(data.content);
            if (parsed) dataCompleteObj = parsed;
          }
        }
      }
    }

    // Fallback: if workflow does not wrap content in [TALK], use the whole answer (minus DATA block).
    if (!talkCompleteText) {
      const dataBlock = extractBlock(full, 'DATA');
      let base = full;
      if (dataBlock) {
        const startToken = '[DATA]';
        const endToken = '[/DATA]';
        const s = base.indexOf(startToken);
        const e = base.indexOf(endToken, s + startToken.length);
        if (s !== -1 && e !== -1) base = (base.slice(0, s) + base.slice(e + endToken.length)).trim();
      }
      // If answer still contains tags, strip the wrappers.
      base = base.replace(/\[\/?(TALK|DATA)\]/g, '').trim();
      talkCompleteText = base;
    }

    return { talk: talkCompleteText, data: dataCompleteObj, didSpeak };
  }

  function supportsSpeechRecognition() {
    const w: any = window as any;
    return typeof w !== 'undefined' && (typeof w.SpeechRecognition === 'function' || typeof w.webkitSpeechRecognition === 'function');
  }

  async function tryUnlockAudio() {
    const el = audioRef.current;
    if (!el) return;
    el.muted = false;
    el.volume = 1;
    try {
      await el.play();
      setNeedsAudioUnlock(false);
    } catch {
      setNeedsAudioUnlock(true);
    }
  }

  async function ensureBackendReady() {
    // When the browser shows "fetch failed", it's usually that the node server (8787) is unreachable/crashed.
    // Probe quickly so we can surface a clearer message.
    try {
      const resp = await fetchWithTimeout('/api/health', { method: 'GET', timeoutMs: 1500 });
      return resp.ok;
    } catch {
      return false;
    }
  }

  const sendText = (rawText: string) => {
    const q = String(rawText || '').trim();
    if (!q) return;
    void tryUnlockAudio();

    onAddMessage(q, 'customer');
    setCustomerInput('');
    const assistantMsgId = onAddMessage('', 'assistant');

    (async () => {
      let hasAnyText = false;
      try {
        const ok = await ensureBackendReady();
        if (!ok) {
          onUpdateMessage(assistantMsgId, { text: '后端服务不可达（fetch failed）。请确认 `npm run dev`（node server.mjs）正在 8787 端口运行。' });
          return;
        }
        await ensureMenuLoaded();
        // Start placeholder speech AND Dify request in parallel.
        // Gate: don't let the first real answer interrupt the placeholder audio, but do stream text into UI immediately.
        const placeholderP = safeLiveSay(placeholderFor(q), true);

        const { talk, data, didSpeak } = await runDifyStream(
          q,
          (partial) => {
            hasAnyText = true;
            onUpdateMessage(assistantMsgId, { text: partial });
          },
          placeholderP
        );
        if (talk) {
          hasAnyText = true;
          onUpdateMessage(assistantMsgId, { text: talk });
        }
        // IMPORTANT: apply cart data even if LiveTalking fails.
        if (data) await applyCartData(data);
        // Speak best-effort (never fail the whole request).
        if (talk && !didSpeak) await safeLiveSay(talk, true);
      } catch (e: any) {
        // If we already showed partial/final text, don't overwrite it with a generic failure.
        if (!hasAnyText) {
          onUpdateMessage(assistantMsgId, { text: `抱歉，处理失败：${e?.message || 'unknown'}` });
        } else {
          onAddMessage(`（本次请求后续步骤失败）${e?.message || 'unknown'}`, 'assistant');
        }
      }
    })();
  };

  async function applyCartData(data: any) {
    await ensureMenuLoaded();
    const action = String(data?.action_type || 'ADD').toUpperCase();
    const items = data?.cart_data?.items;
    if (!Array.isArray(items)) return;

    if (action === 'CLEAR') {
      onClearCart();
      return;
    }

    for (const it of items) {
      const name = String(it?.name || '').trim();
      if (!name) continue;
      const qty = Number(it?.quantity ?? 1);
      const q = Number.isFinite(qty) ? qty : 1;
      const { name: matchedName, price } = lookupPriceAndName(name);
      const comboDetails = comboDetailsMapRef.current[matchedName];
      const details =
        (comboDetails?.includes && String(comboDetails.includes).trim()) ||
        undefined;
      const item: Omit<CartItem, 'quantity'> = {
        id: matchedName || name,
        name: matchedName || name,
        price,
        image: 'https://images.unsplash.com/photo-1604908176997-125f25cc500e?w=400',
        ...(details ? { details } : {}),
      };

      if (action === 'SET') {
        onUpsertCartItem(item, q);
      } else if (action === 'REMOVE') {
        const current = cartItems.find((c) => c.id === item.id)?.quantity ?? 0;
        onUpdateQuantity(item.id, Math.max(0, current - q));
      } else {
        // ADD default: call addToCart q times (keeps logic compatible)
        for (let i = 0; i < q; i++) onAddToCart(item);
      }
    }
  }

  const handleSpeak = () => {
    void tryUnlockAudio();
    if (isListening) {
      try {
        recognitionRef.current?.stop?.();
      } catch {
        // ignore
      }
      return;
    }
    if (!supportsSpeechRecognition()) {
      onAddMessage('当前浏览器不支持语音识别（SpeechRecognition）。请使用 Chrome，或改用文本输入。', 'assistant');
      return;
    }
    setIsListening(true);
    setCustomerInput('');
    lastFinalTextRef.current = '';

    const SR: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const recognition = new SR();
    recognitionRef.current = recognition;
    recognition.lang = 'zh-CN';
    // continuous + interimResults => update text while speaking (streaming transcription)
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event: any) => {
      let finalText = '';
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript || '';
        if (res.isFinal) finalText += text;
        else interim += text;
      }
      if (finalText) lastFinalTextRef.current += finalText;
      const shown = `${lastFinalTextRef.current}${interim}`.trim();
      if (shown) setCustomerInput(shown);
    };
    // Stop soon after user stops speaking so we can finalize quickly.
    recognition.onspeechend = () => {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    };
    recognition.onerror = (e: any) => {
      setIsListening(false);
      const msg = String(e?.error || 'speech recognition error');
      onAddMessage(`语音识别失败：${msg}`, 'assistant');
    };
    recognition.onend = () => {
      setIsListening(false);
      const text = lastFinalTextRef.current.trim();
      if (text) {
        setCustomerInput(text);
        sendText(text);
      }
    };

    try {
      recognition.start();
    } catch {
      setIsListening(false);
    }
  };

  const handleSendMessage = () => {
    sendText(customerInput);
  };

  const handleMessagesScroll = () => {
    const el = messagesListRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScrollEnabled(distanceToBottom < 16);
  };

  return (
    <div className="flex-1 flex flex-col p-8">
      {/* 数字人视频区域 */}
      <div className="relative w-full aspect-video bg-gradient-to-br from-gray-900 to-gray-800 rounded-3xl overflow-hidden shadow-2xl mb-6">
        <video
          className="w-full h-full object-cover"
          ref={videoRef}
          autoPlay
          muted
          playsInline
          poster="https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=800"
        />
        <audio ref={audioRef} autoPlay />
        <div className="absolute left-4 top-4 rounded-full px-3 py-1 text-xs bg-black/40 text-white">
          {connectState === 'connected' ? 'LIVE' : connectState === 'connecting' ? '连接中…' : '未连接'}
        </div>

        {needsAudioUnlock && (
          <div className="absolute right-4 top-4">
            <button
              onClick={() => void tryUnlockAudio()}
              className="rounded-full px-3 py-1 text-xs bg-orange-500 text-white hover:bg-orange-600"
            >
              点击开启声音
            </button>
          </div>
        )}
        
        {/* 说话指示器 */}
        <AnimatePresence>
          {isListening && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-red-500/20 flex items-center justify-center"
            >
              <motion.div
                animate={{ scale: [1, 1.2, 1] }}
                transition={{ repeat: Infinity, duration: 1 }}
                className="w-20 h-20 bg-red-500 rounded-full flex items-center justify-center"
              >
                <Mic className="w-10 h-10 text-white" />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 对话区域 */}
      <div className="flex-1 bg-white rounded-3xl shadow-xl p-6 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl text-gray-800">对话记录</h2>
          <div className="text-xs text-gray-500">共 {messages.length} 条</div>
        </div>
        
        <div
          ref={messagesListRef}
          onScroll={handleMessagesScroll}
          className="h-[220px] overflow-y-auto space-y-4 mb-4 pr-2"
        >
          {messages.length === 0 ? (
            <div className="h-full flex items-center justify-center text-gray-400 text-sm">
              暂无对话，点击麦克风说一句试试
            </div>
          ) : (
            messages.map((message) => (
            <motion.div
              key={message.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className={`flex ${message.type === 'customer' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[70%] px-4 py-3 rounded-2xl ${
                  message.type === 'customer'
                    ? 'bg-orange-500 text-white'
                    : 'bg-gray-100 text-gray-800'
                }`}
              >
                <p>{message.text}</p>
              </div>
            </motion.div>
            ))
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* 输入区域 */}
        <div className="flex gap-3">
          <input
            type="text"
            value={customerInput}
            onChange={(e) => setCustomerInput(e.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleSendMessage()}
            placeholder="输入您想说的话或菜品名称..."
            className="flex-1 px-4 py-3 border-2 border-gray-200 rounded-full focus:outline-none focus:border-orange-500"
          />
          
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={handleSpeak}
            className={`w-14 h-14 rounded-full flex items-center justify-center ${
              isListening
                ? 'bg-red-500 text-white'
                : 'bg-orange-500 text-white hover:bg-orange-600'
            }`}
          >
            {isListening ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </motion.button>

          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={handleSendMessage}
            className="px-6 py-3 bg-orange-500 text-white rounded-full hover:bg-orange-600"
          >
            发送
          </motion.button>
        </div>
      </div>
    </div>
  );
}
