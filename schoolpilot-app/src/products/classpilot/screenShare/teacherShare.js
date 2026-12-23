// The teacher's side of Share my screen, with no React in it. One share at a
// time, kept above the pages, so moving round ClassPilot does not end it.
import { chooseScreen, connectionSettings, offerScreen, waitForConnection } from './video.js';

const HEARTBEAT_MS = 5_000;
const ANSWER_MS = 10_000;
const SEND_MS = 30_000;
// The server ends a share it has not heard from within 45 seconds. This page
// lets go first, so nobody is left watching something the teacher thinks is over.
const GIVE_UP_MS = 40_000;

export const IDLE = Object.freeze({ status: 'idle' });

const ENDED = {
  stopped: 'You stopped sharing your screen.',
  replaced: 'Sharing stopped here because you started sharing somewhere else.',
  class_ended: 'Sharing stopped because class ended.',
  time_limit: 'Sharing stopped at its time limit. You can share again.',
  data_limit: "Sharing stopped. Your school has used this month's screen sharing.",
  removal_unconfirmed: "Sharing stopped for everyone. A student who should no longer see your screen could not be cut off for certain. Check who is in your class, then share again.",
  lost: 'The connection was lost, so sharing stopped. You can share again.',
};

/** Has the page open, whatever was said about sending them another link. */
const HERE = ['watching', 'connecting'];

const problem = (message, code) => Object.assign(new Error(message), { code });
const plain = (error, fallback) => {
  const { status, data } = error?.response || {};
  return typeof data?.error === 'string' && (status < 500 || status === 503) ? data.error : fallback;
};

