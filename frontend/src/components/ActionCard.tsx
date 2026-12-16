import { useState } from "react";
import type { TxResult } from "../adena";
import { formatAmount } from "../gno";

export type ActionTab = "supply" | "withdraw" | "borrow" | "repay" | "liquidate";
export type ExecuteFn = (label: string, func: string, args: string[]) => Promise<TxResult>;

const TABS: Array<{ id: ActionTab; label: string }> = [
  { id: "supply", label: "Supply" },
  { id: "withdraw", label: "Withdraw" },
  { id: "borrow", label: "Borrow" },
  { id: "repay", label: "Repay" },
  { id: "liquidate", label: "Liquidate" },
];

type TxStatus =
  | { kind: "pending"; msg: string }
  | { kind: "success"; msg: string }
  | { kind: "error"; msg: string };

interface Props {
  wallet: string;
  gnotBal: string | null;
  posShares: string | null;
  posBorrowed: string | null;
  execute: ExecuteFn;
  defaultTab?: ActionTab;
}

export default function ActionCard({
  wallet,
  gnotBal,
  posShares,
  posBorrowed,
  execute,
  defaultTab = "supply",
}: Props) {
  const [tab, setTab] = useState<ActionTab>(defaultTab);
  const [amount, setAmount] = useState("");
  const [borrower, setBorrower] = useState("");
  const [busy, setBusy] = useState(false);
  const [tx, setTx] = useState<TxStatus | null>(null);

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

  const amt = (): string | null => {
    try {
      return parseAmount();
    } catch (e) {
      setTx({ kind: "error", msg: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };

  async function run(label: string, func: string, args: string[]) {
    if (!wallet) {
      setTx({ kind: "error", msg: "Connect your Adena wallet first." });
      return;
    }
    setBusy(true);
    setTx({ kind: "pending", msg: `${label} — confirm in Adena…` });
    try {
      const r = await execute(label, func, args);
      setTx({
        kind: "success",
        msg: `${label} confirmed${r.height ? ` at height ${r.height}` : ""}${
          r.hash ? ` · tx ${r.hash}` : ""
        }`,
      });
    } catch (e) {
      setTx({ kind: "error", msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const maxForTab: string | null =
    tab === "withdraw" ? posShares : tab === "repay" ? posBorrowed : null;

  const ctaLabel: Record<ActionTab, string> = {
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
      await run("Liquidate", "Liquidate", [b]);
      return;
    }
    const a = amt();
    if (!a) return;
    if (tab === "supply") await run("Deposit", "Deposit", [a]);
    else if (tab === "withdraw") await run("Withdraw", "Withdraw", [a]);
    else if (tab === "borrow") await run("Borrow", "Borrow", [a]);
    else if (tab === "repay") await run("Repay", "Repay", [a]);
  }

  const isBorrowSide = tab === "borrow" || tab === "repay";

  return (
    <div className="card">
      <div className="action-tabs" role="tablist" aria-label="Market actions">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            disabled={busy}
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
              <span className={`asset-icon ${isBorrowSide ? "borw" : "coll"}`}>
                {isBorrowSide ? "BORW" : "COLL"}
              </span>
              {isBorrowSide ? "BORW" : tab === "withdraw" ? "shCOLL" : "COLL"}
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
                <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void run("Mint test COLL", "MintCollateral", [a]); }}>
                  <span className="step">Step 1 · Testnet</span> Mint COLL
                </button>
                <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void run("Approve COLL", "ApproveCollateral", [a]); }}>
                  <span className="step">Step 2</span> Approve
                </button>
              </>
            )}
            {(tab === "repay" || tab === "liquidate") && (
              <>
                <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void run("Mint test BORW", "MintBorrow", [a]); }}>
                  <span className="step">Step 1 · Testnet</span> Mint BORW
                </button>
                <button className="btn-flow" disabled={busy || !wallet} onClick={() => { const a = amt(); if (a) void run("Approve BORW", "ApproveBorrow", [a]); }}>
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
  );
}
