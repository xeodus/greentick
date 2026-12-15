import { useEffect, useState, useRef, type ReactNode } from 'react';
import type { Detail } from './main.tsx';

type Run = Detail & { id: string; delivery: string; canRetry: boolean; retryAt: number };
type Session = { connected: boolean; last?: string };
const labels: Record<string, string> = {
  accepted: 'Alert accepted by Telegram',
  pending: 'Alert pending',
  sending: 'Sending alert…',
  uncertain: 'Delivery uncertain. Check Telegram. Sending again is blocked.',
  permanent_failure: 'Alert unavailable. Check the bot connection or try again later.',
  retryable_failure: 'Telegram asked us to wait. Retry after the time below.',
  cancelled: 'Delivery cancelled',
};
class DemoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const denied = (e: unknown): e is DemoError => e instanceof DemoError && [401, 403, 404].includes(e.status);
async function api<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/demo/' + path, {
    signal: signal ?? AbortSignal.timeout(32000),
    cache: 'no-store',
    ...(data
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {}),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body)
    throw new DemoError(
      response.status,
      body?.error ?? 'Demo unavailable. Historical evidence remains available.',
    );
  return body;
}
export function useDemoStatus() {
  const [available, setAvailable] = useState<boolean>();
  useEffect(() => {
    void api<{ interactive: boolean }>('status', undefined, AbortSignal.timeout(6000))
      .then((r) => setAvailable(r.interactive))
      .catch(() => setAvailable(false));
  }, []);
  return available;
}
const target = /^\/demo\/incidents\/([a-f0-9]{24})$/.exec(location.pathname)?.[1];
export function Demo({ render }: { render: (view: Detail) => ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [run, setRun] = useState<Run>();
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [code, setCode] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!('BroadcastChannel' in window)) return;
    const events = new BroadcastChannel('greentick-demo');
    channel.current = events;
    events.onmessage = (event) => {
      if (event.data === 'disconnected') {
        clearSession();
        location.replace('/dashboard');
      }
    };
    return () => {
      events.close();
      channel.current = null;
    };
  }, []);
  function clearSession() {
    setRun(undefined);
    setSession(undefined);
    setLink('');
    setCode('');
  }
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      if (denied(e)) clearSession();
      setError(
        e instanceof DemoError ? e.message : 'Connection interrupted. Refresh to check the latest result.',
      );
    } finally {
      setBusy(false);
    }
  }
  function show(r: Run) {
    setRun(r);
    history.replaceState(null, '', '/demo/incidents/' + r.incident.id);
  }
  useEffect(() => {
    void act(async () => {
      if (target) {
        const r = await api<Run>('incidents/' + target);
        setSession({ connected: true });
        show(r);
      } else {
        const s = await api<Session>('session', {});
        if (s.last) show(await api<Run>('incidents/' + s.last));
        setSession(s);
      }
    });
  }, []);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  const active = run?.incident.id;
  const waiting =
    !!run &&
    !run.incident.acknowledgedAt &&
    ['accepted', 'sending', 'pending', 'uncertain'].includes(run.delivery);
  useEffect(() => {
    if (!active || busy) return;
    let timer: ReturnType<typeof setTimeout>,
      count = 0,
      inFlight = false;
    const abort = new AbortController();
    async function refresh() {
      clearTimeout(timer);
      if (document.hidden || abort.signal.aborted || inFlight) return;
      inFlight = true;
      try {
        const r = await api<Run>(
          'incidents/' + active,
          undefined,
          AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]),
        );
        if (abort.signal.aborted) return;
        setRun(r);
        setError('');
      } catch (e) {
        if (abort.signal.aborted) return;
        if (denied(e)) {
          clearSession();
          setError(e.message);
          return;
        }
        setError(
          e instanceof DemoError && e.status === 503
            ? e.message
            : 'Reconnecting… Showing the last confirmed update.',
        );
      } finally {
        inFlight = false;
      }
      if (!waiting) return;
      if (++count < 45) timer = setTimeout(refresh, count < 15 ? 2000 : 10000);
      else setError('Automatic refresh paused. Refresh to check the latest review.');
    }
    if (waiting) timer = setTimeout(refresh, 2000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, waiting, busy]);
  useEffect(() => {
    setRetry(false);
    if (run?.canRetry) {
      const t = setTimeout(() => setRetry(true), Math.max(0, run.retryAt - Date.now() + 100));
      return () => clearTimeout(t);
    }
  }, [run?.canRetry, run?.retryAt]);
  const pair = () =>
    act(async () => {
      setCode('');
      setLink((await api<{ link: string }>('pair', {})).link);
    });
  const resolved = run?.incident.status === 'resolved';
  const stage = !session?.connected ? 0 : !run ? 1 : !run.incident.acknowledgedAt ? 2 : 3;
  return (
    <>
      <h1>
        Telegram <em>demo</em>
      </h1>
      <p>Follow one synthetic withdrawal from alert to recovery. No wallet required.</p>
      <ol className="steps" aria-label="Investigation progress">
        {['Pair', 'Investigate', 'Review', 'Recover'].map((label, index) => (
          <li
            key={label}
            className={index <= stage ? 'done' : ''}
            aria-current={!resolved && index === stage ? 'step' : undefined}
          >
            {resolved || index < stage ? '✓' : index + 1}　{label}
          </li>
        ))}
      </ol>
      <section className="journey">
        <div className="between">
          <small>Synthetic investigation · Telegram</small>
          {session?.connected && (
            <button
              disabled={busy}
              className="plain"
              onClick={() =>
                act(async () => {
                  await api('disconnect', {});
                  channel.current?.postMessage('disconnected');
                  clearSession();
                  location.replace('/demo?disconnected=1');
                })
              }
            >
              Disconnect
            </button>
          )}
        </div>
        <h2 aria-live="polite">
          {!session
            ? error
              ? 'Unable to continue'
              : 'Checking your session…'
            : !session.connected
              ? 'Connect your private chat'
              : !run
                ? 'Telegram connected'
                : resolved
                  ? 'Incident resolved'
                  : run.incident.acknowledgedAt
                    ? 'Review saved · incident open'
                    : labels[run.delivery]}
        </h2>
        {error && (
          <p role="alert" className="warn">
            {error} <a href={location.pathname}>Refresh</a> · <a href="/demo">Start over</a>
          </p>
        )}
        {session && !session.connected && (
          <>
            {location.search === '?disconnected=1' && (
              <p role="status">Disconnected. Previous demo incidents are no longer accessible.</p>
            )}
            <p>
              Send a synthetic liquidity alert to your own account. No live scans. Access expires after 24
              hours or when you disconnect.
            </p>
            {!link ? (
              <button disabled={busy} onClick={pair}>
                Connect Telegram
              </button>
            ) : (
              <>
                <a className="openchat" href={link} target="_blank" rel="noreferrer">
                  Open Telegram
                </a>
                <p>
                  Press Start in the bot chat. Return to this browser and enter the six digits here within
                  five minutes. Keep the link and code private.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(async () => {
                      setSession(await api<Session>('confirm', { code }));
                      setCode('');
                      setLink('');
                    });
                  }}
                >
                  <label>
                    Confirmation code
                    <input
                      required
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      pattern="[0-9]{6}"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  </label>
                  <button disabled={busy}>Confirm connection</button>
                  <button type="button" className="plain" disabled={busy} onClick={pair}>
                    New link
                  </button>
                </form>
              </>
            )}
          </>
        )}
        {session?.connected && !run && (
          <>
            <p>
              Investigate a saved synthetic withdrawal. If coverage fails, GreenTick will send one alert to
              your connected chat.
            </p>
            <button
              disabled={busy}
              onClick={() => act(async () => show(await api<Run>('investigations', { key })))}
            >
              Run demo investigation
            </button>
          </>
        )}
        {run && (
          <>
            {resolved && (
              <p>Coverage recovered in the same incident. The recovery evidence below is synthetic.</p>
            )}
            {resolved ? (
              <button
                onClick={() => {
                  setRun(undefined);
                  setKey(crypto.randomUUID());
                  history.replaceState(null, '', '/demo');
                }}
              >
                Start another example
              </button>
            ) : run.incident.acknowledgedAt ? (
              <>
                <p>Review recorded. Apply synthetic evidence to check whether coverage has returned.</p>
                <button
                  disabled={busy}
                  onClick={() =>
                    act(async () => show(await api<Run>('incidents/' + active + '/recover', {})))
                  }
                >
                  Run synthetic recovery
                </button>
              </>
            ) : run.delivery === 'accepted' ? (
              <p>
                Tap Acknowledge in Telegram, then return here. Reviewing an alert leaves the incident open.
              </p>
            ) : null}
            {run.canRetry && (
              <button
                disabled={!retry || busy}
                onClick={() => act(async () => show(await api<Run>('deliveries/' + run.id + '/retry', {})))}
              >
                Retry delivery after {new Date(run.retryAt).toLocaleTimeString()}
              </button>
            )}
          </>
        )}
        {busy && session && <span role="status">Working…</span>}
      </section>
      {run && render(run)}
      <a className="inspect" href="/dashboard">
        ← Historical decisions
      </a>
    </>
  );
}
