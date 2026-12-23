import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { MonitorUp, X } from 'lucide-react';
import { beforeSignOut } from '../../../lib/beforeSignOut';
import { apiRequest } from '../../../lib/queryClient';
import { postAsPageCloses } from '../../../shared/utils/api';
import { Button } from '../../../components/ui/button';
import { createTeacherShare, shareStudents } from './teacherShare';
import { ScreenShareContext } from './useScreenShare';

// Mounted above the pages: a teacher can move round ClassPilot while sharing,
// and the bar with Stop is always on the screen.
export default function ScreenShareProvider({ viewerId, schoolId, children }) {
  const [teacher] = useState(() => createTeacherShare(apiRequest, postAsPageCloses));
  const share = useSyncExternalStore(teacher.subscribe, teacher.getState);
  const sharing = share.status === 'starting' || share.status === 'live';

  // Signing out, signing in as someone else or changing school ends it. The server
  // hears of it first, while the sign-in still works, so no student keeps the picture.
  useEffect(() => beforeSignOut(teacher.stop), [teacher]);
  useEffect(() => () => { void teacher.stop(); }, [teacher, viewerId, schoolId]);
  useEffect(() => {
    if (!sharing) return undefined;
    const ask = (event) => { event.preventDefault(); };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('pagehide', teacher.leave);
    return () => { window.removeEventListener('beforeunload', ask); window.removeEventListener('pagehide', teacher.leave); };
  }, [sharing, teacher]);

  const value = useMemo(() => ({ share, start: teacher.start, show: teacher.show, stop: teacher.stop, dismiss: teacher.dismiss }), [share, teacher]);
  return <ScreenShareContext.Provider value={value}>
    {children}
    {share.status === 'starting' && <div role="status" data-testid="screen-share-starting" className={`${BAR} border-red-600`}>
      <p className="flex items-center gap-2 text-sm font-medium"><MonitorUp className="h-4 w-4 text-red-600" aria-hidden="true" />Starting to share your screen…</p>
      <Button size="sm" className="bg-red-700 text-white hover:bg-red-800" onClick={teacher.stop}>Stop sharing</Button>
    </div>}
    {share.status === 'live' && <ScreenShareBar share={share} teacher={teacher} />}
    {share.status === 'ended' && <div role="status" data-testid="screen-share-ended" className={`${BAR} border-border`}>
      <p className="text-sm font-medium">{share.message}</p>
      <Button size="icon" variant="ghost" aria-label="Dismiss" onClick={teacher.dismiss}><X className="h-4 w-4" /></Button>
    </div>}
  </ScreenShareContext.Provider>;
}

// Above Class tools, which sits in the corner, until the window is wide enough for both.
const BAR = 'fixed bottom-20 left-1/2 z-50 flex w-max max-w-[calc(100vw-2rem)] 2xl:bottom-4 -translate-x-1/2 flex-wrap items-center justify-center gap-3 rounded-lg border bg-background px-4 py-2 text-foreground shadow-lg';

function ScreenShareBar({ share, teacher }) {
  const [listOpen, setListOpen] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const students = shareStudents(share);
  const watching = students.filter((student) => student.status === 'watching').length;
  const others = students.filter((student) => student.status !== 'watching');
  const again = others.filter((student) => student.again);
  const minutes = Math.ceil(share.secondsLeft / 60);
  const sendAgain = async () => {
    setBusy(true); setNotice('');
    try { await teacher.show(again.map(({ studentId, name }) => ({ studentId, name }))); }
    catch (error) { setNotice(error.message); }
    finally { setBusy(false); }
  };
  return <section aria-label="Screen sharing" data-testid="screen-share-bar" className={`${BAR} flex-col border-red-600`}>
    {listOpen && others.length > 0 && <div id="screen-share-students" className="w-full space-y-2 border-b pb-3 text-sm">
      <ul className="max-h-48 overflow-y-auto" tabIndex={0} aria-label="Students who are not watching">
        {others.map((student) => <li key={student.studentId} className="flex justify-between gap-4 py-0.5">
          <span>{student.name}</span><span className="text-muted-foreground">{student.words}</span></li>)}
      </ul>
      <p className="text-xs text-muted-foreground">Focus or a Flight Path can keep a student from seeing your screen. Turn it off for them, then send again.</p>
      {again.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={sendAgain}>
        {busy ? 'Sending…' : `Send again to ${again.length} ${again.length === 1 ? 'student' : 'students'}`}</Button>}
      {notice && <p role="alert">{notice}</p>}
    </div>}
    <div className="flex flex-wrap items-center justify-center gap-3">
    <span className="flex items-center gap-2 text-sm font-medium" role="status">
      <MonitorUp className="h-4 w-4 text-red-600" aria-hidden="true" />You are sharing your screen{share.className ? ` with ${share.className}` : ''}</span>
    <span className="text-sm" data-testid="screen-share-count">{watching} of {students.length} watching{minutes <= 5 ? ` · ends in ${minutes} min` : ''}</span>
    {others.length > 0 && <Button size="sm" variant="ghost" aria-expanded={listOpen} aria-controls="screen-share-students"
      onClick={() => setListOpen((value) => !value)}>{listOpen ? 'Hide list' : 'Who is not?'}</Button>}
    <Button size="sm" className="bg-red-700 text-white hover:bg-red-800" onClick={teacher.stop} data-testid="button-stop-screen-share">Stop sharing</Button>
    </div>
    {share.wholeScreen && <p className="text-center text-xs text-amber-700 dark:text-amber-300">Students see your whole screen, ClassPilot and messages included. Share one tab to show less.</p>}
  </section>;
}
