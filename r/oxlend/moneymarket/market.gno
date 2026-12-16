package moneymarket

import (
	"errors"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/grc20/v0"
	"gno.land/r/nt/grc20reg/v0"
	"gno.land/p/oxlend/lending/math"
	"gno.land/p/oxlend/lending/shares"
	"gno.land/p/oxlend/lending/health"
	pool "gno.land/r/gnoswap/pool"
	gnsmath "gno.land/p/gnoswap/gnsmath/v1"
	u256 "gno.land/p/gnoswap/uint256/v1"
)

const (
	Ray            int64  = 1_000_000_000_000_000_000
	BPDenom        int64  = 10_000
	DefaultFeeTier uint32 = 3000
)

// --- Protocol state (persisted as package-level vars) ---

// Tokens and their ledgers (for mint/burn)
var (
	collateralToken *grc20.Token
	borrowToken     *grc20.Token
	collateralLedger *grc20.PrivateLedger
	borrowLedger     *grc20.PrivateLedger
)

// Collateral side: interest-bearing shares
var (
	collateralShares shares.ShareLedger   // share balances per address
	collateralState  shares.MarketState   // exchange rate, totals
)

// Borrow side: principal balances + interest index
var (
	borrowBalances      avl.Tree  // address.String() -> int64 (borrow principal)
	totalBorrow         int64
	borrowIndex         int64     // Ray, cumulative borrow interest factor
	userLastBorrowIndex avl.Tree  // address.String() -> int64 (index at last action)
)

// Protocol parameters (conservative, hardcoded for hackathon MVP)
var (
	collateralFactorBP     int64 = 7000   // 70% max LTV
	liquidationThresholdBP int64 = 8500   // 85% liquidation threshold
	liquidationIncentiveBP int64 = 500    // 5% liquidation incentive
	closeFactorBP          int64 = 5000   // 50% max debt repayable per liquidation
)

// Oracle configuration
var (
	collateralTokenKey string
	borrowTokenKey     string
	poolPath           string
)

// Simple block counter for interest accrual (increments on each state-changing call)
var blockCounter int64

// Last accrued block for interest tracking
var lastAccrualBlock int64

// --- Initialization ---

func init(cur realm) {
	// Create collateral token
	collateralToken, collateralLedger = grc20.NewToken("OxLend Collateral", "COLL", 0, 0, cur)

	// Create borrow token
	borrowToken, borrowLedger = grc20.NewToken("OxLend Borrow", "BORW", 0, 0, cur)

	// Register tokens in the GRC20 registry for discovery
	grc20reg.Register(cross(cur), collateralToken, "")
	grc20reg.Register(cross(cur), borrowToken, "")

	// Initialize shares state (exchange rate starts at Ray = 1:1)
	collateralState = shares.NewMarketState()

	// Initialize borrow trees (zero values are usable empty trees)
	borrowBalances = avl.Tree{}
	userLastBorrowIndex = avl.Tree{}

	// Token keys for oracle and registry
	collateralTokenKey = collateralToken.ID()
	borrowTokenKey = borrowToken.ID()

	// GnoSwap pool path for price oracle
	poolPath = pool.GetPoolPath(collateralTokenKey, borrowTokenKey, DefaultFeeTier)

	lastAccrualBlock = 0
	blockCounter = 0
}

// --- Helper functions ---

func checkErr(err error) {
	if err != nil {
		panic(err)
	}
}

// getCollateralTeller returns a teller that acts as the moneymarket realm
// for moving collateral tokens.
func getCollateralTeller(cur realm) grc20.Teller {
	return collateralToken.RealmTeller(0, cur)
}

// getBorrowTeller returns a teller that acts as the moneymarket realm
// for moving borrow tokens.
func getBorrowTeller(cur realm) grc20.Teller {
	return borrowToken.RealmTeller(0, cur)
}

// caller returns the address of the user who invoked the current call.
func caller(cur realm) address {
	return cur.Previous().Address()
}

// getPrice reads the current price of collateral in terms of borrow token
// from the GnoSwap pool (TWAP with spot fallback).
func getPrice() (int64, error) {
	if poolPath == "" {
		return 0, errors.New("pool path not configured")
	}
	if !pool.ExistsPoolPath(poolPath) {
		return 0, errors.New("pool does not exist")
	}

	// Try TWAP first, fall back to spot price.
	meanTick, _, err := pool.OracleConsult(poolPath, 1800) // 30-min lookback
	if err != nil {
		tick, err := pool.GetSlot0Tick(poolPath)
		if err != nil {
			return 0, err
		}
		meanTick = tick
	}

	sqrtX96 := gnsmath.TickMathGetSqrtRatioAtTick(meanTick)

	// priceRaw = sqrtPriceX96^2 / 2^192 (price of token1 per token0)
	two192 := u256.NewUint(1)
	two192.Lsh(two192, 192)

	numerator, _ := u256.Zero().MulOverflow(sqrtX96, sqrtX96)
	priceRaw := u256.Zero().Div(numerator, two192)

	price := int64(priceRaw[0])
	if price == 0 {
		return 0, errors.New("zero price")
	}

	// Determine direction: if collateral token key < borrow token key
	// lexicographically, then collateral is token0, price = borrow per collateral.
	// Otherwise, collateral is token1, price = collateral per borrow (invert).
	if collateralTokenKey < borrowTokenKey {
		return price, nil
	}
	return Ray / price * Ray, nil
}

