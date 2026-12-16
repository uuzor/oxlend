package moneymarket

import (
	"errors"

	"gno.land/p/oxlend/lending/health"
	"gno.land/p/oxlend/lending/shares"
)

// Deposit deposits collateral tokens into the market and mints interest-bearing
// shares to the caller. The caller must have previously approved the moneymarket
// realm to spend `amount` of collateral tokens via the GRC20 Approve function.
//
// Steps:
//   1. Accrue interest
//   2. Transfer COLL from caller to the moneymarket realm (TransferFrom)
//   3. Mint shares to the caller
//
// Returns the number of shares minted, or an error.
func Deposit(cur realm, amount int64) (int64, error) {
	if amount <= 0 {
		return 0, errors.New("deposit amount must be positive")
	}

	accrueInterest(cur)

	from := caller(cur)

	// Pull COLL from the caller into the moneymarket realm.
	// The caller must have approved the moneymarket realm address as a spender.
	teller := getCollateralTeller(cur)
	err := teller.TransferFrom(0, cur, from, cur.Address(), amount)
	if err != nil {
		return 0, err
	}

	// Mint interest-bearing shares to the caller.
	sharesMinted, err := shares.MintShares(&collateralShares, &collateralState, from, amount)
	if err != nil {
		return 0, err
	}

	return sharesMinted, nil
}

// Borrow borrows borrow tokens against the caller's deposited collateral.
// The borrow is only allowed if the resulting position remains healthy
// (health factor >= 1.0 after borrowing).
//
// Steps:
//   1. Accrue interest
//   2. Compute max borrowable against collateral
//   3. Check requested amount <= max borrowable
//   4. Update borrow index for the caller
//   5. Mint BORW tokens to the caller
//   6. Record the borrow principal
//
// Returns the amount borrowed, or an error.
func Borrow(cur realm, amount int64) (int64, error) {
	if amount <= 0 {
		return 0, errors.New("borrow amount must be positive")
	}

	accrueInterest(cur)

	addr := caller(cur)

	price, err := getPrice()
	if err != nil {
		return 0, err
	}
	if price == 0 {
		return 0, errors.New("price unavailable")
	}

	// Max borrowable against collateral (in borrow token value units).
	maxBorrowVal := maxBorrow(addr, price)
	if amount > maxBorrowVal {
		return 0, errors.New("borrow exceeds max borrowable")
	}

	// Update the caller's borrow index to the current index before adding new debt.
	rawIndex := userLastBorrowIndex.Get(addr.String())
	var userIndex int64
	if rawIndex == nil {
		userIndex = borrowIndex
	} else {
		userIndex = rawIndex.(int64)
	}
	if userIndex == 0 {
		userIndex = Ray
	}

	// Accrue interest on existing borrow principal: principal * borrowIndex / userIndex
	principal := getUserBorrowPrincipal(addr)
	accruedDebt := principal * borrowIndex / userIndex

	// New total debt value after borrowing `amount`
	newDebtVal := accruedDebt + amount
	if newDebtVal > maxBorrowVal {
		return 0, errors.New("borrow would exceed max borrowable after interest accrual")
	}

	// Mint BORW tokens to the caller.
	err = borrowLedger.Mint(addr, amount)
	if err != nil {
		return 0, err
	}

	// Update borrow state.
	newPrincipal := principal + amount
	setUserBorrowPrincipal(addr, newPrincipal)
	totalBorrow += amount
	userLastBorrowIndex.Set(addr.String(), borrowIndex)

	return amount, nil
}

// Repay repays borrow tokens owed by the caller. The caller must have previously
// approved the moneymarket realm to spend `amount` of borrow tokens.
//
// Steps:
//   1. Accrue interest
//   2. Transfer BORW from caller to the moneymarket realm (TransferFrom)
//   3. Burn the repaid BORW tokens
//   4. Update borrow balances
//
// Returns the amount repaid, or an error.
func Repay(cur realm, amount int64) (int64, error) {
	if amount <= 0 {
		return 0, errors.New("repay amount must be positive")
	}

	accrueInterest(cur)

	addr := caller(cur)

	principal := getUserBorrowPrincipal(addr)
	if principal == 0 {
		return 0, errors.New("no borrow principal to repay")
	}

	// Cap repayment at outstanding principal.
	if amount > principal {
		amount = principal
	}

	// Pull BORW from the caller into the moneymarket realm.
	teller := getBorrowTeller(cur)
	err := teller.TransferFrom(0, cur, addr, cur.Address(), amount)
	if err != nil {
		return 0, err
	}

	// Burn the repaid BORW tokens.
	err = borrowLedger.Burn(cur.Address(), amount)
	if err != nil {
		return 0, err
	}

	// Update borrow state.
	newPrincipal := principal - amount
	setUserBorrowPrincipal(addr, newPrincipal)
	totalBorrow -= amount

	return amount, nil
}

