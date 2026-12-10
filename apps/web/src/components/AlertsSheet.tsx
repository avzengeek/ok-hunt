// Menu > Phone alerts: turn notifications on or off for this phone, and pick
// which ones: "great day" alerts per forecast (ducks, deer, fish), and the
// evening-before plan for anyone booked on a stand (Milestone 10).
import { useEffect, useState } from 'react';
import { ALERT_TOPICS, type AlertTopic } from '@ok-hunt/shared';
import { alertSupport, alertTopics, currentSubscription, disableAlerts, enableAlerts, permission, setAlertTopics } from '../alerts';
import { api } from '../api';
import { Sheet } from './Sheet';

const WHAT: Record<AlertTopic, { label: string; desc?: string }> = {
  duck: { label: 'Great duck days' },
  deer: { label: 'Great deer days' },
  fish: { label: 'Great fishing days' },
  plan: { label: "Tomorrow's plan", desc: 'Between 7 and 10 PM when you’re booked on a stand: the wind at your sit, legal light and the best forecast.' },
};

export function AlertsSheet({ onToast, onClose }: { onToast: (m: string) => void; onClose: () => void }) {
  const support = alertSupport();
  const [on, setOn] = useState<boolean | null>(null); // null: still checking
  // Which forecasts alert this phone. Before alerts are on, the choice for
  // when they're turned on (ducks, like before deer and fish existed).
  const [topics, setTopics] = useState<AlertTopic[]>(['duck']);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    currentSubscription().then(async (s) => {
      const isOn = !!s && permission() === 'granted';
      setOn(isOn);
      if (isOn) {
        // Offline: keep the default list showing; it can be changed later.
        const saved = await alertTopics().catch(() => null);
        if (saved) setTopics(saved);
      }
    }, () => setOn(false));
  }, []);

  async function toggle() {
    setBusy(true);
    try {
      if (on) {
        await disableAlerts();
        setOn(false);
      } else {
        await enableAlerts(topics.length ? topics : ['duck']);
        if (!topics.length) setTopics(['duck']);
        setOn(true);
        onToast('Alerts are on.');
      }
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleTopic(key: AlertTopic) {
    const next = topics.includes(key) ? topics.filter((t) => t !== key) : [...topics, key];
    const before = topics;
    setTopics(next);
    if (!on) return;
    try {
      await setAlertTopics(next);
    } catch (err) {
      setTopics(before);
      onToast(`Could not change alerts: ${(err as Error).message}`);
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
        Get a notification when tomorrow or the day after looks <b>great</b> on any property, and the evening before
        a sit you’re booked for. At most one of each per day, sent through Apple’s or Google’s standard notification
        service.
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
              <span className="toggle-label">Alerts on this phone</span>
              <span className="toggle-desc">Turn on for each phone you use.</span>
            </span>
            <span className="switch" aria-hidden />
          </button>

          {on && (
            <div className="alert-topics">
              {ALERT_TOPICS.map((key) => {
                const checked = topics.includes(key);
                return (
                  <button key={key} type="button" className={'toggle-row' + (checked ? ' on' : '')} role="switch"
                    aria-checked={checked} onClick={() => toggleTopic(key)}>
                    <span className="toggle-text">
                      <span className="toggle-label">{WHAT[key].label}</span>
                      {WHAT[key].desc && <span className="toggle-desc">{WHAT[key].desc}</span>}
                    </span>
                    <span className="switch" aria-hidden />
                  </button>
                );
              })}
              {!topics.length && <p className="hint">All are off: this phone won’t get any alerts.</p>}
            </div>
          )}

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
