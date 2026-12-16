# OxLend — Isolated Money Market on Gno.land

**Namespace:** `oxlend`
**Pure packages:** `gno.land/p/oxlend/lending/{math,shares,health,oracle}`
**Realm:** `gno.land/r/oxlend/moneymarket`
**Realm oracle adapter:** `gno.land/r/oxlend/oracle`

OxLend is an isolated, reusable lending protocol built for the Gnome Tavern Hackathon and the Gno.land Grants Program. It consists of pure, importable packages under `/p/` and a thin realm under `/r/` that wires them together with on-chain state, GRC20 tokens, and a `Render()` UI for gnoweb.

---

## What We Did

- Built 4 pure packages (`lending/math`, `lending/shares`, `lending/health`, `lending/oracle`) with comprehensive unit tests — all passing.
- Built a thin realm (`r/oxlend/moneymarket`) with `Deposit`, `Borrow`, `Repay`, `Liquidate`, `Withdraw`, `MintCollateral`, `MintBorrow`, `ApproveCollateral`, `ApproveBorrow`, and `Render()` UI pages.
- Built a realm-level GnoSwap TWAP oracle adapter (`r/oxlend/oracle`).
- Fixed critical security issues found in an Aave V3 comparison (see `bugs.md`): price Ray-scaling + int64 inversion overflow, missing `Withdraw`, fixed→dynamic close factor, borrow now checks post-borrow health factor (not just LTV), safe chunked multiplication, reserve active/frozen/paused flags, borrow value no longer double-counts collateral price, decimal adjustment across tokens.
- Deployed to **Onyx testnet** (`onyx-1`) and verified end-to-end: Mint → Approve → Deposit → Borrow → Approve → Repay all succeeded on-chain.
- Web UI running via `gnodev` at `https://w8888-a060399c0df347e8bc5a1eb2828b88c1.cloud-agent.kiloapps.ai/`.

---

## Repository Layout

