import { Link, Navigate, useParams } from "react-router-dom";
import ActionCard, { type ExecuteFn, type ActionTab } from "../components/ActionCard";
import { EXPLORER_URL, formatAmount, type MarketState } from "../gno";
import { gnokeyCommand } from "../adena";

interface Props {
  market: MarketState | null;
  loading: boolean;
  wallet: string;
  gnotBal: string | null;
  posShares: string | null;
  posBorrowed: string | null;
  execute: ExecuteFn;
}

export default function PoolDetailPage(props: Props) {
  const { asset } = useParams();
  const { market, loading } = props;

  if (asset !== "COLL" && asset !== "BORW") {
    return <Navigate to="/" replace />;
  }
  const isColl = asset === "COLL";
  const supplied = market?.totalCollateral ?? "—";
  const borrowed = market?.totalBorrowed ?? "—";
  const price = market?.price ?? "—";
  const defaultTab: ActionTab = isColl ? "supply" : "borrow";

  return (
    <>
      <p style={{ marginTop: 0, fontSize: 14 }}>
        <Link to="/">← Market</Link>
      </p>

      <section className="reserve-grid" style={{ marginTop: 0 }} id="reserve-action">
        <div className="card">
          <div className="reserve-head">
            <span className={`asset-icon ${isColl ? "coll" : "borw"}`}>{asset}</span>
            <span>
              <div className="reserve-title">{isColl ? "OxLend Collateral" : "OxLend Borrow"}</div>
              <div className="reserve-sub">
                {asset} · isolated market · <a href={EXPLORER_URL} target="_blank" rel="noreferrer">view on Onyx explorer</a>
              </div>
            </span>
            <span className="reserve-price">
              <div className="v">{isColl ? price : "1"}</div>
              <div className="l">{isColl ? "BORW / COLL" : "BORW"}</div>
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
              <div className="hint">Liquidatable when health factor &lt; 1.0</div>
            </div>
            <div className="detail">
              <div className="label">Liquidation Bonus</div>
              <div className="value">5%</div>
              <div className="hint">Collateral seized at a discount</div>
            </div>
            <div className="detail">
              <div className="label">Total Supplied</div>
              <div className="value">{loading ? "…" : `${formatAmount(supplied)} COLL`}</div>
              <div className="hint">{formatAmount(market?.totalShares ?? "—")} shares</div>
            </div>
            <div className="detail">
              <div className="label">Total Borrowed</div>
              <div className="value">{loading ? "…" : `${formatAmount(borrowed)} BORW`}</div>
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

        <ActionCard
          key={asset}
          defaultTab={defaultTab}
          wallet={props.wallet}
          gnotBal={props.gnotBal}
          posShares={props.posShares}
          posBorrowed={props.posBorrowed}
          execute={props.execute}
        />
      </section>

      <section className="card card-pad">
        <h3>How it works</h3>
        <p>
          Supply COLL to receive interest-bearing shares, borrow BORW up to 70% of your
          collateral value, and repay to withdraw. Interest accrues every block via a kink
          interest model (80% utilization kink). Positions below the 85% liquidation
          threshold can be liquidated at a 5% bonus. This `moneymarketv8` deployment is
          fresh — state starts at zero; use the testnet mint steps in the action panel.
        </p>
        <p style={{ color: "var(--text-3)", fontSize: 13 }}>
          No Adena? Sign with gnokey instead, e.g. Deposit:
        </p>
        <code className="snippet">{gnokeyCommand("Deposit", ["<amount>"])}</code>
      </section>
    </>
  );
}
