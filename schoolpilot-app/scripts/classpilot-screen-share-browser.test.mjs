// Share my screen in a real browser. The video service is a second connection
// inside the page, so the picture is real and nothing leaves this computer.
import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODE = 'one-use-code', TICKET = 'their-ticket', WAIT = { timeout: 10_000 };
let vite, browser, base;
const lastWords = [];

const entry = `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{QueryClientProvider}from'@tanstack/react-query';
import{queryClient}from'/src/lib/queryClient.js';import{snapshotCommandRecipients}from'/src/products/classpilot/lib/dashboardCommandContext.js';
import ScreenShareProvider from'/src/products/classpilot/screenShare/ScreenShareProvider.jsx';import ScreenShareButton from'/src/products/classpilot/components/ScreenShareButton.jsx';import'/src/index.css';
import{finishBeforeSignOut}from'/src/lib/beforeSignOut.js';window.signOut=finishBeforeSignOut;
const students=[{studentId:'a',studentName:'Alex Example'},{studentId:'b',studentName:'Blair Example',flightPathActive:true},{studentId:'c',studentName:'Casey Example'}];
function Harness(){const[page,setPage]=useState('class'),[viewer,setViewer]=useState('teacher-a'),[school,setSchool]=useState('school-a');window.goTo=setPage;window.signInAs=setViewer;window.changeSchool=setSchool;React.useEffect(()=>{document.body.dataset.school=school},[school]);
window.available??=['a','b','c'];window.chosen??=['a','b'];
return React.createElement(QueryClientProvider,{client:queryClient},React.createElement(ScreenShareProvider,{viewerId:viewer,schoolId:school},page==='class'
?React.createElement(ScreenShareButton,{schoolId:'school-a',viewerId:viewer,teachingSessionId:'session-a',className:'Period 1',students,disabled:false,assertCurrent(){},
captureRecipients:()=>snapshotCommandRecipients({target:{targetStudentIds:window.chosen},students,label:'Whole class'}),availableRecipientIds:()=>window.available})
:React.createElement('p',null,'Another page')))}
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));`;

// Runs in the page before anything else: a drawn picture in place of Chrome's
// chooser, and the other end of the video.
function pretend() {
  window.drawing = () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 });
    const pen = canvas.getContext('2d');
    let turn = 0;
    setInterval(() => { turn += 1; pen.fillStyle = `hsl(${turn * 7} 80% 50%)`; pen.fillRect(0, 0, 640, 360); }, 100);
    return canvas.captureStream(10);
  };
  const gathered = (peer) => new Promise((resolve) => {
    if (peer.iceGatheringState === 'complete') return resolve();
    return peer.addEventListener('icegatheringstatechange', () => peer.iceGatheringState === 'complete' && resolve());
  });
  window.service = {
    receive: async (sdp) => {
      const peer = window.service.peer = new RTCPeerConnection();
      await peer.setRemoteDescription({ type: 'offer', sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      await gathered(peer);
      return peer.localDescription.sdp;
    },
    send: async () => {
      const peer = window.service.peer = new RTCPeerConnection();
      const stream = window.drawing();
      peer.addTrack(stream.getVideoTracks()[0], stream);
      await peer.setLocalDescription(await peer.createOffer());
      await gathered(peer);
      return peer.localDescription.sdp;
    },
    answer: (sdp) => window.service.peer.setRemoteDescription({ type: 'answer', sdp }),
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getDisplayMedia = async (options) => {
    window.asked = options;
    if (window.refuse) throw new DOMException('No', 'NotAllowedError');
    if (window.choosing) await window.choosing;
    window.shared = window.drawing();
    if (window.stopAtOnce) for (const track of window.shared.getTracks()) track.stop();
    return window.shared;
  };
}

before(async () => {
  vite = await createServer({ root, logLevel: 'error', cacheDir: `node_modules/.vite-screen-share-${process.pid}`, server: { host: '127.0.0.1', port: 0 },
    plugins: [{ name: 'screen-share-harness', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url?.endsWith('/stop')) { lastWords.push({ url: req.url, headers: req.headers }); res.statusCode = 200; return res.end('{}'); }
        if (!req.url?.startsWith('/__screen_share')) return next();
        res.setHeader('content-type', 'text/html');
        return res.end(await server.transformIndexHtml(req.url, `<html><body><div id="root"></div><script type="module">${entry}</script></body></html>`));
      });
    } }] });
  await vite.listen();
  base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
});
after(async () => { await browser?.close(); await vite?.close(); });

