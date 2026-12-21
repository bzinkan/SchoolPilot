import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { overviewMonth } from '../../lib/adminOverviewCalendar';
import './AdminOverviewCalendar.css';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const calendarPath = '/classpilot/admin/scheduling?section=calendar';
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function MonthDates({ month }) {
  const offset = month.days[0].weekday;
  const weeks = Math.ceil((offset + month.days.length) / 7);
  return <table aria-label={month.title}>
    <thead><tr>{weekdays.map(name => <th key={name} scope="col" abbr={name}>{name.slice(0, 3)}</th>)}</tr></thead>
    <tbody>{Array.from({ length: weeks }, (_, week) => <tr key={week}>
      {weekdays.map((name, index) => {
        const day = month.days[week * 7 + index - offset];
        if (!day) return <td key={name} />;
        const label = [day.label, day.today && 'today', day.closed && 'school closure', day.exception].filter(Boolean).join(', ');
        return <td key={name}>
          <time dateTime={day.date} aria-label={label} aria-current={day.today ? 'date' : undefined}
            className={day.closed ? 'is-closure' : undefined}>
            {day.number}
            {day.exception && <span className="exception-mark" aria-hidden="true" />}
          </time>
        </td>;
      })}
    </tr>)}</tbody>
  </table>;
}

export default function AdminOverviewCalendar({ data, retry }) {
  const [selectedMonth, setSelectedMonth] = useState(null);
  const month = overviewMonth(data, selectedMonth);
  const exceptions = month?.days?.filter(day => day.exception) ?? [];

  return <section className="admin-overview-calendar" data-testid="admin-overview-calendar" aria-label="School calendar">
    <div className="month-heading">
      <h2 aria-live="polite" aria-atomic="true">{month?.title ?? 'School calendar'}</h2>
      {month && <>
        <button type="button" aria-label="Previous month" disabled={!month.previous} onClick={() => setSelectedMonth(month.previous)}>
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Next month" disabled={!month.next} onClick={() => setSelectedMonth(month.next)}>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </>}
    </div>
    {month?.days ? <>
      <MonthDates month={month} />
      <div className="month-legend"><span>Today</span><span>School closure</span></div>
      {exceptions.length > 0 && <ul aria-label="ClassPilot exceptions">
        {exceptions.map(day => <li key={day.date}>
          <span className="exception-mark" aria-hidden="true" />
          <strong>{shortDate.format(new Date(day.date))}</strong>
          <span>{day.exception}</span>
        </li>)}
      </ul>}
    </> : <p role="alert">Calendar unavailable</p>}
    <div className="month-summary">
      {month?.days
        ? <strong>{month.closures} school {month.closures === 1 ? 'closure' : 'closures'}</strong>
        : <button type="button" onClick={() => retry()}>Retry calendar</button>}
      <Link to={month ? `${calendarPath}&month=${month.month}` : calendarPath}>
        Open calendar <ArrowRight size={15} aria-hidden="true" />
      </Link>
    </div>
  </section>;
}
