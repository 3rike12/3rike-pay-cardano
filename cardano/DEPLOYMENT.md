# Cardano testnet (preprod) deployment

A Cardano script needs no deploy step: it is usable the moment someone sends funds to its address. These are the two
validators on **preprod**, published as reference scripts so they are visible on chain at a known place
(`deployment.preprod.json` is the machine-readable copy; `scripts/deploy-testnet.ts` repeats it safely).

| Validator | Script hash | Address (preprod) | Reference script (tx#index) |
|---|---|---|---|
| purse (`purse.purse.spend`, 481 bytes) | `8bcc673d7331df0f03e9b457394d8cbb291d59ace33fca0f09f7b566` | `addr_test1wz9uceeawvca7rcrax69ww2d3jajj82e4n3nljs0p8mm2esun2my6` | `4270f361d0ac839e2497840147b9d738c565dee499625c0e1290408a671e87e3#0` |
| loan (`loan.loan.spend`, 1188 bytes) | `60c0aea982ffea05355352254f47672fdc21e8f31c8110cc07e86a81` | `addr_test1wpsvpt4fstl75pf42dfz2n68vuhacg0g7vwgzyxvql5x4qgwzt5v2` | `34e810eac166149dc172544d22a3693a3cb47a59e6f2b0685914ebaf14a59aa1#0` |

Operator wallet (pays all fees): `addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk`.

## Proof on chain (preprod, test ADA)

Look any of these up on https://preprod.cardanoscan.io/transaction/<hash>.

- **Purse, 2 of 3 spend accepted** (one signature is rejected by the validator): `8de798188edc93260ba57ab30ab5f2027877b27a00c467a79ba0dcb1f1c87952`
- **Purse, spend with exact change back to the purse**: `85bc818094e9d56ed575e6dad124e1b1e78e7ab5609db46c90cb77006ab24b6f`
- **Loan lent through the service** (principal out, collateral locked at the loan script): `69c91ec33291b77ebe092b1ffc015b1bdf7068a397fc37334633e8e857a2c1da`
- **Loan repaid with interest, collateral released**: `5ff56d3b324a746ea3d22090895a6750401c6963b682a29bcb942a4e5067d542`
- **Loan repaid (validator test, underpayment rejected first)**: `f958c42eda1a028b069b18b075363eb312df1ea3502ccdf68d3021d1a3edf9ec`
- **Overdue loan claimed by 2 of 3 purse members** (early and single-approval claims rejected): `c10ad78001048bd3de08cad0be7b7e716af3e0dcf1ec4d4fb4c86415befbebde`

## Not covered on testnet

USDCx itself: the xReserve deposits from Ethereum Sepolia are confirmed there, but Circle's relay has not minted them on
Cardano preprod yet, so the tests above used test ADA. The code holds USDCx only (`CARDANO_NETWORK` picks the asset id).
Liqwid's Preview testnet fails to evaluate supply transactions, so real yield is untested until it can run on mainnet.
