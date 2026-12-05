"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import * as chain from "../src/chain/client";
import { getRuleAddress, DEFAULT_RULE_PROGRAM } from "../src/chain/rule";

type Market = Awaited<ReturnType<typeof chain.readMilestone>>;
type Session = Parameters<typeof chain.createMilestone>[0];
type Wallet = ReturnType<typeof chain.discoverWallets>[number];
type Quote = Awaited<ReturnType<typeof chain.getQuote>>;
type Metrics = {
  status: string;
  participants: number;
  trades: number;
  volumeRaw: string;
  feesRaw: string;
  asOfSlot: number;
};
type Side = "yes" | "no";
type Dialog = "wallet" | "create" | null;
type TxState = {
  signature: string;
  status: "confirmed" | "failed" | "unknown" | "expired";
  expiry?: number;
  market?: string;
};
const sample = {
  title: "Will Atlas ship its public beta by demo day?",
  criterion:
    "A reviewer can open the public beta, create a workspace, and invite a teammate using the published release link.",
};
const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const dateFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const linkFor = (signature: string) =>
  "https://explorer.solana.com/tx/" +
  encodeURIComponent(signature) +
  "?cluster=devnet";
const accountLink = (key: string) =>
  "https://explorer.solana.com/address/" +
  encodeURIComponent(key) +
  "?cluster=devnet";
const shorten = (s: string) =>
  s.length > 14 ? s.slice(0, 5) + "…" + s.slice(-5) : s;
const pretty = (n: string | number) =>
  Number.isFinite(Number(n)) ? fmt.format(Number(n)) : "—";
const describe = (e: unknown) =>
  e instanceof Error
    ? e.message
    : "The request could not be completed. Please try again.";
const receiptKey = chain.receiptKey;

