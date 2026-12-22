// The teacher's side of Share my screen, with no React in it. One share at a
// time, kept above the pages, so moving round ClassPilot does not end it.
import { chooseScreen, connectionSettings, offerScreen, waitForConnection } from './video.js';

const HEARTBEAT_MS = 5_000;
const ANSWER_MS = 10_000;
// The server ends a share it has not heard from for 45 seconds. This page lets
// go first, so nobody is left watching something the teacher thinks is over.
const GIVE_UP_MS = 40_000;

export const IDLE = Object.freeze({ status: 'idle' });

const ENDED = {
  stopped: 'You stopped sharing your screen.',
  replaced: 'Sharing stopped here because you started sharing somewhere else.',
  class_ended: 'Sharing stopped because class ended.',
  time_limit: 'Sharing stopped at its time limit. You can share again.',
  data_limit: "Sharing stopped. Your school has used this month's screen sharing.",
  lost: 'The connection was lost, so sharing stopped. You can share again.',
};

const problem = (message, code) => Object.assign(new Error(message), { code });
const plain = (error, fallback) => {
  const { status, data } = error?.response || {};
  return typeof data?.error === 'string' && (status < 500 || status === 503) ? data.error : fallback;
};

export function createTeacherShare(request) {
  let state = IDLE;
  let live = null; // { stream, peer, shareId, schoolId, timer, heardAt, sentAt }
  const listeners = new Set();
  const set = (next) => { state = next; for (const listener of listeners) listener(); };
  const post = (share, step, body = {}, config = {}) => request('POST',
    `/classpilot/screen-shares${step}`, body, { ...config, headers: { 'X-School-Id': share.schoolId } });

  function letGo() {
    const share = live;
    live = null;
    if (!share) return null;
    clearTimeout(share.timer);
    // Stopping the capture ends the picture for everyone, whatever else fails.
    for (const track of share.stream.getTracks()) track.stop();
    share.peer?.close();
    return share;
  }

  async function tellServer(share, config) {
    if (!share?.shareId) return;
    for (let tries = 0; tries < 3; tries += 1) {
      try { await post(share, `/${share.shareId}/stop`, {}, config); return; } catch (error) {
        if (error?.response && error.response.status < 500) return;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  function end(because) {
    const share = letGo();
    if (!share) return Promise.resolve();
    set({ status: 'ended', message: ENDED[because] || ENDED.lost });
    return tellServer(share);
  }

  async function heartbeat(share) {
    if (share !== live) return;
    const askedAt = performance.now();
    try {
      const answer = await post(share, `/${share.shareId}/heartbeat`, {}, { timeout: ANSWER_MS });
      if (share !== live) return;
      share.heardAt = performance.now();
      if (answer.state === 'ended') {
        letGo();
        set({ status: 'ended', message: ENDED[answer.endedBecause] || ENDED.lost });
        return;
      }
      // An answer that set off before the latest send does not know those students yet.
      set({ ...state, secondsLeft: answer.secondsLeft,
        watching: { ...(share.sentAt > askedAt ? state.watching : {}),
          ...Object.fromEntries(answer.students.map((row) => [row.studentId, row.status])) } });
    } catch (error) {
      if (share !== live) return;
      const refused = [401, 403, 404, 409, 410].includes(error?.response?.status);
      if (refused || performance.now() - share.heardAt > GIVE_UP_MS) { void end('lost'); return; }
    }
    share.timer = setTimeout(() => heartbeat(share), HEARTBEAT_MS);
  }

  async function show(share, students) {
    const { students: results } = await post(share, `/${share.shareId}/students`,
      { studentIds: students.map((student) => student.studentId) });
    if (share !== live) return results;
    const people = new Map([...(state.people || []), ...students].map((person) => [person.studentId, person]));
    const unavailable = { ...state.unavailable }, watching = { ...state.watching };
    for (const { studentId, status, reason } of results) {
      delete unavailable[studentId];
      if (status === 'unavailable') { unavailable[studentId] = reason || 'Offline'; delete watching[studentId]; }
      else watching[studentId] = status === 'watching' ? 'watching' : 'not_opened';
    }
    share.sentAt = performance.now();
    set({ ...state, people: [...people.values()], unavailable, watching });
    return results;
  }

  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    // The first line has to be Chrome's own window: it opens only straight
    // after a click.
    async start({ schoolId, teachingSessionId, className, students }) {
      if (state.status === 'starting') throw problem('Your screen is already being shared.');
      let stream;
      try { stream = await chooseScreen(); } catch (error) {
        throw problem(error?.name === 'NotAllowedError' ? 'Nothing was shared. Choose what to share when you are ready.'
          : 'This browser could not share your screen. Try again in Chrome.', 'NOT_CHOSEN');
      }
      if (live) await end('stopped');
      const share = live = { stream, schoolId, shareId: null, peer: null, timer: null, heardAt: performance.now(), sentAt: 0 };
      const [track] = stream.getVideoTracks();
      // Chrome's own "Stop sharing" button ends it too.
      track.addEventListener('ended', () => { if (share === live) void end('stopped'); });
      set({ status: 'starting', teachingSessionId, className, people: [], unavailable: {}, watching: {} });
      // It can already have been pressed, while an earlier share was ending.
      if (track.readyState === 'ended') {
        letGo(); set(IDLE);
        throw problem('Nothing was shared. Choose what to share when you are ready.', 'NOT_CHOSEN');
      }
      const stillMine = () => { if (share !== live) throw problem('Sharing was stopped.', 'STOPPED'); };
      try {
        const { shareId, iceServers, secondsLeft } = await post(share, '', { teachingSessionId });
        share.shareId = shareId;
        if (share !== live) { void tellServer(share); stillMine(); }
        const peer = share.peer = new RTCPeerConnection(connectionSettings(iceServers));
        const { answerSdp } = await post(share, `/${shareId}/publish`, await offerScreen(peer, track));
        stillMine();
        await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        await waitForConnection(peer);
        stillMine();
        await show(share, students);
        stillMine();
        peer.addEventListener('connectionstatechange', () => {
          if (share === live && peer.connectionState === 'failed') void end('lost');
        });
        set({ ...state, status: 'live', secondsLeft, wholeScreen: track.getSettings().displaySurface === 'monitor' });
        share.heardAt = performance.now();
        void heartbeat(share);
      } catch (error) {
        if (share === live) { letGo(); void tellServer(share); set(IDLE); }
        if (error.code === 'STOPPED') throw error;
        throw problem(plain(error, 'Your screen could not be shared. Check the connection and try again.'));
      }
    },

    async show(students) {
      const share = live;
      if (!share || state.status !== 'live') throw problem('Your screen is not being shared.');
      try { return await show(share, students); } catch (error) {
        throw problem(plain(error, 'That did not reach the students. Try again.'));
      }
    },

    stop: () => end('stopped'),
    /** The page is closing: one last word, sent even as it goes. */
    leave() {
      const share = letGo();
      if (share?.shareId) void post(share, `/${share.shareId}/stop`, {}, { adapter: 'fetch', fetchOptions: { keepalive: true } }).catch(() => {});
      if (share) set({ status: 'ended', message: ENDED.stopped });
    },
    dismiss() { if (state.status === 'ended') set(IDLE); },
  };
}

const WORDS = {
  watching: 'Watching', connecting: 'Connecting', not_opened: 'Has not opened it',
  left: 'Closed it, or lost the connection', away: 'Signed out, or in another class',
};

/** Each student in the share, in words, and whether sending again could help. */
export function shareStudents(share) {
  return (share.people || []).map(({ studentId, name }) => {
    const reason = share.unavailable?.[studentId];
    const status = reason ? 'unavailable' : share.watching?.[studentId] || 'away';
    return { studentId, name, status, words: reason || WORDS[status], again: !['watching', 'connecting'].includes(status) };
  });
}
