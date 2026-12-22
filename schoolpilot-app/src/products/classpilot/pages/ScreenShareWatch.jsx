import { useEffect, useRef, useState } from 'react';
import { connectionSettings, receivedBytes, waitForConnection } from '../screenShare/video';

// The page a student's Chromebook opens. It mounts before the staff providers,
// uses plain fetch and never reads or sends a staff sign-in.

const REPORT_MS = 5_000;
const RETRY_MS = [500, 1_000, 2_000, 4_000, 8_000];
const CLOSE_AFTER_MS = 4_000;
const NO_PICTURE_MS = 12_000;
const TICKET_KEY = 'classpilot-screen-share-ticket';

const pause = (milliseconds, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, milliseconds);
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

async function ask(step, ticket, body, signal) {
  const response = await fetch(`/api/classpilot/screen-share/watch/${step}`, {
    method: 'POST', credentials: 'omit', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ticket}` },
    body: JSON.stringify(body || {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error('refused'), { status: response.status });
  return data;
}

// The link works once. It leaves the address bar before anything else happens,
// because ClassPilot reports the address of every open tab.
function takeLink() {
  const code = window.location.hash.slice(1);
  if (code) window.history.replaceState(null, '', window.location.pathname);
  return code;
}
const readTicket = () => { try { return sessionStorage.getItem(TICKET_KEY); } catch { return null; } };
const keepTicket = (value) => {
  try { if (value) sessionStorage.setItem(TICKET_KEY, JSON.stringify(value)); else sessionStorage.removeItem(TICKET_KEY); } catch { /* This tab forgets it on reload. */ }
};

// Taken when the script loads, so a page that is drawn twice has one link.
const link = typeof window === 'undefined' ? '' : takeLink();
let opening = null;
const openLink = () => {
  opening ??= ask('open', link).then((opened) => { keepTicket(opened); return opened; })
    .catch((error) => { opening = null; throw error; });
  return opening;
};

export default function ScreenShareWatch() {
  const video = useRef(null);
  const [state, setState] = useState('connecting');

  useEffect(() => {
    const gone = new AbortController();
    const { signal } = gone;
    let peer = null, ticket = '', iceServers = [], tries = 0, nextTryAt = 0, connecting = false, connectedAt = 0, playing = false, failures = 0;

    const closePeer = () => { peer?.close(); peer = null; playing = false; };
    const finish = (next) => {
      if (signal.aborted) return;
      gone.abort(); closePeer(); keepTicket(null);
      if (video.current) video.current.srcObject = null;
      setState(next);
      // Chrome lets a page close itself while it is the only page its tab has shown.
      if (next === 'ended') setTimeout(() => window.close(), CLOSE_AFTER_MS);
    };
    // 410 means over for everyone. 401 and 403 mean over for this student.
    const over = (error) => {
      if (error.status === 410) finish('ended');
      else if ([401, 403].includes(error.status)) finish('closed');
      return signal.aborted;
    };

    async function watch() {
      if (connecting || signal.aborted || performance.now() < nextTryAt) return;
      connecting = true;
      let mine = null;
      try {
        const { offerSdp, attempt } = await ask('connect', ticket, {}, signal);
        closePeer();
        mine = peer = new RTCPeerConnection(connectionSettings(iceServers));
        mine.addEventListener('track', (event) => {
          const screen = video.current;
          if (!screen || mine !== peer) return;
          screen.srcObject = new MediaStream([event.track]);
          screen.addEventListener('playing', () => { if (mine === peer) { playing = true; tries = 0; setState('watching'); report(); } }, { once: true });
          screen.play().catch(() => {});
        });
        await mine.setRemoteDescription({ type: 'offer', sdp: offerSdp });
        await mine.setLocalDescription(await mine.createAnswer());
        await ask('answer', ticket, { attempt, answerSdp: mine.localDescription.sdp }, signal);
        await waitForConnection(mine);
        connectedAt = performance.now();
      } catch (error) {
        if (mine && mine === peer) closePeer();
        nextTryAt = performance.now() + RETRY_MS[Math.min(tries, RETRY_MS.length - 1)];
        tries += 1;
        if (!over(error)) setState(tries > 2 ? 'trouble' : 'connecting');
      } finally { connecting = false; }
    }

    async function report() {
      try {
        const bytes = peer ? await receivedBytes(peer) : 0;
        const live = await ask('report', ticket, { playing, bytes }, signal);
        failures = 0;
        if (connecting) return;
        // Connected, with the page in view, and still no picture: start over.
        const blank = peer && !playing && document.visibilityState === 'visible' && performance.now() - connectedAt > NO_PICTURE_MS;
        if (blank) tries += 1;
        if (blank || !live.connected || !peer || ['failed', 'closed'].includes(peer.connectionState)) {
          if (peer) { closePeer(); setState(tries > 2 ? 'trouble' : 'connecting'); }
          watch();
        }
      } catch (error) {
        if (signal.aborted || over(error)) return;
        failures += 1;
        if (failures > 2 && !playing) setState('trouble');
      }
    }

    async function open() {
      const kept = link ? null : JSON.parse(readTicket() || 'null');
      if (kept) ({ ticket, iceServers } = kept);
      for (let failed = 0; !ticket && !signal.aborted; failed += 1) {
        if (!link) return finish('closed');
        try {
          ({ ticket, iceServers } = await openLink());
        } catch (error) {
          if (over(error)) return undefined;
          setState(failed > 2 ? 'trouble' : 'connecting');
          await pause(RETRY_MS[Math.min(failed, RETRY_MS.length - 1)], signal);
        }
      }
      watch();
      while (!signal.aborted) {
        // A little uneven, so a class does not report in the same instant.
        await pause(tries > 0 ? 1_000 : REPORT_MS + Math.random() * 1_000, signal);
        if (!signal.aborted) await report();
      }
      return undefined;
    }
    open();
    return () => { gone.abort(); closePeer(); };
  }, []);

  const watching = state === 'watching';
  const words = {
    connecting: 'Your teacher is sharing their screen. Connecting…',
    trouble: 'Still trying to connect. Keep this page open.',
    ended: 'Your teacher stopped sharing. This page closes by itself.',
    closed: 'This shared screen is not open to you anymore. You can close this tab.',
  }[state];
  return <main className="fixed inset-0 flex items-center justify-center bg-black text-white" data-testid="screen-share-watch" data-state={state}>
    <title>Your teacher&apos;s screen</title>
    <video ref={video} muted playsInline autoPlay aria-label="Your teacher's screen"
      className={watching ? 'h-full w-full object-contain' : 'hidden'} />
    {watching
      ? <button type="button" onClick={() => video.current?.requestFullscreen?.().catch(() => {})}
        className="absolute bottom-4 right-4 rounded-md bg-black/70 px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">Full screen</button>
      : <p role="status" className="max-w-xl px-6 text-center text-2xl font-medium">{words}</p>}
  </main>;
}