// Liquidate liquidates an under-collateralized position. The liquidator repays
// up to `closeFactorBP` of the borrower's debt and receives collateral at a
// discount (liquidation incentive).
//
// Steps:
//   1. Accrue interest
//   2. Check the borrower is liquidatable (health factor < 1.0)
//   3. Compute max repay amount (close factor)
//   4. Transfer BORW from liquidator to moneymarket realm
//   5. Transfer COLL collateral from moneymarket realm to liquidator (with incentive)
//   6. Burn repaid BORW
//   7. Update borrow balances
//
// Returns the amount of debt repaid, or an error.
func Liquidate(cur realm, borrower address) (int64, error) {
	accrueInterest(cur)

	liquidator := caller(cur)

	if borrower == liquidator {
		return 0, errors.New("cannot liquidate yourself")
	}

	if !isLiquidatable(borrower) {
		return 0, errors.New("borrower is not liquidatable")
	}

	price, err := getPrice()
	if err != nil {
		return 0, err
	}
	if price == 0 {
		return 0, errors.New("price unavailable")
	}

	borrowerDebt := getUserBorrowValue(borrower, price)
	if borrowerDebt == 0 {
		return 0, errors.New("borrower has no debt")
	}

	// Max repay value limited by close factor.
	maxRepayVal := health.LiquidationRepayAmount(borrowerDebt, closeFactorBP)
	if maxRepayVal == 0 {
		return 0, errors.New("close factor too small")
	}
	if maxRepayVal > borrowerDebt {
		maxRepayVal = borrowerDebt
	}

	// Convert repay value to borrow token amount.
	repayAmount := maxRepayVal / price
	if repayAmount == 0 {
		repayAmount = 1
	}

	// Pull BORW from the liquidator into the moneymarket realm.
	teller := getBorrowTeller(cur)
	err = teller.TransferFrom(0, cur, liquidator, cur.Address(), repayAmount)
	if err != nil {
		return 0, err
	}

	// Burn the repaid BORW tokens.
	err = borrowLedger.Burn(cur.Address(), repayAmount)
	if err != nil {
		return 0, err
	}

	// Reduce borrower's principal proportionally.
	borrowerPrincipal := getUserBorrowPrincipal(borrower)
	repaidPrincipal := repayAmount
	if repaidPrincipal > borrowerPrincipal {
		repaidPrincipal = borrowerPrincipal
	}
	newBorrowerPrincipal := borrowerPrincipal - repaidPrincipal
	setUserBorrowPrincipal(borrower, newBorrowerPrincipal)
	totalBorrow -= repaidPrincipal

	// Compute collateral to seize: repayAmount * price * (1 + incentive) / collateralPrice
	// Since price is collateral per borrow token, collateralSeized = repayAmount * (1 + incentiveBP/BPDenom)
	incentiveFactor := BPDenom + liquidationIncentiveBP
	collateralSeized := repayAmount * incentiveFactor / BPDenom

	borrowerShares := getUserCollateralShares(borrower)
	if collateralSeized > borrowerShares {
		collateralSeized = borrowerShares
	}
	if collateralSeized == 0 {
		return 0, errors.New("no collateral available to seize")
	}

	// Transfer COLL from moneymarket realm to liquidator.
	collTeller := getCollateralTeller(cur)
	err = collTeller.Transfer(0, cur, liquidator, collateralSeized)
	if err != nil {
		return 0, err
	}

	// Burn the seized shares from the borrower.
	_, err = shares.RedeemShares(&collateralShares, &collateralState, borrower, collateralSeized)
	if err != nil {
		return 0, err
	}

	return repayAmount, nil
}