// accrueInterest updates global interest indices based on blocks since last accrual.
// This must be called at the start of every state-changing action.
func accrueInterest(cur realm) {
	blockCounter++
	currentBlock := blockCounter
	if currentBlock <= lastAccrualBlock {
		return
	}
	blocks := currentBlock - lastAccrualBlock
	lastAccrualBlock = currentBlock

	if blocks == 0 {
		return
	}

	// Get current utilization to compute interest rate
	totalCollateral := collateralState.TotalUnderlying
	totalBorrowVal := totalBorrow

	utilizationBP := math.UtilizationBPS(totalBorrowVal, totalCollateral)

	// Create a kink model for this market
	model := math.KinkModel{
		BaseRateNano:        47,   // ~10% APY base
		KinkUtilizationBP:   8000, // 80% kink
		BaseMultiplierNano:  238,  // ~50% slope APY
		JumpMultiplierNano:  2380, // ~500% jump APY
	}

	borrowRateNano := math.BorrowRateNano(model, utilizationBP)
	supplyRateNano := math.SupplyRateNano(borrowRateNano, utilizationBP, 1000) // 10% reserve

	// Accrue supply interest: update exchange rate
	shares.AccrueInterest(&collateralState, supplyRateNano, blocks)

	// Accrue borrow interest: update borrow index
	borrowIndex = math.AccumulateIndex(borrowIndex, borrowRateNano, blocks)
}

// getUserCollateralShares returns the user's collateral share balance.
func getUserCollateralShares(addr address) int64 {
	return collateralShares.BalanceOf(addr)
}

// getUserBorrowPrincipal returns the user's borrow principal.
func getUserBorrowPrincipal(addr address) int64 {
	raw := borrowBalances.Get(addr.String())
	if raw == nil {
		return 0
	}
	return raw.(int64)
}

// setUserBorrowPrincipal sets the user's borrow principal (removes entry if zero).
func setUserBorrowPrincipal(addr address, principal int64) {
	if principal == 0 {
		borrowBalances.Remove(addr.String())
	} else {
		borrowBalances.Set(addr.String(), principal)
	}
}

// getUserCollateralValue returns the user's collateral value in borrow token units.
// collateralValue = shares * exchangeRate / Ray * price
func getUserCollateralValue(addr address, price int64) int64 {
	shrs := getUserCollateralShares(addr)
	if shrs == 0 || price == 0 {
		return 0
	}
	underlying := shares.UnderlyingForShares(shrs, collateralState.ExchangeRate)
	if underlying == 0 {
		return 0
	}
	return underlying * price / Ray
}

// getUserBorrowValue returns the user's debt value in borrow token units.
// borrowValue = principal * borrowIndex / userLastIndex * price
func getUserBorrowValue(addr address, price int64) int64 {
	principal := getUserBorrowPrincipal(addr)
	if principal == 0 || price == 0 {
		return 0
	}
	rawIndex := userLastBorrowIndex.Get(addr.String())
	var userIndex int64
	if rawIndex == nil {
		userIndex = borrowIndex // first-time borrower uses current index
	} else {
		userIndex = rawIndex.(int64)
	}
	if userIndex == 0 {
		userIndex = Ray
	}
	debt := principal * borrowIndex / userIndex
	return debt * price / Ray
}

// getUserHealthFactor returns the user's health factor in basis points.
func getUserHealthFactor(addr address) int64 {
	price, err := getPrice()
	if err != nil {
		return 0
	}
	collateralVal := getUserCollateralValue(addr, price)
	borrowVal := getUserBorrowValue(addr, price)

	snap := health.PositionSnapshot{
		CollateralValue:       collateralVal,
		CollateralFactorBP:    collateralFactorBP,
		LiquidationThresholdBP: liquidationThresholdBP,
		BorrowValue:           borrowVal,
	}
	return health.HealthFactorBPS(snap)
}

// isLiquidatable checks if a position is eligible for liquidation.
func isLiquidatable(addr address) bool {
	hf := getUserHealthFactor(addr)
	return health.IsLiquidatable(hf)
}

// maxBorrow returns the maximum borrow value allowed against the user's collateral.
func maxBorrow(addr address, price int64) int64 {
	collateralVal := getUserCollateralValue(addr, price)
	return health.MaxBorrow(collateralVal, collateralFactorBP)
}