async function open(address, answer) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const calls = [], errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(pretend);
  await page.route('**/api/**', async (route) => {
    const request = route.request(), step = new URL(request.url()).pathname.replace(/^\/api/, '');
    const call = { method: request.method(), step, body: request.postDataJSON(), headers: request.headers() };
    calls.push(call);
    if (step === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'synthetic' } });
    const reply = await answer(call, page);
    if (reply === 'drop') return route.abort('connectionreset');
    if (reply === 'server') return route.continue();
    return route.fulfill({ status: reply?.status || 200, json: reply?.json ?? reply ?? {} });
  });
  await page.goto(`${base}${address}`);
  return { page, calls, errors, asked: (step) => calls.filter((call) => call.step.endsWith(step)), close: () => context.close() };
}

async function teacher(options = {}) {
  const now = { watching: {}, state: 'live', ...options };
  const room = await open('/__screen_share', async ({ step, body }, page) => {
    if (step.endsWith('/rollout')) return { enabled: now.enabled !== false, limits: { students: 50, minutes: 60 } };
    const special = now[step.split('/').at(-1)];
    if (typeof special === 'function') return special(body);
    if (special) return special;
    if (step === '/classpilot/screen-shares') return { shareId: 'share-a', iceServers: [], secondsLeft: 3600 };
    if (step.endsWith('/publish')) return { answerSdp: await page.evaluate((sdp) => window.service.receive(sdp), body.offerSdp) };
    if (step.endsWith('/students')) return { students: body.studentIds.map((studentId) => ({ studentId, status: 'sent' })) };
    if (step.endsWith('/heartbeat')) return { state: now.state, endedBecause: now.because, secondsLeft: now.secondsLeft ?? 3500,
      students: Object.entries(now.watching).map(([studentId, status]) => ({ studentId, status })) };
    return { ok: true };
  });
  const share = async () => {
    await room.page.getByTestId('button-share-screen').click();
    await room.page.getByRole('button', { name: 'Choose what to share' }).click();
  };
  const sharing = () => room.page.evaluate(() => window.shared.getTracks().some((track) => track.readyState === 'live'));
  return { ...room, now, share, sharing };
}

