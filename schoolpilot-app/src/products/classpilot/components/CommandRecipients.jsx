import { cn } from '../../../lib/utils';
import {
  RECIPIENTS_MISSING_MESSAGE,
  commandRecipientsHeadline,
  snapshotRecipientNames,
  unavailableRecipientsMessage,
} from '../lib/dashboardCommandContext';


export function ClassroomSiteReview({
  rows, excludedIds, unavailableIds, onIncludeChange, disabled, flightPath = false,
}) {
  const controlName = flightPath ? 'Flight Path' : 'Focus';
  const excluded = new Set(excludedIds || []);
  const unavailable = new Set(unavailableIds || []);
  const otherSites = rows.filter(row => row.elsewhere);
  const groups = new Map();
  for (const row of [...otherSites, ...rows.filter(row => !row.elsewhere)]) {
    const label = row.site || 'Current page unknown';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }

  return (
    <div className="space-y-2" data-testid={flightPath ? 'flight-path-site-review' : 'classroom-site-review'}>
      {otherSites.length > 0 && (
        <p className="text-sm font-medium text-amber-700 dark:text-amber-300" role="status">
          {otherSites.length} {otherSites.length === 1 ? 'student is' : 'students are'} {flightPath ? 'outside this Flight Path' : 'on another site'}
        </p>
      )}
      <p className="text-xs text-muted-foreground">Uncheck any student you want to leave where they are.</p>
      <div tabIndex={0} role="group" aria-label={`Students included in ${controlName}`} data-testid="command-recipients-list"
        className="max-h-48 space-y-3 overflow-y-auto rounded-md border border-border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {Array.from(groups, ([label, students]) => (
          <div key={label}>
            <p className="font-medium">{label} ({students.length})</p>
            <ul className="pl-2">
              {students.map(row => (
                <li key={row.studentId} data-testid={`command-recipient-${row.studentId}`}
                  data-unavailable={unavailable.has(row.studentId) ? 'true' : undefined}>
                  <label className="flex flex-wrap items-center gap-x-2 py-1">
                    <input type="checkbox" className="h-4 w-4 accent-primary" checked={!excluded.has(row.studentId)}
                      aria-label={`Include ${row.name} in ${controlName}`} disabled={disabled}
                      onChange={event => onIncludeChange(row.studentId, event.target.checked)} />
                    <span>{row.name}</span>
                    {row.elsewhere && <span className="text-xs text-muted-foreground">{flightPath ? 'Outside this Flight Path' : 'On another site'}</span>}
                    {row.accessUnverified && <span className="text-xs text-muted-foreground">Classroom access varies by student</span>}
                    {row.signingIn && <span className="text-xs text-muted-foreground">Signing in</span>}
                    {unavailable.has(row.studentId) && <span className="text-xs text-muted-foreground">Unavailable</span>}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The frozen recipients of a classroom dialog: who it was opened for, by name,
 * and who can no longer receive it. Pass the dialog's description component as
 * `summaryAs` so the headline is announced when the dialog opens. `open` is the
 * dialog's own flag; nothing is drawn while a closing dialog animates out.
 * `offerCancel` is false in a dialog that closes with Done (Manage Tabs).
 */
export default function CommandRecipients({
  open = true,
  snapshot,
  unavailableIds = null,
  confirmIds = null,
  notice = '',
  offerCancel = true,
  showList = true,
  summaryAs: Summary = 'p',
  className,
}) {
  if (!open) return null;
  if (!snapshot) {
    return (
      <div className={cn('space-y-2', className)} data-testid="command-recipients">
        <Summary className="text-sm font-medium text-foreground" data-testid="command-recipients-summary">
          No recipients
        </Summary>
        <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100" data-testid="command-recipients-unavailable">
          {notice || RECIPIENTS_MISSING_MESSAGE}
        </p>
      </div>
    );
  }

  const unavailable = new Set(unavailableIds || []);
  const unavailableNames = snapshotRecipientNames(snapshot, unavailableIds);
  const alert = notice || (unavailableNames.length > 0
    ? unavailableRecipientsMessage(unavailableNames, { availableCount: confirmIds?.length || 0, offerCancel })
    : '');

  return (
    <div className={cn('space-y-2', className)} data-testid="command-recipients">
      <Summary className="text-sm font-medium text-foreground" data-testid="command-recipients-summary">
        {commandRecipientsHeadline(snapshot)}
      </Summary>
      {/* A keyboard stop, so a long list can be scrolled without a pointer.
          The dialog still opens in its first field (data-recipient-autofocus). */}
      {showList && <ul
        className="max-h-32 overflow-y-auto rounded-md border border-border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="Recipients"
        tabIndex={0}
        data-testid="command-recipients-list"
      >
        {snapshot.ids.map((id, index) => (
          <li
            key={id}
            className={unavailable.has(id) ? 'text-muted-foreground' : undefined}
            data-testid={`command-recipient-${id}`}
            data-unavailable={unavailable.has(id) ? 'true' : undefined}
          >
            {snapshot.names[index]}
            {unavailable.has(id) ? (
              <span className="text-xs text-amber-700 dark:text-amber-300">{" · can't receive right now"}</span>
            ) : null}
          </li>
        ))}
      </ul>}
      {alert ? (
        <p
          role="alert"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
          data-testid="command-recipients-unavailable"
        >
          {alert}
        </p>
      ) : null}
    </div>
  );
}
