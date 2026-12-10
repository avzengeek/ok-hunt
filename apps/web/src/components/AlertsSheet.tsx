// Menu > Phone alerts: turn "great duck day" notifications on or off.
import { useEffect, useState } from 'react';
import { alertSupport, currentSubscription, disableAlerts, enableAlerts, permission } from '../alerts';
import { api } from '../api';
import { Sheet } from './Sheet';

export function AlertsSheet({ onToast, onClose }: { onToast: (m: string) => void; onClose: () => void }) {
  const support = alertSupport();
  const [on, setOn] = useState<boolean | null>(null); // null: still checking
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    currentSubscription().then((s) => setOn(!!s && permission() === 'granted'), () => setOn(false));
  }, []);

  async function toggle() {
    setBusy(true);
    try {
      if (on) {
        await disableAlerts();
        setOn(false);
      } else {
        await enableAlerts();
        setOn(true);
        onToast('Alerts are on.');
      }
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    try {
      const r = await api.pushTest();
      onToast(r.sent ? 'Test sent. It should arrive in a few seconds.' : 'Nothing was sent: alerts are not on for this account.');
    } catch (err) {
      onToast(`Could not send a test: ${(err as Error).message}`);
    }
  }

  return (
    <Sheet title="Phone alerts" onClose={onClose}>
      <p className="hint">
        Get a notification when tomorrow or the day after looks <b>great</b> for ducks on any property. At most one
        per day, sent through Apple’s or Google’s standard notification service.
      </p>

      {support === 'needs-home-screen' && (
        <p className="hint warn">
          On iPhone, alerts only work in the app added to your home screen (iOS 16.4 or later). In Safari, tap Share,
          then Add to Home Screen, and open it from there.
        </p>
      )}
      {support === 'unsupported' && <p className="hint warn">This browser can’t receive alerts.</p>}

      {support === 'ok' && (
        <>
          <button
            type="button"
            className={'toggle-row' + (on ? ' on' : '')}
            role="switch"
            aria-checked={!!on}
            disabled={busy || on === null}
            onClick={toggle}
          >
            <span className="toggle-text">
              <span className="toggle-label">Great duck day alerts</span>
              <span className="toggle-desc">On this phone only. Turn on for each phone you use.</span>
            </span>
            <span className="switch" aria-hidden />
          </button>
          {permission() === 'denied' && (
            <p className="hint warn">Notifications are blocked. Allow them for this app in the phone’s Settings.</p>
          )}
          {on && (
            <div className="actions">
              <button type="button" className="btn" onClick={test}>Send a test</button>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
