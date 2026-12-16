# OxLend — Isolated Money Market on Gno.land

**Namespace:** `oxlend`
**Pure packages:** `gno.land/p/oxlend/lending/{math,shares,health,oracle}`
**Realm:** `gno.land/r/oxlend/moneymarket`
**Realm oracle adapter:** `gno.land/r/oxlend/oracle`

OxLend is an isolated, reusable lending protocol built for the Gnome Tavern Hackathon and the Gno.land Grants Program. It consists of pure, importable packages under `/p/` and a thin realm under `/r/` that wires them together with on-chain state, GRC20 tokens, and a `Render()` UI for gnoweb.

## Repository Layout

```
/p/oxlend/lending/math/        # Interest rate model (KinkModel, utilization, rates)
/p/oxlend/lending/shares/      # Interest-bearing share accounting (ShareLedger, exchange rate)
/p/oxlend/lending/health/      # Health factor + liquidation checks (HF BPS, liquidatable, close factor)
/p/oxlend/lending/oracle/      # Price oracle interface + fixed price oracle + price registry
/r/oxlend/oracle/              # Realm-level GnoSwap TWAP price adapter
/r/oxlend/moneymarket/         # Thin realm: deposit/borrow/repay/liquidate + Render() UI
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    gnoweb (http://localhost:8888)           │
│              /r/oxlend/moneymarket → Render() UI            │
└─────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼─────────────────────────────┐
│              r/oxlend/moneymarket (realm)                 │
│  • init(cur) — creates COLL/BORW GRC20 tokens             │
│  • Deposit(cur, amount) — mint interest-bearing shares    │
│  • Borrow(cur, amount) — borrow against collateral        │
│  • Repay(cur, amount) — repay borrow principal            │
│  • Liquidate(cur, borrower) — liquidate underwater pos.   │
│  • Render(path) — gnoweb HTML pages                       │
└─────────────────────────────┬─────────────────────────────┘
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
│ TokenPriceReg│    │ spot fallback + deviation check    │
└──────────────┘    └────────────────────────────────────┘
                              │
                    ┌─────────┴─────────┐
                    ▼                   ▼
              gno.land/r/gnoswap/pool   GRC20 tokens
              OracleConsult(TWAP)       COLL / BORW
              GetSlot0Tick(spot)
```

## Package Details

### `lending/math` — Interest Rate Model

- `KinkModel` — kink/utilization-based model with per-block NanoRay rates
- `UtilizationBPS(totalBorrow, totalSupply)` — utilization in basis points
- `BorrowRateNano(model, utilizationBP)` — borrow rate per block (NanoRay)
- `SupplyRateNano(borrowRateNano, utilizationBP, reserveFactorBP)` — supply rate
- `InterestAccrued(principal, rateNano, blocks)` — safe simple interest
- `AccumulateIndex(index, rateNano, blocks)` — cumulative interest index
- `MaxBorrowable(collateralValue, ltvBP)` — max borrow at given LTV
- `NewKinkModel(baseAPYBP, kinkBP, slopeAPYBP, jumpAPYBP, blocksPerYear)` — from annualized rates

Rates use `Ray = 1e18` fixed-point, `NanoRay = 1e9` for per-block math to avoid int64 overflow.

### `lending/shares` — Interest-Bearing Share Accounting

- `ShareLedger` — AVL tree share balances per address
- `MarketState` — exchange rate, total shares, total underlying
- `MintShares(led, state, addr, underlying)` — mint shares for a deposit
- `RedeemShares(led, state, addr, shares)` — burn shares, return underlying
- `AccrueInterest(state, rateNano, blocks)` — grow exchange rate on interest
- `UnderlyingForShares(shares, exchangeRate)` — convert shares → underlying
- `SharesForUnderlying(underlying, exchangeRate)` — convert underlying → shares

Exchange rate uses `Ray = 1e9` (9 decimal places). Starts at 1:1 and grows as supply interest accrues.

### `lending/health` — Health Factor + Liquidation

- `PositionSnapshot` — collateral value, borrow value, factors
- `HealthFactorBPS(snap)` — health factor in basis points (>= 10000 = healthy)
- `IsLiquidatable(hfBP)` — true if HF < 10000
- `MaxBorrow(collateralValue, collateralFactorBP)` — max borrow at collateral factor
- `LiquidationRepayAmount(borrowValue, closeFactorBP)` — max repay per liquidation
- `LiquidationCollateralSeized(repayBorrow, incentiveBP, borrowPrice, collateralPrice)` — collateral seized with incentive
- `CheckLiquidation(snap, closeFactorBP, incentiveBP, borrowPrice, collateralPrice)` — full liquidation evaluation

