<p align="center">
  <img src="web/public/mark.png" width="80" alt="3rike Pay mark" />
</p>

<h1 align="center">3rike Pay</h1>

<p align="center"><b>Proof on both ends of the chat.</b><br/>A WhatsApp wallet for money and US stocks. The person proves they're an adult with Concordium ID,<br/>and the research agent proves who it is in Concordium's Agent Registry.</p>

<p align="center">
  <a href="VIDEO_URL"><img alt="Watch the demo video, 2 minutes 50 seconds" src="https://img.shields.io/badge/demo%20video-2%3A50-5ef0b4?style=flat-square&labelColor=05080b&logo=youtube&logoColor=white" /></a>
  <a href="https://testnet.ccdscan.io/?dentity=account&daddress=3RaYBHbwKXTs8WS7bQPHhJkFKkD5hh7Vhv4Uwj893iNJRNE6Ha"><img alt="Live on Concordium testnet" src="https://img.shields.io/badge/live-Concordium%20testnet-5ef0b4?style=flat-square&labelColor=05080b" /></a>
  <a href="https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Yd9oX5YxUojmsbb9K"><img alt="Agent 2043, badge valid" src="https://img.shields.io/badge/agent-%232043%20%C2%B7%20badge%20valid-5ef0b4?style=flat-square&labelColor=05080b" /></a>
  <a href="#how-it-works"><img alt="Age check: 18+ zero-knowledge proof" src="https://img.shields.io/badge/age%20check-18%2B%20zero--knowledge-edebe4?style=flat-square&labelColor=05080b" /></a>
  <img alt="1664 tests passing" src="https://img.shields.io/badge/tests-1664%20passing-edebe4?style=flat-square&labelColor=05080b" />
  <img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-edebe4?style=flat-square&labelColor=05080b" />
</p>

<p align="center">
  <a href="https://wa.me/2348109379285?text=verify%20me"><b>Try it on WhatsApp</b></a> ·
  <a href="VIDEO_URL"><b>Demo video</b></a> ·
  <a href="#60-second-tour-for-judges"><b>Judge tour</b></a> ·
  <a href="#testnet-proof"><b>Testnet proof</b></a> ·
  <a href="#see-it"><b>Screenshots</b></a> ·
  <a href="#run-it-yourself"><b>Run it</b></a>
</p>

<p align="center">
  <a href="https://wa.me/2348109379285?text=verify%20me"><img src=".github/media/banner.jpg" width="100%" alt="3rike Pay: proof on both ends of the chat. Verified on Concordium" /></a>
</p>

A chat can't see who's typing, or who is answering. 3rike Pay asks both ends of the chat for proof, and keeps nothing it
doesn't need.

| Who | What they prove | What stays private |
|---|---|---|
| **The person** | That they are 18 or older, with one zero-knowledge proof from the Concordium ID app. | Their documents and birth date never leave the phone. 3rike Pay keeps only that the check passed. |
| **The research agent** | That it is agent **#2043** in Concordium's Agent Registry, and that its public profile matches the hash on chain. | Nothing. The profile is public on purpose, so anyone can check it. |
| **Each check** | Concordium's verifier anchors an audit record of the request on chain before the app sees it. | The proof itself stays between the app, the verifier and 3rike Pay. |

Built for the **Concordium hackathon**.