export function createTeacherShare(request, lastWord) {
  let state = IDLE;
  let turns = 0; // Goes up when a share is asked for or stopped, so a late choice is dropped.
  let live = null; // { stream, peer, shareId, schoolId, asked, timer, giveUp, sentAt, cancel }
  const listeners = new Set();
  const set = (next) => { state = next; for (const listener of listeners) listener(); };
  const post = (share, step, body = {}, config = {}) => request('POST',
    `/classpilot/screen-shares${step}`, body, { ...config, headers: { 'X-School-Id': share.schoolId } });

  function letGo() {
    const share = live;
    live = null;
    if (!share) return null;
    clearTimeout(share.timer); clearTimeout(share.giveUp);
    // Stopping the capture ends the picture for everyone, whatever else fails.
    for (const track of share.stream.getTracks()) track.stop();
    share.peer?.close();
    share.cancel?.();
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

  // Its own clock: a request that hangs cannot put off letting go.
  function heard(share) {
    clearTimeout(share.giveUp);
    share.giveUp = setTimeout(() => { if (share === live) void end('lost'); }, GIVE_UP_MS);
  }

  // The server's list is who really has a place. It can hold a student whose
  // send this page never heard back about, and one who could not be sent another
  // link but is still watching the first.
  function placed(share, rows) {
    const people = new Map((state.people || []).map((person) => [person.studentId, person]));
    const unavailable = { ...state.unavailable };
    for (const { studentId, status } of rows) {
      if (!people.has(studentId)) people.set(studentId, share.asked.get(studentId) || { studentId, name: 'A student' });
      if (HERE.includes(status)) delete unavailable[studentId];
    }
    return { people: [...people.values()], unavailable };
  }

  async function heartbeat(share) {
    if (share !== live) return;
    const askedAt = performance.now();
    try {
      const answer = await post(share, `/${share.shareId}/heartbeat`, {}, { timeout: ANSWER_MS });
      if (share !== live) return;
      heard(share);
      if (answer.state === 'ended') {
        letGo();
        set({ status: 'ended', message: ENDED[answer.endedBecause] || ENDED.lost });
        return;
      }
      // An answer that set off before the latest send does not know those students yet.
      set({ ...state, ...placed(share, answer.students), secondsLeft: answer.secondsLeft,
        watching: { ...(share.sentAt > askedAt ? state.watching : {}),
          ...Object.fromEntries(answer.students.map((row) => [row.studentId, row.status])) } });
    } catch (error) {
      if (share !== live) return;
      if ([401, 403, 404, 409, 410].includes(error?.response?.status)) { void end('lost'); return; }
    }
    share.timer = setTimeout(() => heartbeat(share), HEARTBEAT_MS);
  }

  async function show(share, students) {
    for (const person of students) share.asked.set(person.studentId, person);
    const { students: results } = await post(share, `/${share.shareId}/students`,
      { studentIds: students.map((student) => student.studentId) }, { timeout: SEND_MS });
    if (share !== live) return results;
    const people = new Map([...(state.people || []), ...students].map((person) => [person.studentId, person]));
    const unavailable = { ...state.unavailable }, watching = { ...state.watching };
    for (const { studentId, status, reason } of results) {
      if (status === 'unavailable' && HERE.includes(watching[studentId])) continue;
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
      const turn = turns += 1;
      let stream;
      try { stream = await chooseScreen(); } catch (error) {
        throw problem(error?.name === 'NotAllowedError' ? 'Nothing was shared. Choose what to share when you are ready.'
          : 'This browser could not share your screen. Try again in Chrome.', 'NOT_CHOSEN');
      }
      // Stopped, or in another school or account, while Chrome's window was open.
      if (turn !== turns) {
        for (const track of stream.getTracks()) track.stop();
        throw problem('Nothing was shared. Choose what to share when you are ready.', 'NOT_CHOSEN');
      }
      if (live) await end('stopped');
      const share = live = { stream, schoolId, shareId: null, peer: null, asked: new Map(), timer: null, giveUp: null, sentAt: 0 };
      const [track] = stream.getVideoTracks();
      // Chrome's own "Stop sharing" button ends it too.
      track.addEventListener('ended', () => { if (share === live) void end('stopped'); });
      set({ status: 'starting', teachingSessionId, className, people: [], unavailable: {}, watching: {} });
      // It can already have been pressed, while an earlier share was ending.
      if (track.readyState === 'ended') {
        letGo(); set(IDLE);
        throw problem('Nothing was shared. Choose what to share when you are ready.', 'NOT_CHOSEN');
      }
      const stopped = () => problem('Sharing was stopped.', 'STOPPED');
      const stillMine = () => { if (share !== live) throw stopped(); };
      const setUp = async () => {
        const { shareId, iceServers, secondsLeft } = await post(share, '', { teachingSessionId }, { timeout: SEND_MS });
        share.shareId = shareId;
        if (share !== live) { void tellServer(share); stillMine(); }
        const peer = share.peer = new RTCPeerConnection(connectionSettings(iceServers));
        const { answerSdp } = await post(share, `/${shareId}/publish`, await offerScreen(peer, track), { timeout: SEND_MS });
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
        heard(share);
        void heartbeat(share);
      };
      try {
        // Stop is answered at once, whatever request is still on its way.
        await Promise.race([setUp(), new Promise((_, reject) => { share.cancel = () => reject(stopped()); })]);
      } catch (error) {
        if (share !== live) throw stopped();
        letGo(); void tellServer(share); set(IDLE);
        throw problem(plain(error, 'Your screen could not be shared. Check the connection and try again.'));
      }
    },

    async show(students) {
      const share = live;
      if (!share || state.status !== 'live') throw problem('Your screen is not being shared.');
      try { return await show(share, students); } catch (error) {
        throw problem(plain(error, 'That may not have reached every student. Check who is not watching, then send again.'));
      }
    },

    stop() { turns += 1; return end('stopped'); },
    /** The page is closing: one last word, sent even as it goes. */
    leave() {
      turns += 1;
      const share = letGo();
      if (share?.shareId) lastWord(`/classpilot/screen-shares/${share.shareId}/stop`, { 'X-School-Id': share.schoolId });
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
