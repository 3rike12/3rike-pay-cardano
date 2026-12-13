# Naira T-bills (testnet proof of concept)

Buy and hold a naira Treasury bill from WhatsApp, cash it out, and borrow against it.
**Testnet only, test money only, and nothing to do with USDC.** The bill and the cNGN it is paid in are mocks on Base Sepolia.

## Test money is kept completely apart from real money
People use **test naira** and **test bills**, held in their own tables (`TestAccount`, `TestEntry`; `src/services/testAccount.ts`). They are
not the money ledger and not the stock positions, so nothing that adds up real money (wallet balances, solvency, trial balance, `my stocks`,
reports) can see them, and real money can never be spent on the test bills. A test checks that the bills code never imports the real
ledger or positions. Every message says "Test mode" and every amount is written "test ₦". Test naira comes from a faucet
(`get test naira`, ₦100,000 once a day). Still run it on a separate testnet instance with its own database if you can.

## Deployed on Base Sepolia (2026-12-12)
- Mock cNGN: `0xf99187d177a9c6d35866187a0ee19ba5144ca212`
- Naira bill: `0x82a5cb8d8680b29085812f3509f25a7ea65e6b67` (1800 bps a year)
- Test cNGN minted: 1,000,000 to the bill (redemption reserve) and 1,000,000 to the treasury `0x879cC279991D86e1B38CdAbF069632ECb32cD4FF`.
- Checked on chain with a real mint, buy and redeem round trip: 1000 cNGN bought 1000 bills at 1.000000 and redeemed back to 1000 cNGN.
- The deployer (owns the mock cNGN, so it can mint more) is a testnet-only key kept off the repo.

## What people can say
- `get test naira`: free test naira (once a day).
- `buy ₦5000 of tbills` (also `invest 5k in t-bills`): spends test naira on bills.
- `my tbills`: bills held, what they're worth, and how much they could borrow.
- `sell my tbills` or `cash out ₦1000 of my tbills`: back into test naira at today's price.
- `borrow ₦2000 against my tbills`: up to 50% of the bills' value, 12% a year simple interest. The bills used as security are locked until the loan is repaid.
- `my loan`, `repay my loan`: repays the oldest loan in full and returns the bills.
"bills" alone is never treated as T-bills (it means electricity and airtime bills): a request has to say t-bill, treasury bill, ngn bill or naira bill.

## How it works
- `MockTBill`: one bill is worth `nav()` cNGN, starting at 1.000000 and growing at a fixed rate a year (1800 bps, about 18%, like a Nigerian bill). Buy with cNGN, redeem for cNGN.
- `MockCNGN`: a plain naira stablecoin (1 token = 1 naira). The owner mints it. No swap, no USDC.
- People deal in test naira only. The treasury wallet (Privy) settles in cNGN on Base Sepolia through `src/services/venues/tbill.ts` (approve cNGN then buy; or redeem), with the same safety rules as the stock venue: the trade is written down first, idempotent on the order reference, amounts read from receipts, an unmined trade is never refunded.
- `src/services/bills.ts` is the money side: test-account debits and credits, `BillOrder` rows, loans (`BillLoan`). Every movement has an idempotency key; a paid-for order that did not settle is re-driven by the background pass.

## Run it
1. Deploy from a machine with a funded Base Sepolia key in a file (the key is never printed):
   `node scripts/tbill-deploy.mjs --key-file /path/to/key --treasury <treasury wallet address>`
   It deploys both contracts and mints test cNGN to the bill (to pay interest) and to the treasury (to buy bills with). The treasury wallet also needs a little Sepolia ETH for gas, or Privy gas sponsorship.
2. The two addresses are already in `config.yaml` (`BILLS_CONTRACT`, `BILLS_CNGN_CONTRACT`), so any instance running this config has the bills on. An environment variable of the same name overrides the file; set them empty to turn the bills off on an instance. For a **separate testnet instance with its own database** you can also set them by environment:
   ```
   BILLS_CONTRACT=<bill address>
   BILLS_CNGN_CONTRACT=<cNGN address>
   ```
   (optional: `BILLS_MIN_NGN`, `BILLS_LTV_PERCENT`, `BILLS_LOAN_RATE_PERCENT`, `BILLS_RPC_URL`). It refuses to start the bills on any chain but Base Sepolia (`BILLS_CAIP2`), and needs the Privy wallet and `TREASURY_ADDRESS`.
3. Allow the treasury wallet to call the two contracts in the Privy policy, rebuild, then in WhatsApp: `buy ₦5000 of tbills`.

## Not in the POC
Real issuer tokens, real cNGN delivered to a user wallet (people only see test naira), liquidation if the bills lose value, partial repayments, the adult check for bills, and tax/regulatory wording.
