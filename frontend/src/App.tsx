import { useCallback, useEffect, useRef, useState } from "react";
import {
  CHAIN_ID,
  EXPLORER_URL,
  fetchGnotBalance,
  fetchMarketState,
  fetchUserPosition,
  formatAmount,
  type MarketState,
} from "./gno";
import {
  ADENA_INSTALL_URL,
  callRealm,
  connectAdena,
  gnokeyCommand,
  hasAdena,
} from "./adena";

type Tab = "supply" | "withdraw" | "borrow" | "repay" | "liquidate";
type TxStatus =
  | { kind: "pending"; msg: string }
  | { kind: "success"; msg: string }
  | { kind: "error"; msg: string };

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "supply", label: "Supply" },
  { id: "withdraw", label: "Withdraw" },
  { id: "borrow", label: "Borrow" },
  { id: "repay", label: "Repay" },
  { id: "liquidate", label: "Liquidate" },
];

function shortAddr(a: string) {
  return a.length > 14 ? a.slice(0, 8) + "…" + a.slice(-4) : a;
}

export default function App() {
  const [market, setMarket] = useState<MarketState | null>(null);
  const [marketErr, setMarketErr] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [wallet, setWallet] = useState<string>("");
  const [walletWarning, setWalletWarning] = useState<string>("");
  const [connecting, setConnecting] = useState(false);
  const walletGenRef = useRef(0);
  const [gnotBal, setGnotBal] = useState<string | null>(null);
  const [posShares, setPosShares] = useState<string | null>(null);
  const [posBorrowed, setPosBorrowed] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("supply");
  const [amount, setAmount] = useState("");
  const [borrower, setBorrower] = useState("");
  const [busy, setBusy] = useState(false);
  const [tx, setTx] = useState<TxStatus | null>(null);

  const loadMarket = useCallback(async () => {
    setLoading(true);
    try {
      const m = await fetchMarketState();
      setMarket(m);
      setMarketErr("");
    } catch (e) {
      setMarketErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadWalletData = useCallback(async (addr: string) => {
    const gen = ++walletGenRef.current;
    const [gnot, pos] = await Promise.all([
      fetchGnotBalance(addr),
      fetchUserPosition(addr),
    ]);
    if (walletGenRef.current !== gen) return; // superseded by disconnect/reconnect
    setGnotBal(gnot ?? "");
    setPosShares(pos.shares);
    setPosBorrowed(pos.borrowed);
  }, []);

  useEffect(() => {
    void loadMarket();
  }, [loadMarket]);

  async function onConnect() {
    setConnecting(true);
    setTx(null);
    try {
      const { address, chainId } = await connectAdena();
      setWallet(address);
      setWalletWarning(
        chainId && chainId !== CHAIN_ID
          ? `Adena is on ${chainId} — transactions will switch to ${CHAIN_ID} (Onyx) in the approval popup.`
          : ""
      );
      void loadWalletData(address);
    } catch (e) {
      setTx({ kind: "error", msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setConnecting(false);
    }
  }

  function onDisconnect() {
    walletGenRef.current++;
    setWallet("");
    setWalletWarning("");
    setGnotBal(null);
    setPosShares(null);
    setPosBorrowed(null);
    setTx(null);
  }

  function parseAmount(): string {
    const a = amount.trim();
    if (/\D/.test(a)) {
      throw new Error("Whole amounts only — decimals are not supported (COLL/BORW have 0 decimals).");
    }
    if (!a || BigInt(a) <= 0n) {
      throw new Error("Enter a positive whole amount (COLL/BORW have 0 decimals).");
    }
    if (BigInt(a) > 9223372036854775807n) {
      throw new Error("Amount exceeds the int64 maximum supported by the realm.");
    }
    return a;
  }

  async function runTx(label: string, func: string, args: string[]) {
    if (!wallet) {
      setTx({ kind: "error", msg: "Connect your Adena wallet first." });
      return;
    }
    const gen = walletGenRef.current;
    setBusy(true);
    setTx({ kind: "pending", msg: `${label} — confirm in Adena…` });
    try {
      const r = await callRealm(wallet, func, args);
      if (walletGenRef.current !== gen) return; // disconnected/reconnected mid-popup
      setTx({
        kind: "success",
        msg: `${label} confirmed${r.height ? ` at height ${r.height}` : ""}${
          r.hash ? ` · tx ${r.hash}` : ""
        }`,
      });
      void loadMarket();
      void loadWalletData(wallet);
    } catch (e) {
      if (walletGenRef.current !== gen) return;
      setTx({ kind: "error", msg: e instanceof Error ? e.message : String(e) });
    } finally {
      if (walletGenRef.current === gen) setBusy(false);
    }
  }

  const amt = () => {
    try {
      return parseAmount();
    } catch (e) {
      setTx({ kind: "error", msg: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };

  const maxForTab: string | null =
    tab === "withdraw"
      ? posShares
      : tab === "repay"
        ? posBorrowed
        : null;

  const ctaLabel: Record<Tab, string> = {
    supply: "Supply COLL",
    withdraw: "Withdraw",
    borrow: "Borrow BORW",
    repay: "Repay BORW",
    liquidate: "Liquidate position",
  };

  async function onCta() {
    if (tab === "liquidate") {
      const b = borrower.trim();
      if (!/^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(b)) {
        setTx({ kind: "error", msg: "Enter a valid borrower g1… address." });
        return;
      }
      await runTx("Liquidate", "Liquidate", [b]);
      return;
    }
    const a = amt();
    if (!a) return;
    if (tab === "supply") await runTx("Deposit", "Deposit", [a]);
    else if (tab === "withdraw") await runTx("Withdraw", "Withdraw", [a]);
    else if (tab === "borrow") await runTx("Borrow", "Borrow", [a]);
    else if (tab === "repay") await runTx("Repay", "Repay", [a]);
  }

  function gotoTab(t: Tab) {
    setTab(t);
    setTx(null);
    document
      .getElementById("reserve-action")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  const supplied = market?.totalCollateral ?? "—";
  const borrowed = market?.totalBorrowed ?? "—";
  const price = market?.price ?? "—";

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="logo" href="#">
            <span className="logo-mark">Ox</span>
            OxLend
          </a>
          <nav className="topnav">
            <a href="#" className="active">Market</a>
            <a href={EXPLORER_URL} target="_blank" rel="noreferrer">Explorer</a>
            <a href="https://faucet.gno.land" target="_blank" rel="noreferrer">Faucet</a>
          </nav>
          <div className="topbar-right">
            <span className="network-pill">
              <span className="network-dot" /> Onyx Testnet
            </span>
            {wallet ? (
              <button className="btn-connect connected" onClick={onDisconnect} title="Disconnect (local state only — Adena session persists in the extension)">
                {shortAddr(wallet)}
              </button>
            ) : (
              <button className="btn-connect" onClick={onConnect} disabled={connecting}>
                {connecting ? "Connecting…" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="page">
        <div className="market-head">
          <h1>Market</h1>
          <span className="market-select">OxLend Isolated · moneymarketv8</span>
        </div>

        <div className="market-stats">
          <div className="stat">
            <div className="label">Total Supplied</div>
            <div className="value">{loading ? "…" : formatAmount(supplied)} COLL</div>
            <div className="sub">+ {loading ? "…" : formatAmount(market?.totalShares ?? "—")} shares outstanding</div>
          </div>
          <div className="stat">
            <div className="label">Total Borrowed</div>
            <div className="value">{loading ? "…" : formatAmount(borrowed)} BORW</div>
            <div className="sub">across all positions</div>
          </div>
          <div className="stat">
            <div className="label">Utilization</div>
            <div className="value">{loading ? "…" : market?.utilization ?? "—"}</div>
            <div className="sub">kink at 80%</div>
          </div>
          <div className="stat">
            <div className="label">Collateral Price</div>
            <div className="value">{loading ? "…" : price}</div>
            <div className="sub">BORW per COLL</div>
          </div>
        </div>

        {marketErr && (
          <div className="notice amber">
            Could not load market state ({marketErr}). Check your connection and refresh.
            <button className="btn-row" style={{ marginLeft: 12 }} onClick={loadMarket}>
              Retry
            </button>
          </div>
        )}

        {!hasAdena() && !wallet && (
          <div className="notice amber">
            No Adena wallet detected in this browser. Install{" "}
            <a href={ADENA_INSTALL_URL} target="_blank" rel="noreferrer">Adena</a>{" "}
            to supply, borrow and repay — or use the gnokey fallback commands in the action card.
          </div>
        )}

        {/* ---------- Assets table ---------- */}
        <section className="card" style={{ marginTop: 20 }}>
          <div className="card-head">
            <span className="tab active">Assets</span>
            <button className="btn-row" style={{ marginLeft: "auto" }} onClick={loadMarket}>
              Refresh
            </button>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="assets">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Total Supplied</th>
                  <th>Supply APY</th>
                  <th>Total Borrowed</th>
                  <th>Borrow APY</th>
                  <th>Collateral Factor</th>
                  <th>Can be collateral</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr tabIndex={0} onClick={() => gotoTab("supply")} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); gotoTab("supply"); } }}>
                  <td>
                    <div className="asset-cell">
                      <span className="asset-icon coll">COLL</span>
                      <span>
                        <span className="asset-name">OxLend Collateral</span>
                        <div className="asset-sub">COLL · ERC-20-like (GRC20)</div>
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className="num">{formatAmount(supplied)}</span>{" "}
                    <span className="num-sub">COLL</span>
                  </td>
                  <td className="num-sub">—</td>
                  <td className="num-sub">—</td>
                  <td className="num-sub">—</td>
                  <td className="num">70%</td>
                  <td>✓ Yes</td>
                  <td>
                    <div className="row-actions">
                      <button className="btn-row primary" onClick={(e) => { e.stopPropagation(); gotoTab("supply"); }}>
                        Supply
                      </button>
                    </div>
                  </td>
                </tr>
                <tr tabIndex={0} onClick={() => gotoTab("borrow")} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); gotoTab("borrow"); } }}>
                  <td>
                    <div className="asset-cell">
                      <span className="asset-icon borw">BORW</span>
                      <span>
                        <span className="asset-name">OxLend Borrow</span>
                        <div className="asset-sub">BORW · numeraire asset</div>
                      </span>
                    </div>
                  </td>
                  <td className="num-sub">—</td>
                  <td className="num-sub">—</td>
                  <td>
                    <span className="num">{formatAmount(borrowed)}</span>{" "}
                    <span className="num-sub">BORW</span>
                  </td>
                  <td className="num-sub">—</td>
                  <td className="num-sub">—</td>
                  <td className="num-sub">No</td>
                  <td>
                    <div className="row-actions">
                      <button className="btn-row primary" onClick={(e) => { e.stopPropagation(); gotoTab("borrow"); }}>
                        Borrow
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------- Reserve overview + actions ---------- */}
        <section className="reserve-grid" id="reserve-action">
          <div className="card">
            <div className="reserve-head">
              <span className="asset-icon coll">COLL</span>
              <span>
                <div className="reserve-title">OxLend Collateral</div>
                <div className="reserve-sub">
                  COLL · isolated market · <a href={EXPLORER_URL} target="_blank" rel="noreferrer">view on Onyx explorer</a>
                </div>
              </span>
              <span className="reserve-price">
                <div className="v">{price}</div>
                <div className="l">BORW / COLL</div>
              </span>
            </div>
            <div className="detail-grid">
              <div className="detail">
                <div className="label">Collateral Factor</div>
                <div className="value">70%</div>
                <div className="hint">Max LTV</div>
              </div>
              <div className="detail">
                <div className="label">Liquidation Threshold</div>
                <div className="value">85%</div>
                <div className="hint">Health factor below this is liquidatable</div>
              </div>
              <div className="detail">
                <div className="label">Liquidation Bonus</div>
                <div className="value">5%</div>
                <div className="hint">Collateral seized at a discount</div>
              </div>
              <div className="detail">
                <div className="label">Total Supplied</div>
                <div className="value">{formatAmount(supplied)} COLL</div>
                <div className="hint">{formatAmount(market?.totalShares ?? "—")} shares</div>
              </div>
              <div className="detail">
                <div className="label">Total Borrowed</div>
                <div className="value">{formatAmount(borrowed)} BORW</div>
                <div className="hint">Utilization {market?.utilization ?? "—"}</div>
              </div>
              <div className="detail">
                <div className="label">Reserve Factor</div>
                <div className="value">10%</div>
                <div className="hint">of borrow interest</div>
              </div>
              <div className="detail">
                <div className="label">Supply APY</div>
                <div className="value">—</div>
                <div className="hint">Kink model · 80% utilization kink</div>
              </div>
              <div className="detail">
                <div className="label">Borrow APY</div>
                <div className="value">—</div>
                <div className="hint">~10% base · ~500% jump above kink</div>
              </div>
              <div className="detail">
                <div className="label">Close Factor</div>
                <div className="value">50% / 100%</div>
                <div className="hint">HF &gt; 0.95 / HF ≤ 0.95</div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="action-tabs" role="tablist" aria-label="Market actions">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  className={`action-tab${tab === t.id ? " active" : ""}`}
                  onClick={() => { setTab(t.id); setTx(null); }}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="action-body" role="tabpanel" aria-label={`${ctaLabel[tab]} actions`}>
              <div className="balance-line">
                <span>Your GNOT balance</span>
                <b>{!wallet ? "—" : gnotBal === null ? "…" : gnotBal === "" ? "—" : `${formatAmount(gnotBal)} ugnot`}</b>
              </div>
              {wallet && (
                <div className="balance-line" style={{ marginTop: -6 }}>
                  <span>Your shares / borrowed (est.)</span>
                  <b>
                    {posShares !== null ? formatAmount(posShares) : "—"} /{" "}
                    {posBorrowed !== null ? formatAmount(posBorrowed) : "—"}
                  </b>
                </div>
              )}

              {walletWarning && (
                <div className="tx-status pending" role="status" aria-live="polite" style={{ marginTop: 0, marginBottom: 12 }}>
                  {walletWarning}
                </div>
              )}

              {tab !== "liquidate" && (
                <div className="amount-box">
                  <input
                    aria-label="Amount"
                    inputMode="numeric"
                    placeholder="0"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <span className="amount-symbol">
                    <span className={`asset-icon ${tab === "borrow" || tab === "repay" ? "borw" : "coll"}`}>
                      {tab === "borrow" || tab === "repay" ? "BORW" : "COLL"}
                    </span>
                    {tab === "borrow" || tab === "repay" ? "BORW" : tab === "withdraw" ? "shCOLL" : "COLL"}
                  </span>
                  {maxForTab !== null && (
                    <button className="btn-max" onClick={() => setAmount(maxForTab!)}>MAX</button>
                  )}
                </div>
              )}

              {tab === "liquidate" && (
                <>
                  <div className="amount-box">
                    <input
                      aria-label="BORW amount to mint and approve for liquidation"
                      inputMode="numeric"
                      placeholder="BORW to mint + approve (below)"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                    <span className="amount-symbol">
                      <span className="asset-icon borw">BORW</span> BORW
                    </span>
                  </div>
                  <input
                    aria-label="Borrower address"
                    className="text-input"
                    placeholder="Borrower address (g1…)"
                    value={borrower}
                    onChange={(e) => setBorrower(e.target.value.trim())}
                  />
                  <p style={{ fontSize: 12, color: "var(--text-3)", margin: "10px 0 0" }}>
                    The realm computes the repay amount from the close factor and pulls
                    BORW via your allowance — mint + approve at least that much below.
                  </p>
                </>
              )}

              {(tab === "supply" || tab === "repay" || tab === "liquidate") && (
                <div className="flow-row">
                  {tab === "supply" && (
                    <>
                      <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void runTx("Mint test COLL", "MintCollateral", [a]); }}>
                        <span className="step">Step 1 · Testnet</span> Mint COLL
                      </button>
                      <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void runTx("Approve COLL", "ApproveCollateral", [a]); }}>
                        <span className="step">Step 2</span> Approve
                      </button>
                    </>
                  )}
                  {(tab === "repay" || tab === "liquidate") && (
                    <>
                      <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void runTx("Mint test BORW", "MintBorrow", [a]); }}>
                        <span className="step">Step 1 · Testnet</span> Mint BORW
                      </button>
                      <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void runTx("Approve BORW", "ApproveBorrow", [a]); }}>
                        <span className="step">Step 2</span> Approve
                      </button>
                    </>
                  )}
                </div>
              )}

              <button className="btn-cta" disabled={busy || !wallet} onClick={onCta}>
                {!wallet ? "Connect Wallet to continue" : busy ? "Confirm in wallet…" : ctaLabel[tab]}
              </button>

              <div className="action-details">
                <div className="row"><span>Max LTV (collateral factor)</span><b>70%</b></div>
                <div className="row"><span>Liquidation threshold</span><b>85%</b></div>
                <div className="row"><span>Liquidation bonus</span><b>5%</b></div>
                <div className="row"><span>Network</span><b>onyx-1 (testnet)</b></div>
              </div>

              {tx && <div className={`tx-status ${tx.kind}`} role="status" aria-live="polite">{tx.msg}</div>}
            </div>
          </div>
        </section>

        <section className="card card-pad">
          <h3>How it works</h3>
          <p>
            Supply COLL to receive interest-bearing shares, borrow BORW up to 70% of your
            collateral value, and repay to withdraw. Interest accrues every block via a kink
            interest model (80% utilization kink). Positions below the 85% liquidation
            threshold can be liquidated at a 5% bonus. This `moneymarketv8` deployment is
            fresh — state starts at zero; use the testnet mint steps above.
          </p>
          <p style={{ color: "var(--text-3)", fontSize: 13 }}>
            No Adena? Sign with gnokey instead, e.g. Deposit:
          </p>
          <code className="snippet">{gnokeyCommand("Deposit", [amount || "<amount>"])}</code>
        </section>

        <footer className="footer">
          <a href={EXPLORER_URL} target="_blank" rel="noreferrer">Onyx explorer — moneymarketv8</a>
          <a href="https://faucet.gno.land" target="_blank" rel="noreferrer">Testnet faucet</a>
          <a href="https://docs.gno.land" target="_blank" rel="noreferrer">Gno.land docs</a>
          <span>Read-only data via Onyx RPC · writes signed by your Adena wallet</span>
        </footer>
      </main>
    </>
  );
}
