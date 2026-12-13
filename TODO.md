# TODO

Things we decided to do later, not now.

## Stocks

- [x] **Lower the minimum order.** Default is now $1 (`STOCKS_MIN_ORDER_USD=1`). The $5 was our own setting, not a limit of the money-in side: naira top-ups through Paycrest start at about $1 (`PAYCREST_MIN_USD=1`) and do not need NEAR Intents. Still to do: say "from ₦1,500" in the bot and on the landing page, and confirm with one real $1 trade.
- [ ] **One naira "add money" journey into stocks.** Today `/topup` and stocks are separate. Pick the money-in route (naira bank transfer through Paycrest, or crypto), then make a short balance in the buy flow lead straight into it and back to the same buy.

## Agent

- [ ] **Run the accuracy cases before each deploy.** `python3 scripts/with-env-file.py .env -- npx tsx scripts/eval-agent.ts` (needs the model key; it paces its calls and takes about a minute). Add a case whenever the assistant gets something wrong.
- [ ] **Voice notes: try them on a real phone.** The transcription code is tested, but it has not been run against a real WhatsApp voice note. Needs `VOICE_API_KEY` (or `GROQ_API_KEY`) on the server.
