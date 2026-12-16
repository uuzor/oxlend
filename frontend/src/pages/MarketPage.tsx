import { useNavigate } from "react-router-dom";
import { formatAmount, type MarketState } from "../gno";

interface Props {
  market: MarketState | null;
  loading: boolean;
  marketErr: string;
  onRetry: () => void;
}

export default function MarketPage({ market, loading, marketErr, onRetry }: Props) {
  const navigate = useNavigate();
  const supplied = market?.totalCollateral ?? "—";
  const borrowed = market?.totalBorrowed ?? "—";
  const price = market?.price ?? "—";

  const go = (asset: "COLL" | "BORW") => navigate(`/pool/${asset}`);

  return (
    <>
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
          <button className="btn-row" style={{ marginLeft: 12 }} onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      <section className="card" style={{ marginTop: 20 }}>
        <div className="card-head">
          <span className="tab active">Assets</span>
          <button className="btn-row" style={{ marginLeft: "auto" }} onClick={onRetry}>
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
              <tr
                tabIndex={0}
                onClick={() => go("COLL")}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go("COLL"); } }}
              >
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
                    <button className="btn-row primary" onClick={(e) => { e.stopPropagation(); go("COLL"); }}>
                      Supply
                    </button>
                  </div>
                </td>
              </tr>
              <tr
                tabIndex={0}
                onClick={() => go("BORW")}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go("BORW"); } }}
              >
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
                    <button className="btn-row primary" onClick={(e) => { e.stopPropagation(); go("BORW"); }}>
                      Borrow
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
