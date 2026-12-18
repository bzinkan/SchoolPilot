import { useRef, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { deliveryStatus, deliverySummary, retryGroups } from '../lib/lastDelivery';
import { windowsBrowserLabel } from '../lib/windowsBrowsers';

const needsAttention = row => row.requestFailed || ['failed', 'expired', 'unavailable', 'not_applied'].includes(row.status);

export default function LastCommandDelivery({ delivery, rows, onRetry, onRefresh }) {
  const [expanded, setExpanded] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const processing = useRef(false);
  const groups = retryGroups(delivery, rows);
  const selected = groups.find(group => group.key === confirmation);
  const browsers = rows.some(row => row.sourceRef);
  const studentCount = new Set(rows.map(row => row.studentId)).size;

  async function perform(action) {
    if (processing.current) return;
    processing.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) {
      if (failure?.name !== 'AbortError') {
        setError(failure?.response?.status === 409
          ? 'This action or its recipients changed. Check the current status before trying again.'
          : 'Delivery could not be verified. Check the status before sending another command.');
      }
    } finally {
      processing.current = false;
      setBusy(false);
      setConfirmation(null);
    }
  }

  return <section aria-label="Last action" data-testid="last-command-delivery"
    className="mb-3 rounded-lg border bg-card text-sm text-card-foreground">
    <button type="button" aria-expanded={expanded} aria-controls="last-command-details"
      className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => setExpanded(open => !open)}>
      <span className="text-xs text-muted-foreground">Last action</span>
      <span className="font-medium">{delivery.label}</span>
      <span className={rows.some(needsAttention) ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground'}>
        {deliverySummary(rows)}
      </span>
      <ChevronDown aria-hidden="true" className={'ml-auto size-4 ' + (expanded ? 'rotate-180' : '')} />
    </button>
    <div id="last-command-details" hidden={!expanded} className="border-t px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{studentCount} {studentCount === 1 ? 'student' : 'students'}{browsers ? ' · ' + rows.length + ' browser targets' : ''}</span>
        {delivery.commands.length > 0 && <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => perform(onRefresh)}><RefreshCw className="size-3.5" aria-hidden="true" />Check status</Button>}
      </div>
      {delivery.policy === 'persistent_control' && <p className="my-1 text-xs text-muted-foreground">
        Saving a restriction can happen before the student device confirms it. Received means the device has the request. Confirmed means it reported completion.
      </p>}
      {delivery.commandType === 'poll' && <p className="text-xs text-muted-foreground">Delivery is shown here. Check student responses in Activities.</p>}
      {error && <p role="alert" className="py-1 text-sm text-destructive">{error}</p>}
      {expanded && <ul className="mt-2 max-h-56 divide-y overflow-y-auto" aria-label="Delivery by student">
        {rows.map((row, index) => <li key={index} className="flex flex-wrap items-center gap-x-3 py-1.5">
          <span className="min-w-0 break-words font-medium">{row.name}</span>
          {browsers && <span className="text-xs text-muted-foreground">{row.sourceRef ? windowsBrowserLabel(row) : 'Chromebook'}</span>}
          <span className={'ml-auto ' + (needsAttention(row) ? 'text-amber-800 dark:text-amber-300' : '')}>{deliveryStatus(row)}</span>
          {typeof row.errorMessage === 'string' && row.errorMessage && <span className="w-full break-words text-xs text-muted-foreground">{row.errorMessage}</span>}
        </li>)}
      </ul>}
      {!error && onRetry && groups.map(group => <div key={group.key} className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmation(group.key)}>
          Review retry ({group.ids.length})
        </Button>
        <span className="text-xs text-muted-foreground">{group.targets.map(row => row.name).join(', ')}</span>
      </div>)}
    </div>
    <Dialog open={Boolean(confirmation)} onOpenChange={open => { if (!open && !busy) setConfirmation(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Retry {delivery.label}?</DialogTitle>
          <DialogDescription>{selected ? 'Only the failed recipients listed below will be retried.' : 'The delivery status changed. Close this window and review the recipients again.'}</DialogDescription>
        </DialogHeader>
        {selected && <ul className="max-h-52 list-disc overflow-auto pl-5 text-sm">{selected.targets.map(row => <li key={row.studentId}>{row.name}</li>)}</ul>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</Button>
          <Button type="button" disabled={!selected || busy || !onRetry}
            onClick={() => selected && onRetry && perform(() => onRetry(selected))}>{busy ? 'Sending…' : 'Retry failed recipients'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
