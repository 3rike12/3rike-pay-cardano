//// A shared purse: money locked at a script address that moves only when enough of the members sign.

use aiken/collection/list

pub type PurseDatum {
  /// Verification key hashes of the members.
  owners: List<ByteArray>,
  /// How many of them must sign to spend.
  threshold: Int,
}

/// A purse is well formed when members are distinct and 1 <= threshold <= members.
pub fn well_formed(d: PurseDatum) -> Bool {
  let n = list.length(d.owners)
  n > 0 && d.threshold >= 1 && d.threshold <= n && list.unique(d.owners) == d.owners
}

/// How many members are among the transaction's signers.
pub fn approvals(d: PurseDatum, signers: List<ByteArray>) -> Int {
  list.count(d.owners, fn(o) { list.has(signers, o) })
}

pub fn approved(d: PurseDatum, signers: List<ByteArray>) -> Bool {
  well_formed(d) && approvals(d, signers) >= d.threshold
}

test two_of_three_needs_two() {
  let d = PurseDatum { owners: ["a", "b", "c"], threshold: 2 }
  and {
    !approved(d, ["a"]),
    approved(d, ["a", "c"]),
    approved(d, ["c", "b", "a"]),
    !approved(d, ["x", "y"]),
  }
}

test strangers_do_not_count() {
  let d = PurseDatum { owners: ["a", "b"], threshold: 2 }
  !approved(d, ["a", "z", "z"])
}

test malformed_purses_never_approve() {
  and {
    !approved(PurseDatum { owners: [], threshold: 1 }, ["a"]),
    !approved(PurseDatum { owners: ["a", "b"], threshold: 0 }, ["a"]),
    !approved(PurseDatum { owners: ["a", "b"], threshold: 3 }, ["a", "b"]),
    !approved(PurseDatum { owners: ["a", "a"], threshold: 2 }, ["a"]),
  }
}
