//// A loan against collateral: the borrower's collateral is locked at the loan script. Repay principal plus simple
//// interest to the lender (the purse) and the borrower gets the collateral back. After the due time the purse's
//// members, by their threshold, may claim the collateral instead. There is no automatic liquidation.

use aiken/collection/list
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Address}
use cardano/assets
use cardano/transaction.{Output}
use group.{PurseDatum}

pub const year_ms: Int = 31_536_000_000

pub type LoanDatum {
  borrower: ByteArray,
  /// Where repayments go: the purse's script address.
  lender: Address,
  /// The purse that decides a claim after the due time.
  purse: PurseDatum,
  /// The loan token (policy and name; both empty for ada).
  policy: ByteArray,
  name: ByteArray,
  principal: Int,
  rate_bps: Int,
  /// POSIX ms.
  start: Int,
  due: Int,
}

pub type LoanAction {
  Repay
  Claim
}

/// Principal plus simple interest for `elapsed` ms, rounded up (never in the borrower's favour).
pub fn owed(principal: Int, rate_bps: Int, elapsed: Int) -> Int {
  let e = if elapsed < 0 {
    0
  } else {
    elapsed
  }
  let denom = 10_000 * year_ms
  principal + ( principal * rate_bps * e + denom - 1 ) / denom
}

/// The latest time the transaction can be valid at; None if it has no upper bound.
pub fn upper_ms(range: Interval) -> Option<Int> {
  when range.upper_bound is {
    IntervalBound { bound_type: Finite(t), .. } -> Some(t)
    _ -> None
  }
}

/// The earliest time the transaction can be valid at; None if it has no lower bound.
pub fn lower_ms(range: Interval) -> Option<Int> {
  when range.lower_bound is {
    IntervalBound { bound_type: Finite(t), .. } -> Some(t)
    _ -> None
  }
}

/// How much of the loan token goes to the lender's address.
pub fn paid_to(outputs: List<Output>, lender: Address, policy: ByteArray, name: ByteArray) -> Int {
  list.foldl(
    outputs,
    0,
    fn(o, acc) {
      if o.address == lender {
        acc + assets.quantity_of(o.value, policy, name)
      } else {
        acc
      }
    },
  )
}

test interest_is_simple_and_rounds_up() {
  and {
    owed(1_000_000, 1200, 0) == 1_000_000,
    // 12% a year for a full year
    owed(1_000_000, 1200, year_ms) == 1_120_000,
    // half a year
    owed(1_000_000, 1200, year_ms / 2) == 1_060_000,
    // 1 ms of interest on 1 unit is rounded up to 1 unit
    owed(1, 1200, 1) == 2,
    // a clock before the start never lowers what is owed
    owed(1_000_000, 1200, -5) == 1_000_000,
  }
}

test bounds_are_read_from_the_range() {
  let r = interval.between(10, 20)
  upper_ms(r) == Some(20) && lower_ms(r) == Some(10) && upper_ms(interval.after(5)) == None
}
