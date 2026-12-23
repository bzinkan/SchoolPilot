import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MonitorUp } from 'lucide-react';
import { apiRequest } from '../../../lib/queryClient';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import CommandRecipients from './CommandRecipients';
import { effectiveStudentRestrictions, planRecipientSend, recipientsRestoredMessage, snapshotRecipientNames } from '../lib/dashboardCommandContext';
import { activityRequestHeaders } from '../lib/dashboardActivity';
import { useScreenShare } from '../screenShare/useScreenShare';

const canShare = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export default function ScreenShareButton({ schoolId, viewerId, teachingSessionId, className, students, disabled,
  assertCurrent, captureRecipients, availableRecipientIds }) {
  const { share, start, show, stop } = useScreenShare();
  const [entry, setEntry] = useState(null), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const rollout = useQuery({ queryKey: ['/api/classpilot/screen-shares/rollout', schoolId, viewerId], enabled: canShare(), retry: false, staleTime: 300_000,
    queryFn: ({ signal }) => apiRequest('GET', '/classpilot/screen-shares/rollout', undefined, { signal, headers: activityRequestHeaders(schoolId) }) });
  if (rollout.data?.enabled !== true) return null;

  const adding = share.status === 'live' && share.teachingSessionId === teachingSessionId;
  const open = Boolean(entry);
  const openDialog = () => {
    try {
      assertCurrent();
      setEntry({ snapshot: captureRecipients(), confirmIds: null, unavailableIds: null, notice: '' });
      setNotice('');
    } catch (error) { setNotice(error.message); }
  };
  const close = () => { setEntry(null); setNotice(''); };
  const held = entry ? students.filter((student) => {
    const { screenLockActive, flightPathActive } = effectiveStudentRestrictions(student);
    return entry.snapshot.ids.includes(student.studentId) && (screenLockActive || flightPathActive);
  }).length : 0;

  const run = async (event) => {
    setNotice('');
    try {
      assertCurrent();
      const step = planRecipientSend({ snapshot: entry.snapshot, confirmIds: entry.confirmIds,
        commandableIds: availableRecipientIds(), repeatGesture: event.detail > 1 });
      if (step.action === 'ask') return setEntry({ ...entry, confirmIds: step.confirmIds, unavailableIds: step.unavailableIds, notice: '' });
      if (step.action === 'restored') return setEntry({ ...entry, confirmIds: null, unavailableIds: null,
        notice: recipientsRestoredMessage(snapshotRecipientNames(entry.snapshot, step.restoredIds)) });
      if (step.action !== 'send') return undefined;
      const chosen = step.studentIds.map((studentId) => ({ studentId, name: entry.snapshot.names[entry.snapshot.ids.indexOf(studentId)] }));
      setBusy(true);
      if (adding) await show(chosen);
      else await start({ schoolId, teachingSessionId, className, students: chosen });
      close();
    } catch (error) { setNotice(error.message); } finally { setBusy(false); }
    return undefined;
  };
  const label = adding ? 'Show them my screen' : 'Choose what to share';
  return <>
    <Button size="sm" variant="outline" disabled={disabled || !students.length || share.status === 'starting'} onClick={openDialog} data-testid="button-share-screen">
      <MonitorUp className="mr-2 h-4 w-4" />{adding ? 'Share with more students' : 'Share my screen'}</Button>
    {!open && notice && <p role="status" className="text-sm">{notice}</p>}
    <Dialog open={open} onOpenChange={(value) => { if (!value && !busy) close(); }}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto" data-testid="dialog-share-screen">
        <DialogHeader><DialogTitle>{adding ? 'Share with more students' : 'Share my screen'}</DialogTitle>
          <DialogDescription>Your screen opens in a new tab on their Chromebooks. They see what you pick, with no sound. Nothing is recorded.</DialogDescription></DialogHeader>
        <CommandRecipients open={open} snapshot={entry?.snapshot} unavailableIds={entry?.unavailableIds} confirmIds={entry?.confirmIds} notice={entry?.notice} />
        {held > 0 && <p className="text-sm text-amber-700 dark:text-amber-300" data-testid="screen-share-held">
          {held === 1 ? '1 of these students is' : `${held} of these students are`} in Focus or a Flight Path and may not see your screen until you turn it off.</p>}
        {notice && <p role="alert" className="text-sm">{notice}</p>}
        <DialogFooter>
          {share.status === 'starting' ? <Button variant="outline" onClick={stop}>Stop sharing</Button>
            : <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>}
          <Button onClick={run} disabled={busy} data-recipient-send>{busy ? 'Starting…' : entry?.confirmIds?.length ? `Send to ${entry.confirmIds.length} available` : label}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
