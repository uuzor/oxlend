# OxLend Bugs — Aave V3 Review Findings

All bugs found during comparison against Aave V3 core contracts, with severity and fix status.

## CRITICAL

### BUG-001: Price not Ray-scaled + inversion overflow
**File:** `r/oxlend/moneymarket/market.gno` → `getPrice()`
**Status:** FIXED

When collateral is token0, `getPrice()` returned the raw pool ratio (e.g. 2000 USDC per ETH) instead of Ray-scaled (`2000 * 1e18`). This made `getUserCollateralValue()` compute `underlying * 2000 / 1e18 ≈ 0`, effectively zeroing out all collateral value.

When collateral is token1, `Ray / price * Ray` overflows int64 (`1e18 * 1e18 = 1e36 > 9.2e18`), causing a panic or silent wrap.

**Fix:** Introduced `priceScale = 1e6` constant. Non-inversion returns `priceRaw * priceScale`; inversion returns `priceScale / priceRaw` (safe, no overflow).

### BUG-002: No Withdraw function
**File:** `r/oxlend/moneymarket/actions.gno`
**Status:** FIXED

Users could deposit collateral but never withdraw it. Aave V3 has `SupplyLogic.executeWithdraw()` which burns aTokens and returns underlying.

**Fix:** Added `Withdraw(cur, sharesToBurn)` with health factor validation — cannot withdraw if it would make the position liquidatable.

## HIGH

### BUG-003: Fixed close factor (50%)
**File:** `r/oxlend/moneymarket/market.gno` → `closeFactorBP`
**Status:** FIXED

Hardcoded `closeFactorBP = 5000` (50%). Aave V3 uses dynamic close factor: 50% when HF > 0.95, 100% when HF ≤ 0.95 (`CLOSE_FACTOR_HF_THRESHOLD`). Severely underwater positions could only be 50% liquidated, leaving bad debt.

**Fix:** Added `dynamicCloseFactor(hfBP)` — returns `closeFactorMaxBP` (100%) when HF ≤ 9500 BP, `closeFactorNormalBP` (50%) otherwise.

### BUG-004: Borrow only checks LTV, not health factor
**File:** `r/oxlend/moneymarket/actions.gno` → `Borrow()`
**Status:** FIXED

Only checked `amount > maxBorrowVal` (LTV = 70%). A user could borrow up to 70% LTV and immediately be liquidatable (HF between 70% and 85%). Aave V3 requires `healthFactor > 1e18` before allowing borrow.

**Fix:** Added post-borrow health factor validation — `HF >= liquidationThresholdBP` required before allowing borrow.

## MEDIUM

### BUG-005: int64 overflow in value calculations
**File:** `r/oxlend/moneymarket/market.gno` → `getUserCollateralValue()`, `getUserBorrowValue()`
**Status:** FIXED

`underlying * price / Ray` overflows int64 when `underlying = 1e12` and `price = 1e18` (`1e30 > 9.2e18`). `principal * borrowIndex` similarly overflows.

**Fix:** Added `safeMulDiv(a, b, c)` — chunked multiplication `(a * b) / c` that avoids int64 overflow.

### BUG-006: No reserve active/frozen/paused flags
**File:** `r/oxlend/moneymarket/market.gno`
**Status:** FIXED

No reserve lifecycle flags. Aave V3 checks `isActive`, `!isFrozen`, `!isPaused` on every operation. A compromised asset cannot be frozen.

**Fix:** Added `reserveActive`, `reserveFrozen`, `reservePaused` package-level vars with `requireReserveActive()` check at start of `accrueInterest()`.

### BUG-007: Borrow value multiplied by collateral price
**File:** `r/oxlend/moneymarket/market.gno` → `getUserBorrowValue()`
**Status:** FIXED

`debt * price / Ray` multiplied debt by collateral price, but BORW is the numeraire (debt is already in BORW). This double-counted the price, inflating debt values.

**Fix:** `getUserBorrowValue()` now returns `principal * borrowIndex / userIndex` (no price multiplier).

### BUG-008: No decimal adjustment in price
**File:** `r/oxlend/moneymarket/market.gno` → `getPrice()`
**Status:** FIXED

No handling for tokens with different decimals (e.g. USDC 6 decimals vs ETH 18 decimals). Aave V3 normalizes via `assetUnit = 10^decimals`.

**Fix:** Added decimal adjustment: `price * 10^(borrowDecimals - collateralDecimals)`.

### BUG-009: No events emitted (NOT FIXED)
**File:** `r/oxlend/moneymarket/actions.gno`
**Status:** NOT FIXED — deferred to post-MVP

No `Deposit`, `Withdraw`, `Borrow`, `Repay`, `Liquidate` events emitted. Off-chain indexers and wallets cannot track protocol activity. Aave V3 emits events for every state change.

## LOW

### BUG-010: No price oracle sentinel / circuit breaker (NOT FIXED)
**File:** `r/oxlend/moneymarket/market.gno`
**Status:** NOT FIXED — deferred to post-MVP

No `priceOracleSentinel` to pause borrows/liquidations if the GnoSwap oracle is compromised. Aave V3 has `IPriceOracleSentinel.isBorrowAllowed()` / `isLiquidationAllowed()`.

## NOT A BUG — Design Differences

- **Interest model:** OxLend uses per-block kink model (Aave V3 uses optimal utilization ratio with two slopes). Both are utilization-based; acceptable for MVP.
- **Debt tokens:** OxLend uses a single global borrow index + `userLastBorrowIndex` (Aave V3 uses separate VariableDebtToken/StableDebtToken ERC20s). Functionally equivalent for MVP.
- **Collateral:** OxLend uses interest-bearing shares (Aave V3 uses aTokens). Both accrue interest via growing exchange rate/index.
