import { useState } from 'react';

export default function Administrator({ app, submit }) {
  const [error, setError] = useState('');
  function save(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = form.elements.password.value;
    if (password !== form.elements.confirm.value) {
      setError('Passwords do not match.');
      return;
    }
    setError('');
    form.reset();
    submit('password', { password }, 'Password saved. Your school administrator account is ready.');
  }
  return <section className="ob-stack ob-card">
    <h2>Administrator sign-in</h2>
    <p>To use SchoolPilot as {app.contactEmail}, <a href="/login" target="_blank" rel="noreferrer">continue with Google</a> on the sign-in page. You can also set a password here.</p>
    <details>
      <summary>Set a password instead</summary>
      <form className="ob-stack" aria-label="Administrator password" onSubmit={save}>
        <p id="ob-password-rules">Use 12 to 64 characters with an uppercase letter, a lowercase letter and a number.</p>
        <label>New password<input type="password" required name="password" minLength={12} maxLength={64}
          pattern="(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9]).*" aria-describedby="ob-password-rules" autoComplete="new-password" /></label>
        <label>Confirm new password<input type="password" required name="confirm" maxLength={64} autoComplete="new-password" /></label>
        {error && <p role="alert">{error}</p>}
        <button className="ob-secondary" type="submit">Save password</button>
      </form>
    </details>
  </section>;
}
