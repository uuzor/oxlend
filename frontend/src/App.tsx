import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import {
  CHAIN_ID,
  EXPLORER_URL,
  fetchGnotBalance,
  fetchMarketState,
  fetchUserPosition,
  type MarketState,
} from "./gno";
import {
  ADENA_INSTALL_URL,
  callRealm,
  connectAdena,
  hasAdena,
  type TxResult,
} from "./adena";
import MarketPage from "./pages/MarketPage";
import PoolDetailPage from "./pages/PoolDetailPage";
import DashboardPage from "./pages/DashboardPage";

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
  const [gnotBal, setGnotBal] = useState<string | null>(null);
  const [posShares, setPosShares] = useState<string | null>(null);
  const [posBorrowed, setPosBorrowed] = useState<string | null>(null);
  const [posHealth, setPosHealth] = useState<string | null>(null);

  const walletGenRef = useRef(0);
  const txGenRef = useRef(0);
  const busyRef = useRef(false);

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
    try {
      const [gnot, pos] = await Promise.all([
        fetchGnotBalance(addr),
        fetchUserPosition(addr),
      ]);
      if (walletGenRef.current !== gen) return; // superseded by disconnect/reconnect
      setGnotBal(gnot ?? "");
      setPosShares(pos.shares);
      setPosBorrowed(pos.borrowed);
      setPosHealth(pos.health);
    } catch {
      // Refresh failure is cosmetic: keep previous balances, no unhandled rejection.
    }
  }, []);

  useEffect(() => {
    void loadMarket();
  }, [loadMarket]);

  const location = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  async function onConnect() {
    setConnecting(true);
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
      setWalletWarning(e instanceof Error ? e.message : String(e));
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
    setPosHealth(null);
  }

  /**
   * Execute a realm call via Adena with re-entry + generation guards.
   * Always releases the busy gate for its own tx (txGenRef is independent
   * of walletGenRef, which loadWalletData bumps on refresh).
   */
  async function execute(label: string, func: string, args: string[]): Promise<TxResult> {
    void label;
    if (!wallet) throw new Error("Connect your Adena wallet first.");
    if (busyRef.current) throw new Error("Transaction already in progress.");
    const gen = walletGenRef.current;
    const myTx = ++txGenRef.current;
    busyRef.current = true;
    try {
      const r = await callRealm(wallet, func, args);
      if (walletGenRef.current !== gen) {
        throw new Error("Wallet changed during confirmation — check Adena history before retrying.");
      }
      void loadMarket();
      void loadWalletData(wallet);
      return r;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("Timed out") && walletGenRef.current === gen) {
        // The tx may still land; refresh state so the UI reflects reality
        // before the user decides whether to retry. Guarded so a wallet
        // disconnected mid-tx does not get its balances resurrected.
        void loadMarket();
        void loadWalletData(wallet);
      }
      throw e;
    } finally {
      if (txGenRef.current === myTx) busyRef.current = false;
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <NavLink className="logo" to="/">
            <span className="logo-mark">Ox</span>
            OxLend
          </NavLink>
          <nav className="topnav">
            <NavLink to="/" end className={({ isActive }) => (isActive ? "active" : "")}>
              Market
            </NavLink>
            <NavLink to="/dashboard" className={({ isActive }) => (isActive ? "active" : "")}>
              Dashboard
            </NavLink>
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

      <div className="page">
        {!hasAdena() && !wallet && (
          <div className="notice amber" style={{ marginTop: 0, marginBottom: 20 }}>
            No Adena wallet detected in this browser. Install{" "}
            <a href={ADENA_INSTALL_URL} target="_blank" rel="noreferrer">Adena</a>{" "}
            to supply, borrow and repay — or use the gnokey fallback commands on the pool page.
          </div>
        )}

        {walletWarning && (
          <div className="tx-status pending" role="status" aria-live="polite" style={{ marginTop: 0, marginBottom: 20 }}>
            {walletWarning}
          </div>
        )}

        <Routes>
          <Route
            path="/"
            element={
              <MarketPage
                market={market}
                loading={loading}
                marketErr={marketErr}
                onRetry={() => void loadMarket()}
              />
            }
          />
          <Route
            path="/pool/:asset"
            element={
              <PoolDetailPage
                market={market}
                loading={loading}
                wallet={wallet}
                gnotBal={gnotBal}
                posShares={posShares}
                posBorrowed={posBorrowed}
                execute={execute}
              />
            }
          />
          <Route
            path="/dashboard"
            element={
              <DashboardPage
                market={market}
                wallet={wallet}
                connecting={connecting}
                onConnect={onConnect}
                onRefresh={() => {
                  void loadMarket();
                  if (wallet) void loadWalletData(wallet);
                }}
                gnotBal={gnotBal}
                posShares={posShares}
                posBorrowed={posBorrowed}
                posHealth={posHealth}
              />
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>

        <footer className="footer">
          <a href={EXPLORER_URL} target="_blank" rel="noreferrer">Onyx explorer — moneymarketv8</a>
          <a href="https://faucet.gno.land" target="_blank" rel="noreferrer">Testnet faucet</a>
          <a href="https://docs.gno.land" target="_blank" rel="noreferrer">Gno.land docs</a>
          <span>Read-only data via Onyx RPC · writes signed by your Adena wallet</span>
        </footer>
      </div>
    </>
  );
}
