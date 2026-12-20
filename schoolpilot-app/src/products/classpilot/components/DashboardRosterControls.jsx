import { Activity, AlertTriangle, Users, WifiOff } from 'lucide-react';

const cards = [
  {
    kind: 'online', id: 'online', label: 'Online Now', browserLabel: 'Browser online', students: 'online',
    icon: Users, color: 'bg-green-500 text-white', text: 'text-green-800 dark:text-green-300',
    background: 'border-green-500/20 bg-green-500/10 enabled:hover:bg-green-500/20 aria-pressed:ring-green-600',
  },
  {
    kind: 'idle', id: 'idle', label: 'Idle', browserLabel: 'Browser idle', students: 'idle',
    icon: Activity, color: 'bg-amber-500 text-slate-900', text: 'text-amber-800 dark:text-amber-300',
    background: 'border-amber-500/20 bg-amber-500/10 enabled:hover:bg-amber-500/20 aria-pressed:ring-amber-600',
  },
  {
    kind: 'signed_out', id: 'offline', label: 'Not logged in', browserLabel: 'Browser signed out', students: 'signed-out',
    icon: WifiOff, color: 'bg-slate-500 text-white', text: 'text-muted-foreground',
    background: 'border-slate-500/20 bg-slate-500/10 enabled:hover:bg-slate-500/20 aria-pressed:ring-slate-500',
  },
  {
    kind: 'off-task', id: 'offtask', label: 'Off-Task Alert', browserLabel: 'Browser off-task', students: 'off-task',
    icon: AlertTriangle, color: 'bg-red-500 text-white', text: 'text-red-800 dark:text-red-300',
    background: 'border-red-500/20 bg-red-500/10 enabled:hover:bg-red-500/20 aria-pressed:ring-red-600',
  },
];

export function RosterStatusCards({ sort, onSort, counts, available, known, browser }) {
  const active = cards.find(card => card.kind === sort);
  const label = card => browser ? card.browserLabel : card.label;
  return <>
    {cards.map(card => {
      const pressed = card.kind === sort;
      const Icon = card.icon;
      const title = available ? 'Sorting is available in Class and My room'
        : pressed ? 'Click again to restore normal order' : 'Show ' + card.students + ' students first';
      return <button key={card.kind} type="button" title={title} aria-pressed={pressed}
        onClick={() => onSort(pressed ? null : card.kind)}
        disabled={available || (!pressed && (!known || counts[card.kind] === 0))}
        data-stat={card.id} data-testid={'button-sort-' + card.id}
        className={'chrome-stat flex min-w-0 items-center gap-2 rounded-xl border p-3 text-left transition-colors sm:gap-4 sm:p-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default aria-pressed:ring-2 ' + card.background}>
        <span className={'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12 ' + card.color}>
          <Icon aria-hidden="true" className="h-5 w-5 sm:h-6 sm:w-6" />
        </span>
        <span className="min-w-0">
          <span className="block text-2xl font-bold tabular-nums text-foreground sm:text-[28px]" data-testid={'text-' + card.id + '-count'}>
            {known ? counts[card.kind] : '—'}
          </span>
          <span className={'block text-[13px] font-medium ' + card.text}>{label(card)}</span>
          <span className="sr-only">. {title}</span>
        </span>
      </button>;
    })}
    <p role="status" className={active ? 'page-heading col-span-full text-xs text-muted-foreground' : 'sr-only'} data-testid="student-sort-status">
      {active ? 'Showing ' + active.students + ' students first. Click ' + label(active) + ' again to reset.' : 'Showing students in normal order.'}
    </p>
  </>;
}

export function SavedRestrictionCount({ count }) {
  if (!count) return null;
  return <span aria-hidden="true" className="rounded bg-current/10 px-1 text-xs font-semibold tabular-nums">{count}</span>;
}

export function SavedRestrictionSummary({ counts, stale, onViewPath, onViewList, onReleaseAttention, attentionPending }) {
  if (!counts) return null;
  const active = [
    ['Focus', counts.focus], ['Tab limit', counts.tabs], ['Attention', counts.attention],
    ['Flight Path', counts.flightPath, counts.flightPathName, onViewPath],
    ['Block List', counts.blockList, counts.blockListName, onViewList],
  ].filter(([, count]) => count > 0);
  if (!active.length && !onReleaseAttention) return null;
  return <p data-testid="saved-restriction-summary" className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
    <span className="font-medium text-foreground">{stale ? 'Last known class settings' : 'Saved across class'}</span>
    {active.map(([name, count, title, onView]) => {
      const label = <>{name}{title && ' · ' + title} <strong className="tabular-nums">{count}</strong></>;
      return onView
        ? <button key={name} type="button" className="max-w-full truncate font-medium underline underline-offset-2 hover:text-foreground"
            onClick={onView} title={'View ' + name + ' status'}>{label}</button>
        : <span key={name} className="max-w-full truncate">{label}</span>;
    })}
    {counts.unknown > 0 && <span>{counts.unknown} unverified</span>}
    {onReleaseAttention && <button type="button" disabled={attentionPending || stale}
      className="rounded-md border px-2 py-1 font-medium text-foreground hover:bg-muted disabled:opacity-50"
      onClick={onReleaseAttention}>Release Eyes Up</button>}
  </p>;
}
