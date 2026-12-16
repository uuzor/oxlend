// Read-only access to the deployed OxLend realm on Onyx testnet.
// Direct browser -> RPC (Onyx RPC sends Access-Control-Allow-Origin: *).

export const RPC_URL = "https://rpc.onyx.testnets.gno.land:443";
export const CHAIN_ID = "onyx-1";
export const REALM =
  "gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/moneymarketv8";
export const EXPLORER_URL = `https://onyx.testnets.gno.land/r/${REALM.replace(
  "gno.land/r/",
  ""
)}`;

const ADDR_RE = /^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$/;

function decodeData(raw: string): string {
  if (!raw) return "";
  // Node responses carry base64 in ResponseBase.Data.
  try {
    const binary = atob(raw.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return raw;
  }
}

async function abciQuery(path: string, data: string): Promise<string> {
  const res = await fetch(RPC_URL + "/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "abci_query",
      params: { path, data: btoa(data) },
    }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "RPC error");
  // Live node shape: result.response.ResponseBase.{Data,Error,Log}
  // (capitalised). Keep lowercase fallbacks for other node versions.
  const resp = json.result?.response;
  if (!resp) throw new Error("Empty RPC response");
  const base = resp?.ResponseBase ?? resp;
  const errCode = base?.code ?? base?.Code;
  if (typeof errCode === "number" && errCode !== 0) {
    throw new Error(base?.log || base?.Log || `ABCI error code ${errCode}`);
  }
  if (base?.Error) {
    throw new Error(base.Log || String(base.Error));
  }
  if (base?.error) {
    throw new Error(base.log || `ABCI error code ${base.code}`);
  }
  return decodeData(base?.Data ?? base?.data ?? "");
}

export interface MarketState {
  totalCollateral: string;
  totalShares: string;
  totalBorrowed: string;
  /** Decimal string as rendered by the realm (e.g. "1.00"). */
  price: string;
  utilization: string;
}

function parseNumber(md: string, label: string): string {
  const re = new RegExp(label + "[:\\*\\s]*([0-9]+)");
  const m = md.match(re);
  return m ? m[1] : "—";
}

export async function fetchMarketState(): Promise<MarketState> {
  const md = await abciQuery("vm/qrender", `${REALM}:`);
  const priceMatch = md.match(
    /Collateral Price \(in BORW\):\*\*\s*([0-9]+\.[0-9]+|[0-9]+)/
  );
  return {
    totalCollateral: parseNumber(md, "Total Collateral Deposited"),
    totalShares: parseNumber(md, "Total Shares Outstanding"),
    totalBorrowed: parseNumber(md, "Total Borrowed"),
    price: priceMatch ? priceMatch[1] : "—",
    utilization: (() => {
      const m = md.match(/Utilization:\*\*\s*([0-9]+)%/);
      return m ? m[1] + "%" : "—";
    })(),
  };
}

/** Best-effort: GNOT balance via auth/accounts. Returns ugnot string or null. */
export async function fetchGnotBalance(address: string): Promise<string | null> {
  if (!ADDR_RE.test(address)) return null;
  try {
    const raw = await abciQuery(
      `auth/accounts/${encodeURIComponent(address)}`,
      ""
    );
    const j = JSON.parse(raw);
    // Live shape: {"BaseAccount":{"coins":"53493200ugnot", ...}}
    const base = j?.BaseAccount;
    if (typeof base?.coins === "string") {
      for (const part of base.coins.split(",")) {
        const m = part.trim().match(/^([0-9]+)ugnot$/);
        if (m) return m[1];
      }
      return "0"; // account exists, no ugnot entry
    }
    const coins: Array<{ denom: string; amount: string }> =
      j?.value?.Coins || j?.Coins || [];
    const c = coins.find((x) => x.denom === "ugnot");
    return c ? c.amount : null;
  } catch {
    return null;
  }
}

/** Best-effort user position via vm/qeval inside the realm package. */
export async function fetchUserPosition(
  address: string
): Promise<{ shares: string | null; borrowed: string | null; health: string | null }> {
  // Address is interpolated into a qeval expression — validate strictly.
  if (!ADDR_RE.test(address)) return { shares: null, borrowed: null, health: null };
  const evalNum = async (expr: string) => {
    try {
      const out = await abciQuery("vm/qeval", `${REALM}.${expr}`);
      const m = out.match(/\((-?\d+)/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  };
  const [shares, borrowed, health] = await Promise.all([
    evalNum(`getUserCollateralShares(address("${address}"))`),
    // True accrued debt (principal x borrow-index ratio), not raw principal.
    evalNum(`getUserBorrowValue(address("${address}"))`),
    // Health factor in basis points (10000 = 1.0) when a borrow exists.
    evalNum(`getUserHealthFactor(address("${address}"))`),
  ]);
  return { shares, borrowed, health };
}

export function formatAmount(v: string): string {
  if (v === "—" || v === "") return v;
  const n = BigInt(v);
  const neg = n < 0n;
  const s = (neg ? -n : n).toString();
  const grouped = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + grouped;
}
