use cardano/transaction.{Transaction}
use group.{PurseDatum, approved}

/// Spending from a purse needs `threshold` of its members to sign the transaction.
validator purse {
  spend(
    datum: Option<PurseDatum>,
    _redeemer: Data,
    _own_ref: Data,
    self: Transaction,
  ) {
    expect Some(d) = datum
    approved(d, self.extra_signatories)
  }

  else(_) {
    fail
  }
}