### `lending/oracle` — Price Oracle Interface

- `PriceOracle` interface — `Price(base, quote) -> int64 (Ray-scaled)`
- `FixedPriceOracle` — constant price for testing/dev
- `TokenPriceRegistry` — caches prices per token pair

Pure package — no realm imports. Realm-level GnoSwap adapter lives in `r/oxlend/oracle`.

### `r/oxlend/oracle` — GnoSwap TWAP Adapter

- `GnoSwapOracle` — implements `oracle.PriceOracle` using `gno.land/r/gnoswap/pool`
- Reads TWAP via `OracleConsult(poolPath, secondsAgo)`, falls back to spot `GetSlot0Tick`
- Computes price from `sqrtPriceX96`: `price = sqrtPriceX96^2 / 2^192`
- Handles token direction (base is token0 vs token1)
- Configured at `init()` with pool path, token pair, TWAP window

### `r/oxlend/moneymarket` — Money Market Realm

State (package-level `var`):
- `collateralToken`, `borrowToken` — GRC20 tokens
- `collateralShares`, `collateralState` — share ledger + market state
- `borrowBalances`, `totalBorrow`, `borrowIndex`, `userLastBorrowIndex` — borrow state
- `collateralFactorBP` (7000), `liquidationThresholdBP` (8500), `liquidationIncentiveBP` (500), `closeFactorBP` (5000)

Functions (all take `cur realm` first):
- `Deposit(cur, amount) (int64, error)` — deposit COLL, mint shares
- `Borrow(cur, amount) (int64, error)` — borrow BORW against collateral
- `Repay(cur, amount) (int64, error)` — repay BORW principal
- `Liquidate(cur, borrower) (int64, error)` — liquidate underwater position
- `Render(path) string` — gnoweb UI pages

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

**Note:** The realm's `init()` function runs on first publication. In local dev, you may need to publish the realm first via a transaction before gnoweb can serve it.

## Deployment

### Testnet (Onyx)

Get test tokens from the faucet: https://faucet.gno.land

```bash
export PATH="$HOME/.gno/bin:$PATH"

# Deploy to Onyx testnet
gnokey add <your-key>
# Fund the address via https://faucet.gno.land

gno publish ./r/oxlend/moneymarket \
  -chainid onyx-1 \
  -remote https://rpc.onyx.testnets.gno.land:443 \
  -from <your-key>

gno publish ./r/oxlend/oracle \
  -chainid onyx-1 \
  -remote https://rpc.onyx.testnets.gno.land:443 \
  -from <your-key>
```

View on-chain at: `https://gno.land/r/oxlend/moneymarket`

### Mainnet (gnoland-1)

```bash
gno publish ./r/oxlend/moneymarket \
  -chainid gnoland-1 \
  -remote https://rpc.gno.land:443 \
  -from <your-key>

gno publish ./r/oxlend/oracle \
  -chainid gnoland-1 \
  -remote https://rpc.gno.land:443 \
  -from <your-key>
```

View on-chain at: `https://gno.land/r/oxlend/moneymarket`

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

## Parameters (Conservative, Hardcoded for MVP)

| Parameter | Value | Description |
|-----------|-------|-------------|
| Collateral Factor | 7000 BP (70%) | Max LTV for borrowing |
| Liquidation Threshold | 8500 BP (85%) | Position becomes liquidatable |
| Liquidation Incentive | 500 BP (5%) | Bonus for liquidators |
| Close Factor | 5000 BP (50%) | Max debt repayable per liquidation |
| Base Rate APY | ~10% | Base borrow rate |
| Kink Utilization | 8000 BP (80%) | Utilization kink point |
| Slope APY | ~50% | Rate slope below kink |
| Jump APY | ~500% | Rate slope above kink |
| Reserve Factor | 1000 BP (10%) | Protocol reserve from borrow interest |
| TWAP Window | 1800s (30 min) | Oracle lookback window |
| Fee Tier | 3000 (0.3%) | GnoSwap pool fee tier |

## Security Considerations

- Pure packages (`/p/`) cannot import realms (`/r/`) — the GnoSwap oracle adapter lives in `/r/` as required
- Realm state is stored in package-level `var` variables, persisted across calls
- `init(cur realm)` seeds state on first publication; `cur.Previous().Address()` identifies the caller
- GRC20 tellers use `RealmTeller` which requires `rlm.IsCurrent()` to prevent spoofing
- Oracle deviation check prevents manipulation attacks
- Liquidation close factor limits debt repaid per liquidation (50%)
- All arithmetic uses safe chunked multiplication to avoid int64 overflow

## License

MIT — built for the Gnome Tavern Hackathon + Gno.land Grants Program.