```
p/oxlend/lending/math/        # Interest rate model (KinkModel, utilization, rates)
p/oxlend/lending/shares/      # Interest-bearing share accounting (ShareLedger, exchange rate)
p/oxlend/lending/health/      # Health factor + liquidation checks (HF BPS, liquidatable, close factor)
p/oxlend/lending/oracle/      # Price oracle interface + fixed price oracle + price registry
r/oxlend/oracle/              # Realm-level GnoSwap TWAP price adapter
r/oxlend/moneymarket/         # Thin realm: deposit/borrow/repay/liquidate/withdraw + Render() UI
```

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    gnoweb (http://localhost:8888)               │
│              /r/oxlend/moneymarket → Render() UI                │
└─────────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼─────────────────────────────────┐
│              r/oxlend/moneymarket (realm)                     │
│  • init(cur) — creates COLL/BORW GRC20 tokens                 │
│  • MintCollateral/MintBorrow — dev/test token distribution   │
│  • ApproveCollateral/ApproveBorrow — GRC20 approval flow     │
│  • Deposit(cur, amount) — mint interest-bearing shares        │
│  • Borrow(cur, amount) — borrow against collateral            │
│  • Repay(cur, amount) — repay borrow principal                │
│  • Liquidate(cur, borrower) — liquidate underwater position   │
│  • Withdraw(cur, shares) — withdraw collateral (HF-guarded)   │
│  • Render(path) — gnoweb HTML pages                           │
└─────────────────────────────┬───────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│ p/math       │    │ p/shares     │    │ p/health     │
│ KinkModel    │    │ ShareLedger  │    │ HealthFactor │
│ Utilization  │    │ MintShares   │    │ IsLiquidatable│
│ BorrowRate   │    │ RedeemShares │    │ MaxBorrow    │
│ SupplyRate   │    │ AccrueInterest│   │ CheckLiquidation│
│ AccumulateIdx│    │ exchange rate│    │              │
└──────────────┘    └──────────────┘    └──────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌──────────────┐    ┌────────────────────────────────────┐
│ p/oracle     │    │ r/oxlend/oracle (GnoSwap TWAP)     │
│ PriceOracle  │    │ GnoSwapOracle → pool.OracleConsult │
│ FixedPrice   │    │ sqrtPriceX96 → price conversion    │
│ TokenPriceReg│    │ spot fallback + priceScale (1e6)   │
└──────────────┘    └────────────────────────────────────┘
                              │
                    ┌─────────┴─────────┐
                    ▼                   ▼
              gno.land/r/gnoswap/pool   GRC20 tokens
              OracleConsult(TWAP)       COLL / BORW
              GetSlot0Tick(spot)
```

---

## Price Feeds — How We Get Prices

Prices come from the **GnoSwap TWAP oracle** via `gno.land/r/gnoswap/pool`:

1. **Pool path** — resolved from the collateral and borrow token IDs: `pool.GetPoolPath(collateralTokenKey, borrowTokenKey, DefaultFeeTier)`.
2. **TWAP lookup** — `pool.OracleConsult(poolPath, 1800)` returns the 30-minute time-weighted average tick. Falls back to `pool.GetSlot0Tick(poolPath)` (spot) if TWAP fails.
3. **sqrtPriceX96 → price** — `gnsmath.TickMathGetSqrtRatioAtTick(tick)` gives the sqrt price in Q96 fixed-point. Squared and divided by `2^192` to get raw token1-per-token0 price.
4. **Direction handling**:
   - Collateral is token0 → price = raw × `priceScale` (1e6 = 1.0).
   - Collateral is token1 → price = `priceScale` / raw (safe inversion, no int64 overflow).
5. **Decimal adjustment** — multiplies/divides by `10^(borrowDecimals − collateralDecimals)` to normalize across tokens with different decimals (e.g. USDC 6 vs ETH 18).
6. **Testnet fallback** — if no GnoSwap pool exists, returns `priceScale` (1.0 = 1 COLL = 1 BORW) so dev/test can proceed without a pool.

Price is stored in **priceScale units** (1e6 = 1.0), not Ray (1e18), to avoid int64 overflow on inversion (`Ray / price * Ray` would overflow at 1e36).

---

## Lending — How It Works & Flow

### Architecture

- **Pure packages** (`/p/`): `lending/math` (kink interest model), `lending/shares` (interest-bearing share accounting), `lending/health` (health factor + liquidation math), `lending/oracle` (PriceOracle interface + fixed price registry).
- **Realm** (`/r/`): `moneymarket` — state, init, actions, Render() UI pages.
- **State** — top-level `var` persistence: collateral/borrow tokens as GRC20s, AVL tree share ledgers, borrow principal trees, interest indices, reserve flags.

### User Flow

| Step | Function | What happens |
|------|----------|--------------|
| 1 | `MintCollateral(amount)` | Mints COLL test tokens to caller (dev only). |
| 2 | `ApproveCollateral(amount)` | Calls GRC20 `Approve` so the realm can TransferFrom the user's COLL. |
| 3 | `Deposit(amount)` | `accrueInterest()` → TransferFrom COLL from user to realm → `shares.MintShares()` mints interest-bearing shares to user. |
| 4 | `Borrow(amount)` | `accrueInterest()` → getPrice → compute max borrow via LTV (70%) → post-borrow health factor check (HF ≥ liquidation threshold 85%) → Mint BORW to user → record principal + borrow index. |
| 5 | `ApproveBorrow(amount)` | Approves realm to spend user's BORW for repayment. |
| 6 | `Repay(amount)` | TransferFrom BORW from user to realm → `borrowLedger.Burn()` destroys repaid debt → reduce principal + totalBorrow. |
| 7 | `Withdraw(shares)` | `accrueInterest()` → health factor validation (can't withdraw if it makes position liquidatable) → `shares.RedeemShares()` burns shares → Transfer COLL from realm to user. |

### Interest Accrual

`accrueInterest()` runs at the start of every state-changing action using `KinkModel` with per-block NanoRay rates:

- Base rate ~10% APY, kink at 80% utilization, jump slope ~500% APY.
- **Supply side**: exchange rate grows → share holders earn interest passively.
- **Borrow side**: borrow index accumulates → each user's debt grows via `principal * borrowIndex / userLastIndex`.

---

## Liquidation — What Happens When Price Falls Below Collateral

### Health Factor

```
HF (basis points) = (CollateralValue × CollateralFactorBP) / BorrowValue
```

- `CollateralValue` = shares × exchangeRate / Ray × price / priceScale
- `BorrowValue` = principal × borrowIndex / userLastIndex (BORW is numeraire, no price multiplier)
- **Liquidation threshold: 8500 BP (85%)** — if HF drops below this, position is liquidatable.
- **Max borrow (LTV): 7000 BP (70%)** — user can't borrow more than 70% of collateral value.

### Price Drop → Liquidation Chain

1. **Price oracle update** — `getPrice()` fetches new TWAP/spot from GnoSwap. If COLL price drops in BORW terms, `CollateralValue` shrinks.
2. **HF drops** — since `HF = CollateralValue × 7000 / BorrowValue`, a falling price reduces the numerator, lowering HF.
3. **Liquidatable check** — `health.IsLiquidatable(hf)` returns true when HF < 10000 BP (1.0). Positions between 70% and 85% are borrowed-but-safe; below 85% they become liquidatable.
4. **Liquidator calls `Liquidate(borrower)`**:
   - Checks borrower is liquidatable (HF < 1.0).
   - **Dynamic close factor** (Aave V3 style): HF > 9500 BP → 50% close factor; HF ≤ 9500 BP → 100% close factor (severely underwater positions fully liquidated).
   - Liquidator repays up to `closeFactor × borrowerDebt` of BORW to the realm.
   - Realm burns the repaid BORW and reduces borrower's principal.
   - Liquidator receives collateral shares: `repayAmount × priceScale × (1 + incentiveBP) / price` — i.e. repay amount in BORW converted to COLL at current price, plus a **5% liquidation incentive** (collateral seized at a discount).
   - Seized shares burned from borrower via `shares.RedeemShares()`.
5. **Result** — borrower's debt is reduced, liquidator profits from the incentive, protocol removes under-collateralized risk.

### Safety Properties

- **Withdraw blocked** if it would push HF below liquidation threshold.
- **Borrow blocked** if post-borrow HF < liquidation threshold (prevents immediately-liquidatable positions).
- **Reserve flags** (active/frozen/paused) can halt all operations if an asset is compromised.
- **Close factor caps** at 100% for severely underwater positions, preventing bad debt accumulation.
- All arithmetic uses safe chunked multiplication (`safeMulDiv`) to avoid int64 overflow.

---

## Local Development

### Prerequisites

Install the Gno toolchain:

```bash
curl -fsSL https://raw.githubusercontent.com/gnolang/gno/master/misc/install.sh | sh
export PATH="$HOME/.gno/bin:$PATH"
export GNOROOT=<path-to-gno-monorepo>
```

### Run Tests

All pure packages have comprehensive unit tests:

```bash
cd p/oxlend/lending/math && gno test .
cd p/oxlend/lending/shares && gno test .
cd p/oxlend/lending/health && gno test .
cd p/oxlend/lending/oracle && gno test .
```

Realm packages compile (lint) but have no test files:

```bash
cd r/oxlend/moneymarket && gno lint .
cd r/oxlend/oracle && gno lint .
```

### Run Local Dev Server

```bash
cd /workspace/app
gnodev .
```

gnoweb starts at `http://localhost:8888`. Access the moneymarket realm at:
`http://localhost:8888/r/oxlend/moneymarket`

---

## Frontend (Vercel)

Aave-style single-page app in `frontend/` (Vite + React + TypeScript). Reads go browser → Onyx RPC (`https://rpc.onyx.testnets.gno.land:443`, chain `onyx-1`); writes are signed by the user's Adena wallet extension (`window.adena` `DoContract`) — no keys on any server. GnoConnect meta tags are in `frontend/index.html`.

```bash
cd frontend
npm install
npm run dev      # local dev server
npm run build    # tsc --noEmit && vite build
npx vercel --prod   # deploy (after `npx vercel login`)
```

Note: the official Onyx gnoweb strips raw HTML from `Render()` output, which is why the realm UI is Markdown (embedded HTML forms still render on `-html` gnowebs). The standalone `gnoweb` with `-html` + `-aliases` for `/deposit` etc. is used for local testnet browsing.

## Deployment — Onyx Testnet (Deployed)

The protocol is deployed to Onyx testnet (`onyx-1`) under wallet `g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86`:

**Pure packages:**
- `gno.land/p/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/lending/math`
- `gno.land/p/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/lending/shares`
- `gno.land/p/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/lending/health`
- `gno.land/p/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/lending/oracle`

**Realms:**
- `gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/oracle`
- `gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/moneymarketv5`
- `gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/moneymarketv6` (height 1897517)
- `gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/moneymarketv7` (height 1897623, Markdown Render)
- `gno.land/r/g1ws5zh3kcghg9vu0llefvyw9p5j23cgtdp9ty86/oxlend/moneymarketv8` (height 1898114, Markdown Render + path sanitization; source committed in `r/oxlend/moneymarketv8/`)

### Deploy (General)

Get test tokens from the faucet: https://faucet.gno.land

```bash
export PATH="$HOME/.gno/bin:$PATH"
gnokey add <your-key>
# Fund the address via https://faucet.gno.land

# Deploy pure packages first (they are dependencies of realms)
gnokey maketx addpkg -pkgpath "gno.land/p/<addr>/oxlend/lending/math" -pkgdir ./p/oxlend/lending/math \
  -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 \
  -gas-wanted 60000000 -gas-fee 60000ugnot --broadcast -insecure-password-stdin <your-key>

# ... repeat for shares, health, oracle ...

# Deploy realms
gnokey maketx addpkg -pkgpath "gno.land/r/<addr>/oxlend/moneymarket" -pkgdir ./r/oxlend/moneymarket \
  -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 \
  -gas-wanted 60000000 -gas-fee 60000ugnot --broadcast -insecure-password-stdin <your-key>

gnokey maketx addpkg -pkgpath "gno.land/r/<addr>/oxlend/oracle" -pkgdir ./r/oxlend/oracle \
  -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 \
  -gas-wanted 60000000 -gas-fee 60000ugnot --broadcast -insecure-password-stdin <your-key>
```

### Mainnet (gnoland-1)

```bash
gnokey maketx addpkg -pkgpath "gno.land/r/<addr>/oxlend/moneymarket" -pkgdir ./r/oxlend/moneymarket \
  -chainid gnoland-1 -remote https://rpc.gno.land:443 \
  -gas-wanted 60000000 -gas-fee 60000ugnot --broadcast -insecure-password-stdin <your-key>
```

View on-chain at: `https://gno.land/r/oxlend/moneymarket`

---

## Importing in Other Projects

Add to your `gnomod.toml`:

```toml
module = "gno.land/your/project"

[[require]]
  path = "gno.land/p/oxlend/lending/math"
  version = "v0.0.0"

[[require]]
  path = "gno.land/p/oxlend/lending/shares"
  version = "v0.0.0"

[[require]]
  path = "gno.land/p/oxlend/lending/health"
  version = "v0.0.0"

[[require]]
  path = "gno.land/p/oxlend/lending/oracle"
  version = "v0.0.0"
```

Then import in your `.gno` files:

```gno
import (
	"gno.land/p/oxlend/lending/math"
	"gno.land/p/oxlend/lending/shares"
	"gno.land/p/oxlend/lending/health"
	"gno.land/p/oxlend/lending/oracle"
)
```

---

## Parameters (Conservative, Hardcoded for MVP)

| Parameter | Value | Description |
|-----------|-------|-------------|
| Collateral Factor | 7000 BP (70%) | Max LTV for borrowing |
| Liquidation Threshold | 8500 BP (85%) | Position becomes liquidatable |
| Liquidation Incentive | 500 BP (5%) | Bonus for liquidators |
| Close Factor (normal) | 5000 BP (50%) | Max debt repayable per liquidation (HF > 0.95) |
| Close Factor (severe) | 10000 BP (100%) | Max debt repayable per liquidation (HF ≤ 0.95) |
| Base Rate APY | ~10% | Base borrow rate |
| Kink Utilization | 8000 BP (80%) | Utilization kink point |
| Slope APY | ~50% | Rate slope below kink |
| Jump APY | ~500% | Rate slope above kink |
| Reserve Factor | 1000 BP (10%) | Protocol reserve from borrow interest |
| TWAP Window | 1800s (30 min) | Oracle lookback window |
| Fee Tier | 3000 (0.3%) | GnoSwap pool fee tier |

---

## Security Considerations

- Pure packages (`/p/`) cannot import realms (`/r/`) — the GnoSwap oracle adapter lives in `/r/` as required.
- Realm state is stored in package-level `var` variables, persisted across calls.
- `init(cur realm)` seeds state on first publication; `cur.Previous().Address()` identifies the caller.
- GRC20 tellers use `RealmTeller` which requires `rlm.IsCurrent()` to prevent spoofing.
- Price uses `priceScale = 1e6` instead of Ray (`1e18`) to avoid int64 overflow on inversion.
- All value calculations use `safeMulDiv()` (chunked multiplication) to prevent int64 overflow.
- Decimal adjustment normalizes prices across tokens with different decimals.
- Liquidation close factor limits debt repaid per liquidation; dynamic 50%/100% based on HF severity.

---

## License

MIT — built for the Gnome Tavern Hackathon + Gno.land Grants Program.