function Mark() {
  return (
    <svg
      viewBox="0 0 32 32"
      width="32"
      height="32"
      fill="none"
      aria-hidden="true"
    >
      <rect x="1" y="1" width="30" height="30" rx="8" fill="currentColor" />
      <path
        d="M8 22V10h5.5c4 0 6 2.5 6 6s-2 6-6 6H8Zm4-3.5h1.5c1.4 0 2.3-1 2.3-2.5s-.9-2.5-2.3-2.5H12v5Z"
        fill="#172519"
      />
      <path d="m21.5 10 2.7 0-4.3 12h-2.6z" fill="#172519" />
    </svg>
  );
}
function Arrow({ back = false }: { back?: boolean }) {
  return <span aria-hidden="true">{back ? "←" : "↗"}</span>;
}
function Button({
  children,
  onClick,
  disabled,
  kind = "plain",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  kind?: string;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={"btn " + kind}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const origin = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (origin instanceof HTMLElement) origin.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{title}</h2>
          <button className="close" onClick={close} aria-label="Close dialog">
            ×
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export default function MarketApp() {
  const [target, setTarget] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [market, setMarket] = useState<Market | null>(null);
  const [loadError, setLoadError] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [modal, setModal] = useState<Dialog>(null);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [epoch, setEpoch] = useState(0);
  const [now, setNow] = useState(0);
  const [side, setSide] = useState<Side>("yes");
  const [amount, setAmount] = useState("5");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [evidence, setEvidence] = useState("");
  const [tx, setTx] = useState<TxState | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "settlement">(
    "overview",
  );
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [createAfterConnect, setCreateAfterConnect] = useState(false);

  useEffect(() => {
    function read() {
      const value = new URLSearchParams(location.search).get("market");
      setTarget(value);
      setMarket(null);
      setLoadError("");
      setQuote(null);
      setReady(true);
    }
    read();
    setNow(Math.floor(Date.now() / 1000));
    try {
      const saved = JSON.parse(localStorage.getItem(receiptKey) || "null");
      if (
        saved &&
        /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(saved.signature) &&
        ["confirmed", "failed", "unknown", "expired"].includes(saved.status)
      )
        setTx(saved);
    } catch {}
    const tick = window.setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      1000,
    );
    window.addEventListener("popstate", read);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("popstate", read);
    };
  }, []);
  useEffect(() => {
    if (target === null) return;
    let active = true;
    let inflight = false;
    const read = async () => {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(target)) {
        setLoadError("This link does not contain a valid Solana address.");
        return;
      }
      if (inflight) return;
      inflight = true;
      try {
        const next = await chain.readMilestone(target, session?.address);
        if (active) {
          setMarket(next);
          setLoadError("");
        }
      } catch (e) {
        if (active) setLoadError(describe(e));
      } finally {
        inflight = false;
      }
    };
    void read();
    const interval = window.setInterval(() => {
      if (!document.hidden) void read();
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [target, session, epoch]);
  useEffect(() => {
    setMetrics(null);
    if (!target || !market) return;
    const controller = new AbortController();
    fetch(
      "/api/markets/" +
        encodeURIComponent(
          getRuleAddress(
            target,
            process.env.NEXT_PUBLIC_GREENTICK_PROGRAM_ID || DEFAULT_RULE_PROGRAM,
          ),
        ) +
        "/metrics",
      { signal: controller.signal },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((value) => {
        if (!controller.signal.aborted && value?.status === "ready")
          setMetrics(value);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [target, market]);

  function storeReceipt(receipt: TxState) {
    setTx(receipt);
    try {
      localStorage.setItem(receiptKey, JSON.stringify(receipt));
    } catch {}
  }
  async function act(job: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    setFormError("");
    try {
      await job();
    } catch (e) {
      if (e instanceof chain.PendingTransactionError)
        storeReceipt(e.pending);
      setNotice(describe(e));
      setFormError(describe(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function receipt(signature: string) {
    storeReceipt({ signature, status: "confirmed" });
    setEpoch((n) => n + 1);
    setQuote(null);
  }
  function walletDialog(willCreate = false) {
    setCreateAfterConnect(willCreate);
    setNotice("");
    setFormError("");
    setWallets(chain.discoverWallets());
    setModal("wallet");
  }
  function showCreate() {
    setCreateAfterConnect(false);
    setFormError("");
    setNotice("");
    setModal("create");
  }
  function jumpMarket(key: string) {
    history.pushState(null, "", "/?market=" + encodeURIComponent(key));
    setMarket(null);
    setCopied(false);
    setMetrics(null);
    setActiveTab("overview");
    setTarget(key);
    setLoadError("");
    setQuote(null);
  }
  function changeSide(value: Side) {
    setSide(value);
    setQuote(null);
  }
  function changeAmount(value: string) {
    setAmount(value);
    setQuote(null);
  }
  const sampleView = ready && target === null;
  const shown = sampleView ? sample : market;
  const validQuote =
    !!quote &&
    quote.market === target &&
    quote.side === side &&
    quote.amount === amount &&
    quote.expiresAt > now;
  const inReview =
    !!market &&
    now >= market.tradingClose &&
    now < market.reviewDeadline &&
    !market.outcome;
  const open =
    !!market && !loadError && !market.outcome && now < market.tradingClose;
  const approvals = market?.approvals.filter(Boolean).length ?? 0;
  const outcome =
    market?.outcome === 1 ? "YES" : market?.outcome === 2 ? "NO" : "";
  const stateName = sampleView
    ? "View-only sample"
    : outcome
      ? "Resolved · " + outcome
      : open
        ? "Trading open"
        : inReview
          ? "In review"
          : "Awaiting settlement";
  const closeLabel = market
    ? dateFmt.format(market.tradingClose * 1000)
    : "Demo day";
  const reviewer = !!(session && market?.reviewers.includes(session.address));
  const approved = !!(
    session && market?.approvals[market.reviewers.indexOf(session.address)]
  );
  const canSettle =
    !!market &&
    !outcome &&
    !open &&
    (approvals >= 2 || now >= market.reviewDeadline);
  const blocked = busy || !!loadError || tx?.status === "unknown";
  async function forecast() {
    if (!session) {
      walletDialog();
      return;
    }
    if (!market || !target || !open) return;
    await act(async () => {
      if (!validQuote || !quote) {
        setQuote(await chain.getQuote(target, side, amount));
        return;
      }
      receipt(await chain.trade(session, quote));
    });
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (!session) {
      walletDialog(true);
      return;
    }
    const get = (k: string) => String(fields.get(k) ?? "").trim();
    await act(async () => {
      const result = await chain.createMilestone(session, {
        title: get("title"),
        criterion: get("criterion"),
        reviewers: [get("r1"), get("r2"), get("r3")],
        tradingClose: Math.floor(new Date(get("close")).getTime() / 1000),
        reviewDeadline: Math.floor(new Date(get("deadline")).getTime() / 1000),
        seedAmount: get("seed"),
      });
      setModal(null);
      setDraft({});
      receipt(result.signature);
      jumpMarket(result.market);
    });
  }
  const perform = (fn: (s: Session, m: string) => Promise<string>) => {
    if (session && target)
      void act(async () => receipt(await fn(session, target)));
    else walletDialog();
  };
  return (
    <div className="shell">
      <header className="nav">
        <div className="nav-inner">
          <a className="wordmark" href="/" aria-label="GreenTick home">
            <Mark />
            GreenTick
          </a>
          <span className="nav-tag">Milestone markets</span>
          <div className="nav-actions">
            <span className="network">
              <i />
              Solana devnet
            </span>
            <Button
              onClick={() => {
                if (session) {
                  setSession(null);
                  setMarket(null);
                  setQuote(null);
                } else walletDialog();
              }}
              kind="nav-wallet"
            >
              {session
                ? "Disconnect " + shorten(session.address)
                : "Connect wallet"}
            </Button>
          </div>
        </div>
      </header>
      <main className="container">
        <div className="pagehead">
          <div>
            <div className="section-label">
              <span className="tiny-square" /> Market desk
            </div>
            <h1>Milestone markets</h1>
          </div>
          <Button onClick={showCreate} kind="primary">
            <span aria-hidden="true">＋</span> Create market
          </Button>
        </div>
        {!ready || (target && !market && !loadError) ? (
          <section className="panel blank" aria-live="polite">
            <h2>Loading market…</h2>
            <p>Reading the milestone rules from Solana devnet.</p>
          </section>
        ) : !shown ? (
          <section className="panel blank">
            <h2>Market unavailable</h2>
            <p>{loadError}</p>
            <Button onClick={() => setEpoch((n) => n + 1)}>Retry</Button>{" "}
            <a href="/">Return to market desk</a>
          </section>
        ) : (
          <>
            <section className="hero">
              <div className="hero-content">
                <div className="hero-tags">
                  <span className="status">
                    <i />
                    {stateName}
                  </span>
                  <span className="category">Binary forecast</span>
                </div>
                <h2>{shown.title}</h2>
                <div className="hero-meta">
                  <span>
                    Trading closes <b>{closeLabel}</b>
                  </span>
                  <span className="hero-dot">/</span>
                  <span>
                    Review quorum <b>2 of 3</b>
                  </span>
                </div>
              </div>
              <div className="hero-art" aria-hidden="true">
                <div className="art-grid" />
                <div className="rings">
                  <i />
                  <i />
                  <i />
                </div>
                <span className="cross p1">+</span>
                <span className="cross p2">+</span>
                <span className="cross p3">+</span>
                <span className="cross p4">+</span>
              </div>
            </section>
            {loadError && market && (
              <p className="notice" role="status">
                Last loaded market data. Refresh failed: {loadError}
              </p>
            )}
            <div className="desk-grid">
              <div className="main-column">
                <section className="panel rules">
                  <div className="tabs" aria-label="Market details">
                    <button
                      aria-pressed={activeTab === "overview"}
                      onClick={() => setActiveTab("overview")}
                    >
                      Overview
                    </button>
                    <button
                      aria-pressed={activeTab === "settlement"}
                      onClick={() => setActiveTab("settlement")}
                    >
                      Review & settlement
                    </button>
                  </div>
                  {activeTab === "overview" ? (
                    <div className="content">
                      <div className="section-label">Resolution criteria</div>
                      <h3>What counts as shipped?</h3>
                      <p className="criterion">{shown.criterion}</p>
                      {market && (
                        <p className="small">
                          Organizer{" "}
                          <a
                            href={accountLink(market.organizer)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {shorten(market.organizer)} <Arrow />
                          </a>
                        </p>
                      )}
                      <div className="quorum">
                        <span className="quorum-icon" aria-hidden="true">
                          ✓
                        </span>
                        <div>
                          <b>Two reviewers must attest</b>
                          <p>
                            The market resolves YES when two of the three named
                            reviewers approve by the review deadline. Otherwise
                            it resolves NO.
                          </p>
                        </div>
                      </div>
                      {market && (
                        <p className="small">
                          Review deadline{" "}
                          <b>{dateFmt.format(market.reviewDeadline * 1000)}</b>
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="content">
                      <div className="section-label">Review quorum</div>
                      <h3>
                        {sampleView
                          ? "How review works"
                          : approvals + " of 3 reviewers approved"}
                      </h3>
                      <p>
                        Named reviewers inspect the milestone and attach an
                        evidence reference to their approval.
                      </p>
                      {market?.reviewers.map((address, i) => (
                        <div className="reviewer" key={address}>
                          <div>
                            <small>Reviewer {i + 1}</small>{" "}
                            <a
                              href={accountLink(address)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {shorten(address)} <Arrow />
                            </a>
                          </div>
                          <b>
                            {market.approvals[i]?.startsWith("https://") ? (
                              <a
                                href={market.approvals[i]}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                View evidence <Arrow />
                              </a>
                            ) : market.approvals[i] ? (
                              "Approved"
                            ) : (
                              "Pending"
                            )}
                          </b>
                        </div>
                      ))}
                      {reviewer && !approved && inReview && (
                        <label>
                          Evidence reference
                          <input
                            value={evidence}
                            onChange={(e) => setEvidence(e.target.value)}
                            type="url"
                            maxLength={192}
                            placeholder="https://…"
                          />
                          <Button
                            disabled={blocked || !evidence.trim()}
                            onClick={() =>
                              perform((s, m) =>
                                chain.attest(s, m, evidence.trim()),
                              )
                            }
                          >
                            Attest milestone
                          </Button>
                        </label>
                      )}
                      {market && !outcome && (
                        <Button
                          disabled={blocked || !canSettle}
                          onClick={() => perform(chain.settle)}
                        >
                          {session ? "Settle market" : "Connect to settle"}
                        </Button>
                      )}
                      {sampleView && (
                        <p className="sample-hint">
                          Create a market to select reviewers and set a review
                          deadline.
                        </p>
                      )}
                    </div>
                  )}
                </section>
                <section className="panel activity">
                  <div className="title-row">
                    <h3>On-chain activity</h3>
                    <span className="quiet-pill">
                      {metrics ? "Finalized" : "Devnet"}
                    </span>
                  </div>
                  {metrics ? (
                    <>
                      <div className="metric-grid">
                        {[
                          ["Participants", String(metrics.participants)],
                          ["Trades", String(metrics.trades)],
                          [
                            "Volume · mUSDC",
                            pretty(Number(metrics.volumeRaw) / 1e6),
                          ],
                          [
                            "Fees · mUSDC",
                            pretty(Number(metrics.feesRaw) / 1e6),
                          ],
                        ].map(([k, v]) => (
                          <div key={k}>
                            <small>{k}</small>
                            <b>{v}</b>
                          </div>
                        ))}
                      </div>
                      <small>Through finalized slot {metrics.asOfSlot}</small>
                    </>
                  ) : (
                    <p>
                      {sampleView
                        ? "Live markets show finalized traders, trades, volume and fees here."
                        : "Finalized metrics are currently unavailable."}
                    </p>
                  )}
                </section>
                {market && (
                  <section className="panel activity">
                    <div className="title-row">
                      <h3>Your position</h3>
                      <span className="quiet-pill">Devnet</span>
                    </div>
                    {session ? (
                      <>
                        <p>
                          YES {pretty(market.yesBalance)} · NO{" "}
                          {pretty(market.noBalance)} ·{" "}
                          {pretty(market.usdcBalance)} mUSDC available
                        </p>
                        <div className="action-row">
                          {outcome && (
                            <Button
                              disabled={
                                blocked ||
                                Number(
                                  outcome === "YES"
                                    ? market.yesBalance
                                    : market.noBalance,
                                ) <= 0
                              }
                              onClick={() => perform(chain.claim)}
                            >
                              Claim winnings
                            </Button>
                          )}
                          {outcome && market.lpShares !== "0" && (
                            <Button
                              disabled={blocked}
                              onClick={() => perform(chain.recoverLiquidity)}
                            >
                              Recover liquidity
                            </Button>
                          )}
                        </div>
                      </>
                    ) : (
                      <p>
                        Connect your wallet to see your outcome tokens and
                        claims.
                      </p>
                    )}
                  </section>
                )}
              </div>
              <aside className="ticket panel">
                <div className="title-row">
                  <div className="section-label">
                    <span className="tiny-square" /> Forecast ticket
                  </div>
                  <span className="quiet-pill">mUSDC</span>
                </div>
                <h3>Take a side</h3>
                <p>Will the milestone meet its criteria?</p>
                <div className="sides">
                  {(["yes", "no"] as const).map((x) => (
                    <button
                      key={x}
                      className={side === x ? "picked " + x : x}
                      aria-pressed={side === x}
                      aria-label={"Forecast " + x.toUpperCase()}
                      onClick={() => changeSide(x)}
                    >
                      <span>
                        {x === "yes" ? "↗" : "↘"} {x.toUpperCase()}
                      </span>
                      <small>
                        {market
                          ? pretty(
                              (x === "yes"
                                ? market.yesPrice
                                : 1 - market.yesPrice) * 100,
                            ) + "%"
                          : "—"}
                      </small>
                    </button>
                  ))}
                </div>
                <label htmlFor="amount">Forecast amount</label>
                <div className="amount">
                  <input
                    id="amount"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => changeAmount(e.target.value)}
                  />
                  <b>mUSDC</b>
                </div>
                <div className="amounts">
                  {["5", "10", "25", "50"].map((n) => (
                    <button
                      key={n}
                      aria-pressed={amount === n}
                      onClick={() => changeAmount(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                {quote && validQuote && (
                  <dl className="quote">
                    <div>
                      <dt>Estimated tokens</dt>
                      <dd>{quote.output}</dd>
                    </div>
                    <div>
                      <dt>Minimum received</dt>
                      <dd>{quote.minimum}</dd>
                    </div>
                    <div>
                      <dt>Fee included</dt>
                      <dd>{quote.fee} mUSDC</dd>
                    </div>
                  </dl>
                )}
                <Button
                  kind="dark wide"
                  disabled={
                    !open ||
                    blocked ||
                    !/^\d+(\.\d{1,6})?$/.test(amount) ||
                    Number(amount) <= 0
                  }
                  onClick={() => void forecast()}
                >
                  {busy
                    ? "Working…"
                    : sampleView
                      ? "Submit forecast"
                      : !open
                        ? "Trading closed"
                        : !session
                          ? "Connect to forecast"
                          : validQuote
                            ? "Submit forecast"
                            : "Preview forecast"}{" "}
                  <span aria-hidden="true">→</span>
                </Button>
                <p className="ticket-note">
                  {sampleView
                    ? "This sample is read-only. Create or open a devnet market to forecast."
                    : "Devnet test funds only. Your forecast can lose its full value."}
                </p>
                {market && (
                  <a
                    className="fund-link"
                    href="https://pm-amm-devnet.vercel.app"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get test mUSDC <Arrow />
                  </a>
                )}
              </aside>
            </div>
            {target && market && (
              <div className="share">
                <a
                  href={accountLink(
                    getRuleAddress(
                      target,
                      process.env.NEXT_PUBLIC_GREENTICK_PROGRAM_ID ||
                        DEFAULT_RULE_PROGRAM,
                    ),
                  )}
                  target="_blank"
                  rel="noreferrer"
                >
                  View rules on Explorer <Arrow />
                </a>
                <Button
                  onClick={() =>
                    void act(async () => {
                      await navigator.clipboard.writeText(location.href);
                      setCopied(true);
                    })
                  }
                >
                  {copied ? "Link copied" : "Copy market link"}
                </Button>
              </div>
            )}
          </>
        )}
        {notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}
        {tx && (
          <div className="receipt" role="status">
            <div>
              <b>
                {tx.status === "confirmed"
                  ? "Transaction confirmed"
                  : tx.status === "failed"
                    ? "Transaction failed"
                    : tx.status === "expired"
                    ? "Transaction expired. Request a fresh quote to retry."
                    : "Transaction status unknown"}
              </b>
              <a href={linkFor(tx.signature)} target="_blank" rel="noreferrer">
                View receipt {shorten(tx.signature)} <Arrow />
              </a>
            </div>
            {tx.status === "unknown" && (
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const status = await chain.reconcileSignature(tx.signature, undefined, tx.expiry);
                    if (status === "confirmed" && tx.market) jumpMarket(tx.market);
                    storeReceipt({ ...tx, status });
                    setEpoch((n) => n + 1);
                  })
                }
              >
                Check status
              </Button>
            )}
          </div>
        )}
      </main>
      <footer>
        <div className="footer-inner">
          <span className="footbrand">
            <Mark />
            GreenTick
          </span>
          <span>Solana devnet · Test funds only</span>
        </div>
      </footer>
      {modal === "wallet" && (
        <Modal title="Connect a wallet" close={() => setModal(null)}>
          <p>Choose a Solana wallet for this devnet session.</p>
          <p><a href="https://pm-amm-devnet.vercel.app" target="_blank" rel="noreferrer">Get mock USDC</a> · <a href="https://faucet.solana.com/" target="_blank" rel="noreferrer">Get devnet SOL</a></p>
          {wallets.length ? (
            wallets.map((w) => (
              <Button
                key={w.name}
                disabled={busy}
                kind="wallet-option"
                onClick={() =>
                  void act(async () => {
                    const next = await w.connect();
                    setSession(next);
                    setMarket(null);
                    setModal(createAfterConnect ? "create" : null);
                  })
                }
              >
                {w.name} <span>→</span>
              </Button>
            ))
          ) : (
            <div className="quorum">
              <p>
                No compatible wallet detected. Enable a Solana Wallet Standard
                wallet in this browser and reopen this dialog.
              </p>
            </div>
          )}
          {formError && <p role="alert">{formError}</p>}
        </Modal>
      )}
      {modal === "create" && (
        <Modal title="Create a milestone market" close={() => setModal(null)}>
          <form
            onSubmit={create}
            onChange={(e) => {
              const form = e.currentTarget;
              setDraft(
                Object.fromEntries(
                  Array.from(new FormData(form), ([k, v]) => [k, String(v)]),
                ),
              );
            }}
          >
            <p>
              Publish a YES/NO question with a clear acceptance test and three
              named reviewers. The rules and reviewers are fixed when you
              publish.
            </p>
            <label>
              Market question
              <input
                name="title"
                maxLength={64}
                defaultValue={draft.title}
                required
                placeholder="Will your team ship by demo day?"
              />
            </label>
            <label>
              Acceptance criteria
              <textarea
                name="criterion"
                maxLength={240}
                defaultValue={draft.criterion}
                required
                rows={3}
                placeholder="Describe what reviewers must be able to verify."
              />
            </label>
            <div className="dates">
              <label>
                Trading closes
                <input
                  name="close"
                  defaultValue={draft.close}
                  required
                  type="datetime-local"
                />
              </label>
              <label>
                Review deadline
                <input
                  name="deadline"
                  defaultValue={draft.deadline}
                  required
                  type="datetime-local"
                />
              </label>
            </div>
            <small>
              Use local time. Allow at least six minutes for trading, then time
              for review.
            </small>
            <fieldset>
              <legend>Reviewers</legend>
              {[1, 2, 3].map((i) => (
                <label key={i}>
                  Reviewer {i}
                  <input
                    required
                    name={"r" + i}
                    defaultValue={draft["r" + i]}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Solana wallet address"
                  />
                </label>
              ))}
            </fieldset>
            <label>
              Starting liquidity (mUSDC)
              <input
                name="seed"
                defaultValue={draft.seed || "50"}
                type="number"
                min="0.000001"
                step="0.000001"
                required
              />
            </label>
            <small>
              The organizer supplies the seed mUSDC and pays devnet SOL for
              network fees and account rent.
            </small>
            {formError && <p role="alert">{formError}</p>}
            {session ? (
              <Button kind="primary wide" type="submit" disabled={blocked}>
                Publish market
              </Button>
            ) : (
              <Button kind="primary wide" onClick={() => walletDialog(true)}>
                Connect organizer wallet
              </Button>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
}
