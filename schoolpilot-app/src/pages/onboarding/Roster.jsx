import { useState } from 'react';

const columns = ['firstName', 'lastName', 'email', 'gradeLevel', 'studentIdNumber'];
const template = 'data:text/csv;charset=utf-8,' + encodeURIComponent(columns.join(',') + '\r\n');

// Parse a header-based CSV, including quoted commas and doubled quotation marks.
// Send only recognized columns to preview, never the raw file or extra fields.
function readRoster(text) {
  const lines = [];
  let line = [], field = '', quoted = false, ended = false;
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; ended = true; }
    } else if (c === ',' || c === '\n') {
      line.push(field.trim());
      field = '';
      ended = false;
      if (c === '\n') {
        if (line.some(Boolean)) lines.push(line);
        line = [];
      }
    } else if (c === '"' && !field && !ended) quoted = true;
    else if (c === '"' || ended) throw new Error('Check the CSV quotation marks.');
    else field += c;
  }
  if (quoted || lines.length < 2) throw new Error('Include a header and at least one student. Check for open quotation marks.');
  const headers = lines.shift().map(name => {
    const key = name.toLowerCase().replace(/\[required\]/g, '').replace(/[\s_-]/g, '');
    if (key === 'emailaddress' || key === 'primaryemail') return 'email';
    if (key === 'grade') return 'gradeLevel';
    if (key === 'studentid') return 'studentIdNumber';
    return columns.find(c => c.toLowerCase() === key);
  });
  if (columns.some(c => headers.filter(v => v === c).length > 1) || !headers.includes('firstName') || !headers.includes('lastName')) {
    throw new Error('Use the template headers once each, including firstName and lastName.');
  }
  return lines.map((fields, i) => {
    if (fields.length !== headers.length) throw new Error('Check the number of columns in student row ' + (i + 1) + '.');
    return Object.fromEntries(headers.flatMap((key, j) => key ? [[key, fields[j]]] : []));
  });
}

export default function Roster({ app, submit }) {
  const [error, setError] = useState('');
  const [rows, setRows] = useState(null);
  const [reading, setReading] = useState(false);
  const classpilot = app.quote.products.includes('CLASSPILOT');
  const { rosterCount, preview } = app.setup;
  if (Object.keys(app.activated ?? {}).length) return (
    <section className="ob-card ob-stack">
      <h2>Student roster</h2>
      <p>{rosterCount} students enrolled. An app is already active. <a href="/login">Sign in to school administration</a> to make roster changes.</p>
    </section>
  );

  async function previewFile(event) {
    event.preventDefault();
    const file = event.currentTarget.elements.roster.files[0];
    setReading(true);
    setError('');
    setRows(null);
    try {
      const records = readRoster(await file.text());
      if (records.length > 5000) throw new Error('Split the roster into files of up to 5,000 students.');
      if (await submit('setup', { action: 'preview', rows: records }, 'Check the preview before importing.')) setRows(records);
    } catch (err) {
      setError(err.message);
    } finally {
      setReading(false);
    }
  }

  return <section className="ob-card ob-stack">
    <h2>Student roster</h2>
    {rosterCount > 0 && <p>{rosterCount} of {app.quote.studentCount} student seats in use across your apps.</p>}
    <details open={!rosterCount}>
      <summary>{rosterCount ? 'Add more students' : 'Import from CSV'}</summary>
      <form className="ob-stack" onSubmit={previewFile}>
        <p><a href={template} download="schoolpilot-roster.csv">Download the CSV template</a>. Include first and last names. {classpilot && 'Add a grade and individual school email for each student. Leave out shared accounts. '}Use @{app.studentDomain} for student email addresses. Limit each file to 5,000 students.</p>
        <details>
          <summary>Use a Google Admin Directory CSV</summary>
          <p>Export students only. First Name, Last Name and Email Address map to firstName, lastName and email. Add a Grade column for ClassPilot. Keep Student ID for unique identifiers. Remove sensitive and unused columns before uploading.</p>
        </details>
        <label>Student roster CSV<input type="file" required name="roster" accept=".csv,text/csv" disabled={reading}
          onChange={() => { setRows(null); setError(''); }} /></label>
        {error && <p role="alert">{error}</p>}
        <button className="ob-secondary" type="submit" disabled={reading}>Preview roster</button>
      </form>
      {preview && rows && <div className="ob-note ob-stack">
        <strong>{preview.rows} student rows · {preview.errors.length} errors</strong>
        {preview.errors.length ? <>
          <p>Correct the file and preview it again. If you need more seats, contact SchoolPilot to revise your order.</p>
          <ul>{preview.errors.slice(0, 20).map((result, i) => <li key={i}>Row {result.row} · {result.error}</li>)}</ul>
          {preview.errors.length > 20 && <small>Showing the first 20 errors.</small>}
        </> : <button className="ob-action" onClick={async () => {
          if (await submit('setup', { action: 'import', rows }, 'Roster imported.')) setRows(null);
        }}>Import {rows.length} {rows.length === 1 ? 'student' : 'students'}</button>}
      </div>}
    </details>
  </section>;
}