test('a teacher shares, sees who is not watching, sends again to them and stops', async () => {
  const { page, calls, asked, errors, now, share, sharing, close } = await teacher();
  try {
    now.watching = { a: 'watching', b: 'not_opened' };
    await page.getByTestId('button-share-screen').click();
    assert.deepEqual(await page.getByTestId('command-recipients-list').locator('li').allInnerTexts(), ['Alex Example', 'Blair Example']);
    await page.getByTestId('screen-share-held').getByText('1 of these students is in Focus or a Flight Path').waitFor(WAIT);
    await page.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(asked('/screen-shares').length, 0);

    await share();
    await page.getByTestId('screen-share-count').getByText('1 of 2 watching').waitFor(WAIT);
    assert.deepEqual(calls.filter((call) => call.method === 'POST' && !call.step.endsWith('/heartbeat')).map(({ step, body }) => [step, Object.keys(body)]), [
      ['/classpilot/screen-shares', ['teachingSessionId']],
      ['/classpilot/screen-shares/share-a/publish', ['offerSdp', 'mid']],
      ['/classpilot/screen-shares/share-a/students', ['studentIds']],
    ]);
    assert.deepEqual(asked('/students')[0].body, { studentIds: ['a', 'b'] });
    assert.equal(calls.filter((call) => call.method === 'POST').every((call) => call.headers['x-school-id'] === 'school-a'), true);
    const options = await page.evaluate(() => window.asked);
    assert.equal(options.audio, false);
    assert.equal(options.selfBrowserSurface, 'exclude');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });

    // Another page of ClassPilot keeps the share and its Stop button.
    await page.evaluate(() => window.goTo('elsewhere'));
    await page.getByText('Another page').waitFor(WAIT);
    assert.equal(await sharing(), true);

    await page.getByRole('button', { name: 'Who is not?' }).click();
    assert.deepEqual(await page.getByLabel('Students who are not watching').locator('li').allInnerTexts(), ['Blair Example\nHas not opened it']);
    if (process.env.SCREEN_SHARE_QA_DIR) await page.screenshot({ path: path.join(process.env.SCREEN_SHARE_QA_DIR, 'bar.png') });
    await page.getByRole('button', { name: 'Send again to 1 student' }).click();
    await page.waitForFunction(() => !document.body.innerText.includes('Sending…'));
    assert.deepEqual(asked('/students')[1].body, { studentIds: ['b'] });

    await page.getByTestId('button-stop-screen-share').click();
    await page.getByText('You stopped sharing your screen.').waitFor(WAIT);
    assert.equal(await sharing(), false);
    assert.equal(asked('/stop').length, 1);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('closing the chooser shares nothing, and a school that is not on sees no button', async () => {
  const room = await teacher();
  try {
    await room.page.evaluate(() => { window.refuse = true; });
    await room.share();
    await room.page.getByRole('alert').getByText('Nothing was shared.').waitFor(WAIT);
    assert.equal(room.asked('/screen-shares').length, 0);
    await room.page.evaluate(() => { window.refuse = false; });
    await room.page.getByRole('button', { name: 'Choose what to share' }).click();
    await room.page.getByTestId('screen-share-bar').waitFor(WAIT);
  } finally { await room.close(); }
  const off = await teacher({ enabled: false });
  try {
    await off.page.waitForTimeout(500);
    assert.equal(off.asked('/rollout').length > 0, true);
    assert.equal(await off.page.getByTestId('button-share-screen').count(), 0);
  } finally { await off.close(); }
});

test('a student who cannot receive it is named first, and only the rest are sent it', async () => {
  const { page, asked, share, close } = await teacher();
  try {
    await page.evaluate(() => { window.available = ['a']; });
    await share();
    await page.getByTestId('command-recipients-unavailable').getByText(/Blair Example can't receive this right now/).waitFor(WAIT);
    assert.equal(await page.evaluate(() => Boolean(window.asked)), false);
    await page.getByRole('button', { name: 'Send to 1 available' }).click();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    assert.deepEqual(asked('/students')[0].body, { studentIds: ['a'] });

    // The same button adds students while the screen is shared, with no second chooser.
    await page.evaluate(() => { window.available = ['a', 'b', 'c']; window.chosen = ['c']; window.asked = null; });
    await page.getByTestId('button-share-screen').getByText('Share with more students').click();
    await page.getByRole('button', { name: 'Show them my screen' }).click();
    await page.getByTestId('screen-share-count').getByText(/of 2 watching/).waitFor(WAIT);
    assert.deepEqual(asked('/students')[1].body, { studentIds: ['c'] });
    assert.equal(await page.evaluate(() => window.asked), null);
  } finally { await close(); }
});

test('a share that fails to start lets go of the screen and says why in plain words', async () => {
  const { page, asked, share, sharing, now, close } = await teacher({ publish: { status: 502, json: { error: 'upstream exploded' } } });
  try {
    await share();
    await page.getByRole('alert').getByText('Your screen could not be shared. Check the connection and try again.').waitFor(WAIT);
    assert.equal(await sharing(), false);
    await page.waitForFunction(() => true);
    assert.equal(asked('/stop').length, 1);
    now.publish = { status: 409, json: { error: 'This class has ended.' } };
    await page.getByRole('button', { name: 'Choose what to share' }).click();
    await page.getByRole('alert').getByText('This class has ended.').waitFor(WAIT);
  } finally { await close(); }
});

test("Chrome's own stop, the server's end and a sign-out all stop the capture", async () => {
  const { page, asked, share, sharing, now, close } = await teacher();
  try {
    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    await page.evaluate(() => window.shared.getVideoTracks()[0].dispatchEvent(new Event('ended')));
    await page.getByText('You stopped sharing your screen.').waitFor(WAIT);
    assert.equal(asked('/stop').length, 1);

    now.state = 'ended'; now.because = 'class_ended';
    await share();
    await page.getByText('Sharing stopped because class ended.').waitFor(WAIT);
    assert.equal(await sharing(), false);

    now.state = 'live';
    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    await page.evaluate(() => window.signInAs('teacher-b'));
    await page.getByTestId('screen-share-bar').waitFor({ state: 'hidden', ...WAIT });
    assert.equal(await sharing(), false);

    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    const stops = asked('/stop').length;
    await page.evaluate(() => window.changeSchool('school-b'));
    await page.getByTestId('screen-share-bar').waitFor({ state: 'hidden', ...WAIT });
    assert.equal(await sharing(), false);
    assert.equal(asked('/stop').length, stops + 1);
    assert.equal(asked('/stop').at(-1).headers['x-school-id'], 'school-a', 'the school it was shared in is told');

    now.because = 'removal_unconfirmed'; now.state = 'ended';
    await share();
    await page.getByText('Sharing stopped for everyone. A student who should no longer see your screen').waitFor(WAIT);
    assert.equal(await sharing(), false);
  } finally { await close(); }
});

test('signing out tells the server first, and never waits long for it', async () => {
  const { page, asked, share, sharing, now, close } = await teacher();
  try {
    await page.evaluate(() => window.signOut());
    assert.equal(asked('/stop').length, 0, 'nothing is shared, so there is nothing to wait for');
    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    await page.evaluate(() => window.signOut());
    assert.equal(asked('/stop').length, 1, 'told before the sign-in ends');
    assert.equal(await sharing(), false);

    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    now.stop = { status: 503, json: {} };
    const waited = await page.evaluate(async () => { const from = performance.now(); await window.signOut(); return performance.now() - from; });
    assert.ok(waited < 4_000, `waited ${waited} ms`);
    assert.equal(await sharing(), false);
  } finally { await close(); }
});

test('a closing or reloading page still tells the server, even as it goes', async () => {
  for (const leave of [(page) => page.close(), (page) => page.goto('about:blank')]) {
    const { page, share, now, close } = await teacher();
    try {
      await share();
      await page.getByTestId('screen-share-bar').waitFor(WAIT);
      now.stop = 'server';
      lastWords.length = 0;
      page.on('dialog', (dialog) => dialog.accept());
      await leave(page);
      for (let tries = 0; tries < 30 && lastWords.length === 0; tries += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
      assert.equal(lastWords.length, 1, 'the last word reached the server');
      assert.match(lastWords[0].url, /\/api\/classpilot\/screen-shares\/share-a\/stop$/);
      assert.equal(lastWords[0].headers['x-csrf-token'], 'synthetic');
      assert.equal(lastWords[0].headers['x-school-id'], 'school-a');
    } finally { await close(); }
  }
});

test("a screen Chrome has already stopped is never shown as shared", async () => {
  const { page, asked, share, close } = await teacher();
  try {
    await page.evaluate(() => { window.stopAtOnce = true; });
    await share();
    await page.getByText('Nothing was shared. Choose what to share when you are ready.').waitFor(WAIT);
    assert.equal(await page.getByTestId('screen-share-bar').count(), 0);
    assert.equal(asked('/screen-shares').length, 0);
  } finally { await close(); }
});

test('a teacher page the server cannot hear lets go before the server gives up on it', async () => {
  const { page, share, sharing, now, close } = await teacher();
  try {
    await page.clock.install();
    await share();
    await page.getByTestId('screen-share-bar').waitFor(WAIT);
    now.heartbeat = 'drop';
    await page.clock.runFor(30_000);
    assert.equal(await sharing(), true);
    for (let turn = 0; turn < 2; turn += 1) { await page.clock.runFor(5_000); await new Promise((resolve) => setTimeout(resolve, 100)); }
    await page.clock.runFor(1_000);
    await page.getByText('The connection was lost, so sharing stopped.').waitFor(WAIT);
    assert.equal(await sharing(), false);
  } finally { await close(); }
});

test('the teacher sees every student who is watching, whatever happened to the replies', async () => {
  const { page, share, now, close } = await teacher();
  const count = page.getByTestId('screen-share-count');
  try {
    await page.evaluate(() => { window.chosen = ['a']; });
    now.watching = { a: 'watching' };
    await share();
    await count.getByText('1 of 1 watching').waitFor(WAIT);

    // It reaches the second student, and the reply is lost on the way back.
    now.students = () => { now.watching = { a: 'watching', c: 'watching' }; return 'drop'; };
    await page.evaluate(() => { window.chosen = ['c']; });
    await page.getByTestId('button-share-screen').click();
    await page.getByRole('button', { name: 'Show them my screen' }).click();
    await page.getByRole('alert').getByText('That may not have reached every student.').waitFor(WAIT);
    await count.getByText('2 of 2 watching').waitFor(WAIT);
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Told that sending again was not possible, the student is still watching the first link.
    now.watching = { a: 'watching', c: 'left' };
    await count.getByText('1 of 2 watching').waitFor(WAIT);
    now.students = { students: [{ studentId: 'c', status: 'unavailable', reason: 'Offline' }] };
    await page.getByRole('button', { name: 'Who is not?' }).click();
    await page.getByRole('button', { name: 'Send again to 1 student' }).click();
    const list = page.getByLabel('Students who are not watching');
    await list.getByText('Offline').waitFor(WAIT);
    assert.equal(await list.locator('li').innerText(), 'Casey Example\nOffline');
    now.watching = { a: 'watching', c: 'watching' };
    await count.getByText('2 of 2 watching').waitFor(WAIT);
  } finally { await close(); }
});

test('Stop works while the screen is still being set up, and a late choice shares nothing', async () => {
  const { page, asked, share, sharing, now, close } = await teacher();
  try {
    let answer;
    now.publish = () => new Promise((resolve) => { answer = resolve; });
    await share();
    await page.getByTestId('screen-share-starting').waitFor(WAIT);
    await page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' }).click();
    assert.equal(await sharing(), false);
    assert.equal(asked('/stop').length, 1);
    await page.getByRole('alert').getByText('Sharing was stopped.').waitFor(WAIT);
    answer({ status: 410, json: {} });
    delete now.publish;
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    // Chrome's window is still open when the teacher changes school.
    const before = asked('/screen-shares').length;
    await page.evaluate(() => { window.shared = null; window.choosing = new Promise((resolve) => { window.choose = resolve; }); });
    await share();
    await page.evaluate(() => { window.changeSchool('school-b'); });
    await page.waitForFunction(() => document.body.dataset.school === 'school-b');
    await page.evaluate(() => window.choose());
    await page.getByRole('alert').getByText('Nothing was shared.').waitFor(WAIT);
    assert.equal(await sharing(), false);
    assert.equal(asked('/screen-shares').length, before);
  } finally { await close(); }
});

async function student(address, over = {}) {
  const now = { ...over };
  const room = await open(address, async ({ step, body }, page) => {
    const last = step.split('/').at(-1);
    if (now[last]) return now[last];
    if (last === 'open') return { ticket: TICKET, iceServers: [] };
    if (last === 'connect') return { offerSdp: await page.evaluate(() => window.service.send()), attempt: 1 };
    if (last === 'answer') { await page.evaluate((sdp) => window.service.answer(sdp), body.answerSdp); return { ok: true }; }
    if (last === 'report') return { connected: true };
    return { status: 401, json: {} };
  });
  return { ...room, now, state: (value) => room.page.locator(`[data-testid=screen-share-watch][data-state=${value}]`).waitFor(WAIT) };
}

test("a student sees the screen from a link that works once and leaves the address at once", async () => {
  const { page, calls, asked, errors, now, state, close } = await student(`/classpilot/watch#${CODE}`);
  try {
    await state('watching');
    assert.equal(page.url(), `${base}/classpilot/watch`);
    assert.equal(asked('/open').length, 1, 'the link is spent once, though React draws the page twice');
    assert.equal(asked('/open')[0].headers.authorization, `Bearer ${CODE}`);
    await page.waitForFunction(() => document.querySelector('video').videoWidth === 640);
    if (process.env.SCREEN_SHARE_QA_DIR) await page.screenshot({ path: path.join(process.env.SCREEN_SHARE_QA_DIR, 'student.png') });
    // No staff sign-in is read or sent on a student's Chromebook.
    assert.equal(calls.every((call) => call.step.startsWith('/classpilot/screen-share/watch/')), true);
    await page.waitForFunction(() => true);
    assert.equal(asked('/report')[0].body.playing, true);

    await page.reload();
    await state('watching');
    assert.equal(asked('/open').length, 1, 'a reload goes on with the ticket it has');
    assert.equal(asked('/connect').at(-1).headers.authorization, `Bearer ${TICKET}`);

    await page.evaluate(() => { window.close = () => { window.closed_ = true; }; });
    now.report = { status: 410, json: {} };
    await state('ended');
    await page.waitForFunction(() => window.closed_ === true, undefined, WAIT);
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a student who is taken out, or has no link, sees nothing and is told so', async () => {
  const { now, state, page, close } = await student(`/classpilot/watch#${CODE}`);
  try {
    await state('watching');
    now.report = { status: 403, json: {} };
    await state('closed');
    assert.equal(await page.locator('video').isVisible(), false);
    assert.equal(await page.evaluate(() => document.querySelector('video').srcObject), null);
  } finally { await close(); }
  const none = await student('/classpilot/watch');
  try { await none.state('closed'); assert.deepEqual(none.calls, []); } finally { await none.close(); }
});

test('a student gets the picture back after the connection or the server fails for a moment', async () => {
  const { now, state, asked, page, close } = await student(`/classpilot/watch#${CODE}`, { connect: { status: 503, json: {} } });
  try {
    await state('trouble');
    now.connect = null;
    await state('watching');
    const before = asked('/connect').length;
    now.report = { connected: false };
    await state('connecting');
    now.report = null;
    await state('watching');
    assert.ok(asked('/connect').length > before);
    assert.equal(await page.locator('video').isVisible(), true);
  } finally { await close(); }
});
