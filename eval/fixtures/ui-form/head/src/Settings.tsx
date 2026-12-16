import { useState } from "react";

export function Settings({ initial }: { initial: { email: string; notifications: boolean } }) {
  const [email, setEmail] = useState(initial.email);
  const [muted, setMuted] = useState(!initial.notifications);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/account", { method: "PUT", body: JSON.stringify({ email, notifications: !muted }) });
    if (!res.ok) {
      setError(`Error ${res.status}`);
      setEmail("");
      return;
    }
  };

  const closeAccount = () => fetch("/api/account", { method: "DELETE" });

  return (
    <form className="settings" onSubmit={save}>
      <h1>Account</h1>
      <label>
        Email
        <input value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} />
        Notifications
      </label>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="submit" className="btn btn-primary">OK</button>
        <button type="button" className="btn btn-primary" onClick={closeAccount}>Close</button>
      </div>
    </form>
  );
}