- Try it: WhatsApp **+234 810 937 9285**, send `verify me` ([open chat](https://wa.me/2348109379285?text=verify%20me))
- Demo video: VIDEO_URL (2 minutes 50 seconds)
- Agent: **#2043**, badge `JyP9Yd9oX5YxUojmsbb9K`, owner account [`3RaYBHbw…NJRNE6Ha` on CCDScan](https://testnet.ccdscan.io/?dentity=account&daddress=3RaYBHbwKXTs8WS7bQPHhJkFKkD5hh7Vhv4Uwj893iNJRNE6Ha)
- Agent card: https://api-pay.3rike.com/agent-card.json
- Licence: MIT

> The Concordium integration runs on testnet, so the checks involve no real money. The proofs come from the real
> Concordium ID app and are checked by Concordium's own credential verification service. Nothing is mocked.

---

## Demo video

<p align="center">
  <a href="VIDEO_URL"><img src=".github/media/demo-video.jpg" width="100%" alt="Watch the 3rike Pay demo video on YouTube" /></a>
</p>

**[Watch it on YouTube](VIDEO_URL)**. It runs 2 minutes 50 seconds. Everything from 1:07 is screen recordings of the live
bot and verify page.

| Time | What it shows |
|---|---|
| 0:00 | The problem: a chat can't see who's typing |
| 0:30 | 3rike Pay, verified on Concordium |
| 0:44 | The person: one zero-knowledge fact, over 18 |
| 0:57 | The agent: #2043 in the Agent Registry, its profile hash on chain |
| 1:07 | The real app: asking to buy, and the bot asking for proof first |
| 1:21 | The private link and the Concordium ID app |
| 1:30 | Approving one fact, and the verifier's check |
| 1:43 | Verified in WhatsApp, stocks unlocked |
| 1:48 | The research answer with its "Verified agent" line |
| 2:07 | A one-cent buy, then "My stocks" |
| 2:23 | Under the hood |
| 2:37 | Try it |

## The problem

On WhatsApp, one text can send money or buy a stock. But a chat has no slot for an ID card, so a bot can't tell an adult
from a kid on a parent's phone. And when an AI answers questions about money, anyone can give a bot a trustworthy name.

The usual fixes are both bad. Ask for a passport and you hold documents you never wanted to keep. Ask for nothing and
anyone trades. 3rike Pay asks for one fact, proven, and checks the agent's identity on every answer.

## 60-second tour for judges

1. **Check the agent, no app needed.** Open the
   [badge check](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Yd9oX5YxUojmsbb9K). It returns
   `"badge_valid": true`, `"token_id": 2043` and `"hash_matches_on_chain": true`. The owner account is on
   [CCDScan](https://testnet.ccdscan.io/?dentity=account&daddress=3RaYBHbwKXTs8WS7bQPHhJkFKkD5hh7Vhv4Uwj893iNJRNE6Ha).
2. **Open 3rike Pay on [WhatsApp](https://wa.me/2348109379285?text=Hi)** and send `Hi`. Ask to buy a stock, for example
   `buy 1 usd of rkt`. The bot asks you to prove you're an adult first.
3. **Send `verify me`.** Open the link (it works for 30 minutes), press **Connect the app**, and approve the request in
   the Concordium ID app. It shows exactly what is shared: **Over 18 Years Old**. The page and WhatsApp both confirm.
   You need the Concordium ID app set to testnet, with a testnet identity.
4. **Ask about a stock**, for example `Tell me about Apple`. Under the answer: `Verified agent · Concordium badge
   JyP9Yd9oX5YxUojmsbb9K`.

No Concordium ID app to hand? Steps 1 and 4 and the [screenshots](#see-it) need none.

## See it

Every frame below is a screen recording of the live bot and verify page on Concordium testnet, made on 9 December 2026
on the team's own phone. No mock-ups.

<table>
  <tr>
    <td width="25%"><img src=".github/media/gate.jpg" alt="The bot asking for an adult proof before a buy" /><br/><sub><b>Proof first.</b> Asked to buy, the bot asks for an adult proof.</sub></td>
    <td width="25%"><img src=".github/media/link.jpg" alt="The private verify link" /><br/><sub><b>A private link.</b> Signed, no phone number in it, valid for 30 minutes.</sub></td>
    <td width="25%"><img src=".github/media/adult.jpg" alt="The verify page" /><br/><sub><b>The verify page.</b> Built on <code>@concordium/verification-web-ui</code>.</sub></td>
    <td width="25%"><img src=".github/media/approve.jpg" alt="The Concordium ID app asking to share Over 18" /><br/><sub><b>One fact.</b> The app shows what is shared: Over 18 Years Old.</sub></td>
  </tr>
  <tr>
    <td><img src=".github/media/approved.jpg" alt="Verification approved" /><br/><sub><b>Approved.</b> Concordium's verifier checked the proof.</sub></td>
    <td><img src=".github/media/verified.jpg" alt="The verified message in WhatsApp" /><br/><sub><b>Back in WhatsApp.</b> Verified as an adult, stocks unlocked.</sub></td>
    <td><img src=".github/media/chart.jpg" alt="A stock chart from the research assistant" /><br/><sub><b>Research.</b> Chart, price and range for RKT.</sub></td>
    <td><img src=".github/media/badge.jpg" alt="The verified agent line under an answer" /><br/><sub><b>Verified agent.</b> The badge line under the answer, with its sources.</sub></td>
  </tr>
  <tr>
    <td><img src=".github/media/quote.jpg" alt="A quote for a one-cent buy" /><br/><sub><b>A clear quote.</b> What you pay, what you get, the fee, held for 5 minutes.</sub></td>
    <td><img src=".github/media/bought.jpg" alt="Bought" /><br/><sub><b>Bought.</b> After a typed yes.</sub></td>
    <td><img src=".github/media/stocks.jpg" alt="My stocks" /><br/><sub><b>My stocks.</b> What you hold and how it's doing.</sub></td>
    <td></td>
  </tr>
</table>

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor U as Person on WhatsApp
    participant B as 3rike Pay
    participant W as Verify page
    participant V as Concordium verifier
    participant C as Concordium testnet
    participant I as Concordium ID app
    participant R as Agent Registry

    U->>B: buy 1 usd of rkt
    B-->>U: Prove you're an adult first. Send "verify me"
    U->>B: verify me
    B-->>U: A signed link, valid for 30 minutes
    U->>W: Open the link, connect the app
    W->>B: Ask for a request for this connection
    B->>V: Create it: birth date on or before today minus 18
    V->>C: Anchor the request's audit record
    B->>C: Wait until the record is final, then store the request
    W->>I: Show the request
    U->>I: Approve "Over 18 Years Old"
    I-->>W: Zero-knowledge proof
    W->>B: The proof
    B->>V: Check it against the stored request
    V-->>B: Passed
    B-->>U: You're verified as an adult. Stocks unlocked
    U->>B: Tell me about Apple
    B->>R: check-badge JyP9Yd9oX5YxUojmsbb9K
    R-->>B: badge_valid
    B-->>U: The answer, and "Verified agent · Concordium badge"
```

- **The link names no one.** It carries a user id and an expiry, signed with HMAC-SHA256. Never a phone number.
- **The server writes the question.** It builds the request and stores it, so the page can't ask for less than an adult
  proof.
- **The request is anchored first.** Concordium's verifier records the request on chain, and the server waits until
  that record is final before the app is asked.
- **The proof is checked against our copy.** The verifier checks the app's answer against the request stored for that
  person. A request made for someone else is refused.
- **We keep one fact.** A row that says the person passed, with its audit record id. WhatsApp confirms once, the first
  time.
- **The agent's line is earned.** Before the line is added, the bot asks the registry's `check-badge`. The line appears
  only when `badge_valid` is true and there are no issues. A valid answer is cached for an hour; an invalid one is
  asked again after two minutes.
- **The card is served byte for byte.** The registry stores the SHA-256 of `agent-card.json`, so the card is built the
  same way every time and carries exactly the block the registry gives for the badge.

## How Concordium is used

| Concordium piece | What 3rike Pay does with it |
|---|---|
| **Concordium ID app** | Holds the person's identity and makes the age proof. 3rike Pay never sees the identity. |
| **Verify and Access** | The verify page (`web/src/verify`, served at `pay.3rike.com/verify`) uses `@concordium/verification-web-ui` to connect to the app over WalletConnect. |
| **Credential verification service** | `concordium/credential-verification-service:0.1.0` runs next to the API (`docker-compose.yml`, testnet node). It creates the request, anchors its audit record and checks the proof. |
| **Agent Registry** | The research assistant is token **2043**, owned by account `3RaYBHbw…NJRNE6Ha`, pointing at `https://api-pay.3rike.com/agent-card.json`. |
| **Verified by Concordium badge** | Badge `JyP9Yd9oX5YxUojmsbb9K`, embedded in the card as an extension and checked through `check-badge` before every "Verified agent" line. |

## Testnet proof

Checked on 9 December 2026.

| What | Where |
|---|---|
| Agent owner account | [`3RaYBHbwKXTs8WS7bQPHhJkFKkD5hh7Vhv4Uwj893iNJRNE6Ha`](https://testnet.ccdscan.io/?dentity=account&daddress=3RaYBHbwKXTs8WS7bQPHhJkFKkD5hh7Vhv4Uwj893iNJRNE6Ha) on CCDScan |
| Registry entry | Token **2043**, status `Active` |
| Badge check | [`check-badge/JyP9Yd9oX5YxUojmsbb9K`](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Yd9oX5YxUojmsbb9K): `badge_valid: true`, all 14 checks true, no issues |
| Agent card | [`agent-card.json`](https://api-pay.3rike.com/agent-card.json), SHA-256 `f86c26acf813b6dd1cd294d8f4deea9a97e548bdb1ec39880efd89c979b40d44`, the same as `metadata_hash_hex` on chain |

### What has been verified

| Check | Result |
|---|---|
| **The full flow on a phone, on testnet**: a buy asked for proof, `verify me`, the link, approval in the Concordium ID app, the WhatsApp confirmation, a research answer with the badge line, a one-cent buy | Passed on 9 December 2026. Recorded in the [demo video](VIDEO_URL) and the [screenshots](#see-it). |
| **The registry's own check of the agent** | `badge_valid: true`, no issues, and the card's hash matches the one on chain. |
| **The card we serve against the chain** | The SHA-256 of the live card equals the registry's `metadata_hash_hex`. |
| **Unit tests for the Concordium code** (23, in `tests/concordium.test.ts` and `tests/concordiumKeyfile.test.ts`) | All pass. They cover links that are tampered with or expired, no phone number in a link, the age claim, the proof checked against our stored request, someone else's request refused, a verifier outage treated as not verified, waiting for the anchor, retries, one WhatsApp confirmation, the badge line only while valid, the card's stable bytes, and the verifier's key file. |
| **The whole suite** | 1,664 tests in 89 files, all passing (`npm test`). |

## Security model

- **No document or birth date reaches 3rike Pay.** The app proves one fact. The server stores the request, the audit
  record id and the result.
- **A link can't be forged, or used after 30 minutes.** It is signed, and the API answers an old or altered link with
  "This link has expired".
- **The browser can't lower the bar.** The server builds the request. The page only passes it to the app.
- **A proof can't be borrowed.** It is checked against the request stored for the person who opened the link.
- **An outage locks, it doesn't open.** If the verifier can't be reached, the person is not verified, and with the
  check switched on nobody can buy until it is back.
- **The bot can't claim a badge it doesn't have.** The line is built from the registry's answer, and it is blank when
  the badge is invalid or the registry is down.
- **The verify API is rate limited** to 30 requests a minute.

## Honest limits

- **Testnet only.** The code also takes `CONCORDIUM_NETWORK=mainnet`, but it hasn't been run there.
- **Verified once, verified for good.** The proof isn't asked for again.
- **One verifier.** If it is down, nobody can verify, and with the check on, nobody can buy.
- **A badge is cached for up to an hour.** A badge that stops checking out could still show for up to an hour.
- **Trying the age check needs the Concordium ID app on testnet**, with a testnet identity.
- **The assistant gives general information, not advice.** Its card says it is read-only: it never trades for anyone.
- **Tokenized stocks follow the share's price; they are not the share.** The bot says so in every quote.
- **The minimum stock order is $0.01 for testing** (`STOCKS_MIN_ORDER_USD` in `config.yaml`).
- **No outside security review yet.**

## Run it yourself

Requires Node 18+.

```sh
npm install
cp .env.example .env                     # set DATABASE_URL=file:./prisma/dev.db and RELAY_RECIPIENT=<your Base address>
npm run db:generate:sqlite && npm run db:push:sqlite
npm run dev                              # the API
npm run dev:web                          # the site and the verify page, in a second terminal
npm test                                 # 1,664 tests
```

**The Concordium check.** Set these in `.env`, then start the stack with `docker compose up --build`, which also runs
the verifier on testnet:

```sh
CONCORDIUM_KEY_FILE=/abs/path/private.export   # the testnet account key the verifier signs with; setting it switches the check on
WALLETCONNECT_PROJECT_ID=...                    # for the verify page (free at dashboard.reown.com)
CONCORDIUM_REQUIRE_FOR_STOCKS=true              # buying needs the proof (config.yaml already sets this)
CONCORDIUM_AGENT_BADGE=JyP9Yd9oX5YxUojmsbb9K    # shows the verified-agent line while the badge checks out
```

`node scripts/concordium-keyfile.js` builds the key file from an exported testnet key. At boot the API logs one line
saying whether the adult check is on, whether the verifier is healthy, and whether the badge is valid.

**With Docker** (API, Redis, Postgres and the verifier): set `DATABASE_URL=postgresql://threerike:threerike@postgres:5432/threerike_pay`
and `COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml` in `.env`, then `docker compose --profile local-db up --build`.
The app runs `prisma db push` on boot, so `DATABASE_URL` must point at a database you intend it to change.

## Deploy

- **Website.** Vercel serves `https://3rike.com` and the pay and verify pages, from `vercel.json` at the root, with
  `PAY_API_URL=https://api-pay.3rike.com`.
- **API.** On EC2: point `api-pay.3rike.com` at the server, open ports 80 and 443 only, set `.env` (including
  `PUBLIC_BASE_URL=https://pay.3rike.com` and `API_DOMAIN=api-pay.3rike.com`), then
  `docker compose --profile edge up -d --build`. Caddy gets the TLS certificates. To release, `git pull` and run the same
  command.

## The rest of 3rike Pay

- **Money in.** Pay links and top-ups from any chain and token, through [Relay](https://relay.link). Each invoice gets
  its own deposit address and lands as USDC on Base in the treasury (`src/services/relay.ts`, `cryptoInvoice.ts`).
- **One balance** in KES, TZS or NGN, and **cash-out to a Nigerian bank account** through AutoRamp
  (`/cashout 13000 gtbank 0123456789`).
- **Stocks.** `price of tesla` sends a chart, a buy shows every cost and waits for a typed yes, `my stocks` shows
  profit and loss, and `watch tesla 3%` sends a price alert (`src/bot/stocks.ts`, `src/services/stock*.ts`).
- **The research assistant** answers with read-only tools, and every number it states is checked against its sources
  (`src/services/agent/`, accuracy cases in `evals/`).
- **KYC for payouts** through Toden, when `TODEN_SECRET_KEY` is set.

| Path | What |
|---|---|
| `src/services/concordium.ts` | Signed links, the age request, the proof check, the badge check and the agent card |
| `src/api/concordium.ts` | The verify page's API and `/agent-card.json` |
| `web/src/verify/` | The verify page, on `@concordium/verification-web-ui` |
| `scripts/concordium-keyfile.js` | Builds the verifier's key file |
| `src/bot/`, `src/services/` | The WhatsApp bot, payments, stocks and the assistant |
| `tests/` | The test suite |

## What's next

- **One naira "add money" journey into stocks**, so a short balance in the buy flow leads straight to a top-up and back.
- **Say "from ₦1,500"** in the bot and on the landing page, and confirm it with one real $1 trade.
- **Run the assistant's accuracy cases before each deploy.**
- **Try voice notes on a real phone.**

## Licence



[MIT](LICENSE). The Geist, Geist Mono and Instrument Serif typefaces in the pictures are under the SIL Open Font License.

## Cardano: purses on chain

Purses are shared USDCx funds on Cardano. Members approve over WhatsApp; the bot signs for them with keys derived from one master secret, and a validator written in Aiken (`cardano/`) only lets money move when enough members sign. Loans lock collateral at a second validator and are repaid with simple interest. The operator wallet pays every fee.

**Turn it on** (off by default; without these the bot runs on test naira only):

1. Create two files on the server (mode 600, never in the repo): the operator wallet (`{"ed25519_sk": "ed25519_sk1…"}`) and a 32-byte hex master secret. **Back the master secret up: lose it and every purse is locked.**
2. Set `CARDANO_NETWORK` (`preprod` or `mainnet`), `CARDANO_KEY_FILE`, `CARDANO_MASTER_FILE`. Optional: `CARDANO_NGN_PER_USD`, `CARDANO_MAX_UNITS` (cap one purse, in USDCx micro-units), `CARDANO_LOAN_DAYS` (these non-secret settings live in `config.yaml`; collateral follows `BILLS_LTV_PERCENT`). The key files are secrets and stay in the environment. See `.env.example`.
3. Run `npm run db:push` (adds `ChainJob` and the loan chain fields), then start the bot.
4. Fund the operator wallet with ADA for fees (and a little USDCx on a testnet demo to top up repayments).

**Before real money:** run `scripts/mainnet-dryrun.ts` (shows addresses and balance; `--yes` locks 3 ADA and spends 1 ADA, capped at 10 ADA).

**Retries.** Every on-chain step is a job in `ChainJob`: it is retried with growing waits, the signed transaction is saved before it is submitted (a crash cannot cause a double spend), and a job that keeps failing is marked `failed`. `npx tsx scripts/chain-jobs.ts` lists what is waiting; add `--retry` to requeue failed jobs.

**Proof on preprod.** `scripts/purse-chain-test.ts`, `scripts/purse-service-test.ts`, `scripts/loan-chain-test.ts` and `scripts/purse-loan-service-test.ts` run the validators and the service against the real preprod chain with test ADA.

**Real yield (Liqwid).** With `PURSE_YIELD_SOURCE=liqwid`, a purse that has been locked on chain stakes `PURSE_STAKE_PERCENT` (70) of its USDCx: it moves to the purse's yield wallet (a key derived from the same master secret) and is supplied to Liqwid. The ledger pays the market's live supply rate, never more than `PURSE_YIELD_PERCENT`; if Liqwid can't be reached it uses the configured rate. A spend or loan that needs more than the liquid share makes the bot withdraw the shortfall from Liqwid first, and the request completes once the USDCx is back in the purse. The mainnet USDCx market has shown very high rates at times (about 34%); the cap keeps the promise at 12%. **Not yet proven on a live chain:** Liqwid's Preview testnet fails to evaluate supply transactions, so test this with a small amount on mainnet.

**Testing without USDCx.** There is no USDCx faucet on preprod, so `CARDANO_ASSET: ada` (in `config.yaml`) makes purses hold test ADA instead, one ADA standing in for one dollar. It only works on preprod: on mainnet the setting is ignored and purses always hold USDCx.
