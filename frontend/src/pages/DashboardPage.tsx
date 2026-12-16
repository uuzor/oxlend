import { useEffect } from "react";
import { Link } from "react-router-dom";
import { formatAmount, type MarketState } from "../gno";

interface Props {
  market: MarketState | null;
  wallet: string;
  connecting: boolean;
  onConnect: () => void;
  onRefresh?: () => void;
  gnotBal: string | null;
  posShares: string | null;
  posBorrowed: string | null;
  posHealth: string | null;
}

function formatHealth(bp: string | null, borrowed: string | null): string {
  if (!bp) return "—";
  // Realm returns MaxInt64 as the infinite-HF sentinel when there is no debt.
  if (bp === "9223372036854775807") return "∞ (no debt)";
  if (borrowed !== null && BigInt(borrowed) === 0n) return "— (no debt)";
  const raw = BigInt(bp);
  const neg = raw < 0n;
  const v = neg ? -raw : raw;
  const whole = v / 10000n;
  const frac = ((v % 10000n) / 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export default function DashboardPage(props: Props) {
  const { market, wallet, connecting, onConnect, onRefresh, gnotBal, posShares, posBorrowed, posHealth } =
    props;

  // Refresh on entry so positions are not arbitrarily stale after idle time
  // spent on other pages.
  useEffect(() => {
    onRefresh?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="market-head">
        <h1>Dashboard</h1>
        <span className="market-select">Your positions · moneymarketv8</span>
      </div>

      {!wallet ? (
        <section className="card card-pad" style={{ marginTop: 20 }}>
          <h3>Connect your wallet</h3>
          <p>
            Connect Adena to see your supplied shares, borrowed BORW and health factor
            on Onyx testnet.
          </p>
          <button className="btn-connect" onClick={onConnect} disabled={connecting} style={{ marginTop: 10 }}>
            {connecting ? "Connecting…" : "Connect Wallet"}
          </button>
        </section>
      ) : (
        <>
          <div className="market-stats">
            <div className="stat">
              <div className="label">GNOT Balance</div>
              <div className="value">
                {gnotBal === null ? "…" : gnotBal === "" ? "—" : `${formatAmount(gnotBal)} ugnot`}
              </div>
              <div className="sub">gas / fees (testnet)</div>
            </div>
            <div className="stat">
              <div className="label">Supplied (shares)</div>
              <div className="value">{posShares !== null ? formatAmount(posShares) : "—"}</div>
              <div className="sub">shCOLL · interest-bearing</div>
            </div>
            <div className="stat">
              <div className="label">Borrowed (est. accrued)</div>
              <div className="value">{posBorrowed !== null ? formatAmount(posBorrowed) : "—"}</div>
              <div className="sub">BORW debt, incl. accrued interest</div>
            </div>
            <div className="stat">
              <div className="label">Health Factor</div>
              <div className="value">{formatHealth(posHealth, posBorrowed)}</div>
              <div className="sub">liquidatable below 1.00</div>
            </div>
          </div>

          <section className="card">
            <div className="card-head">
              <span className="tab active">Your positions</span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="assets">
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Balance</th>
                    <th>Type</th>
                    <th>Market</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <tr>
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
                      <span className="num">{posShares !== null ? formatAmount(posShares) : "—"}</span>{" "}
                      <span className="num-sub">shCOLL</span>
                    </td>
                    <td>Supplied</td>
                    <td className="num-sub">{market?.totalCollateral ?? "—"} COLL total</td>
                    <td>
                      <div className="row-actions">
                        <Link className="btn-row primary" to="/pool/COLL">Supply</Link>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <div className="asset-cell">
                        <span className="asset-icon borw">BORW</span>
                        <span>
                          <span className="asset-name">OxLend Borrow</span>
                          <div className="asset-sub">BORW · numeraire asset</div>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="num">{posBorrowed !== null ? formatAmount(posBorrowed) : "—"}</span>{" "}
                      <span className="num-sub">BORW</span>
                    </td>
                    <td>Borrowed</td>
                    <td className="num-sub">{market?.totalBorrowed ?? "—"} BORW total</td>
                    <td>
                      <div className="row-actions">
                        <Link className="btn-row primary" to="/pool/BORW">Borrow</Link>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <div className="notice blue">
            Positions are read live from the `moneymarketv8` realm on Onyx (accrued
            estimates refresh on each block-touching transaction). Manage them on the{" "}
            <Link to="/pool/COLL">pool page</Link>.
          </div>
        </>
      )}
    </>
  );
}
