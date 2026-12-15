import { useEffect, useState } from "react";
import { api, type PushRegistration } from "../api";
import { enablePush, getPushStatus, type PushStatus } from "../push";

function registeredAt(registration: PushRegistration) {
  return new Date(registration.created_at).toLocaleString();
}

export function PushSettings() {
  const [state, setState] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void getPushStatus().then(
      (result) => {
        if (active) setState(result);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function update(action: () => Promise<PushStatus>) {
    setBusy(true);
    setError(false);
    try {
      setState(await action());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  function remove(registration: PushRegistration) {
    const prompt = `Turn off notifications for the registration from ${registeredAt(registration)}? Notifications will stay on here.`;
    if (!window.confirm(prompt)) return;
    void update(async () => {
      await api.removePushSubscription(registration.id);
      return getPushStatus();
    });
  }

  if (error) {
    return (
      <button className="push-banner" type="button" onClick={() => void update(getPushStatus)}>
        Couldn’t verify notification settings. Try again
      </button>
    );
  }
  if (!state) return null;
  if (state.status !== "on") {
    const labels = {
      denied: "Notifications blocked in browser settings",
      unsupported: "Notifications not available on this device",
      off: busy ? "Enabling notifications…" : "Enable push notifications",
    };
    return (
      <button
        className="push-banner"
        type="button"
        disabled={busy || state.status !== "off"}
        onClick={() => void update(enablePush)}
      >
        {labels[state.status]}
      </button>
    );
  }

  const count = state.subscriptions.length;
  return (
    <details className="push-banner on">
      <summary>Notifications on · {count === 1 ? "Here only" : `${count} registrations`}</summary>
      <ul className="pending-list">
        {state.subscriptions.map((registration) => (
          <li key={registration.id}>
            <div>
              {registration.current ? "Here" : "Other app or browser"}
              <span className="muted small">{registeredAt(registration)}</span>
            </div>
            {!registration.current && (
              <button
                className="btn danger"
                type="button"
                disabled={busy}
                aria-label={`Turn off notifications for ${registeredAt(registration)}`}
                onClick={() => remove(registration)}
              >
                Turn off
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
