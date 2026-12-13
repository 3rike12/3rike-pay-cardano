use aiken/collection/list
use cardano/transaction.{Transaction}
use group.{approved}
use credit.{Claim, LoanAction, LoanDatum, Repay, lower_ms, owed, paid_to, upper_ms}

validator loan {
  spend(
    datum: Option<LoanDatum>,
    action: LoanAction,
    _own_ref: Data,
    self: Transaction,
  ) {
    expect Some(d) = datum
    when action is {
      // The borrower signs and the lender is paid what is owed, counting interest up to the latest time this
      // transaction can be valid (so choosing a late bound only costs the borrower more).
      Repay -> {
        expect Some(upper) = upper_ms(self.validity_range)
        let due_amount = owed(d.principal, d.rate_bps, upper - d.start)
        list.has(self.extra_signatories, d.borrower) && paid_to(
          self.outputs,
          d.lender,
          d.policy,
          d.name,
        ) >= due_amount
      }
      // After the due time (the transaction cannot be valid before it) the purse members claim the collateral.
      Claim -> {
        expect Some(lower) = lower_ms(self.validity_range)
        lower >= d.due && approved(d.purse, self.extra_signatories)
      }
    }
  }

  else(_) {
    fail
  }
}
