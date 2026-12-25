# The full cost of a video

The question is simple: *what did this video cost?* The answer is spread over receipts, credits, monthly plans, rented
machines and the agent's own tokens. No script sees all of them. This page is the routine that leaves nothing out.

**Why it exists.** On one of our films the voice service was topped up by hand on its website. The producer script
never saw it, nobody wrote it down, and the final bill said "amount not recorded". The receipt was in the mailbox all along: 5.50 USD.

## Four numbers, never added together

| Number | What it means |
|---|---|
| **Used by this video** | paid clips, voices, images and rented hours that this film used, prepaid credit included. **This is the answer to "what did it cost?"** |
| **Covered by plans** | work done inside a monthly plan. No extra cash, so it is counted in credits or minutes |
| **Paid in** | top-ups during the project. Buying 50 USD of credit and using 26 is 50 here and 26 above |
| **Agent tokens** | tokens written and read. If a plan covers them, a price per token is only a comparison |

Adding them counts the same money twice. If a price is not known, the report says "at least", never zero.

## The routine

**Day one,** before the first call:

```bash
node scripts/cost.mjs init --project P      # then list every service, plan and machine in telemetry/cost-sources.json
node scripts/cost.mjs balance --project P --provider minimax --value 12.40 --unit usd
node scripts/cost.mjs plan --project P --name "Assistant plan" --usd-per-month 100 --evidence "invoice 2026-12"
```

A plan needs a use row too, or it stays listed as missing: `add --project P --provider assistant --what "agent work" --plan "Assistant plan"`.

Take a balance reading for **every prepaid service**. For credits, add what one is worth if you know it:
`--unit credits --usd-per-unit 0.01`.

**The moment it happens,** not at the end. Whoever does it by hand tells the agent, and the agent writes the row in the same turn:

| What happened | Command after `node scripts/cost.mjs` |
|---|---|
| Someone bought credit | `payment --project P --provider minimax --usd 25 --amount 4208 --currency JPY --evidence "receipt 25 Dec"` |
| Clips made by hand in a web app on a plan | `add --project P --provider flow --what "12 clips" --plan "Google AI" --quantity 240 --unit credits` |
| A paid call outside the producer | `add --project P --provider minimax --what "shot 12, take 3" --usd 0.40 --basis computed --request-id JOB` |
| The price is not known yet | `add --project P --provider elevenlabs --what "narration v2" --unknown` |
| The price is found later | `settle --project P --id ROW --usd 5.50 --basis billed --evidence "receipt"` |
| A machine is rented, then deleted | `rental --project P --start --id POD --provider runpod --rate 0.89`, then `rental --project P --stop --id POD --usd 0.31` |
| Your own PC rendered all night | `power --project P --machine "gaming PC" --watts 450 --hours 8 --usd-per-kwh 0.30` |
| A payment for work that was thrown away | `add … --waste` |

`--basis` says how the amount is known: `billed` (on a bill or returned by the provider), `computed` (measured quantity x
price list) or `estimate`. Rejected takes count: they were paid for.

**At every approval gate,** show the person the first block of the report. Before a paid batch, show the expected cost next to it.

**At the end:**

1. Take the second balance reading of every prepaid service.
2. Search the mailbox (with the person's agreement) for receipts from every provider in the list, between the first day and today.
3. Read the bill of every rented machine, and check that none is left.
4. Count the agent's tokens: `node scripts/telemetry.mjs run --project P` ([telemetry](telemetry.md)).
5. `node scripts/cost.mjs report --project P --strict`

`COMPLETE` means that every listed source has a row, no price is unknown, no rental is open, every prepaid service has two readings that agree
with the rows, and the tokens are counted. It cannot know about a service that nobody listed, so **ask the person**: "Did you pay or use anything that is not
in this list?" If something cannot be found, deliver the film anyway and leave `INCOMPLETE` visible with the reason.

## What is recorded automatically

- `produce.mjs` writes every paid call to `ledger.jsonl`. Failed calls are shown but not counted: a provider may or may not bill them, so check, then `settle --id ledger:LINE`.
- `scripts/take-record.mjs` records takes made by hand ([telemetry](telemetry.md)). The report looks in `takes_dirs` of `telemetry/rules.json`, else in `takes/`.
- The report reads both. A call found in two places counts once **if both carry the same request id**; without one it is counted twice, so record a call in one place only.

**Not** recorded automatically: anything in a web app, top-ups, plans, rentals, and tools run by hand (`identity-sheet.mjs`,
`extract-voice.mjs`, a provider file run directly). Add those rows yourself.

## Where each provider shows the truth

| Provider | Where |
|---|---|
| ElevenLabs | `GET /v1/user/subscription` gives characters used and the limit. The `character-cost` response header gives one call, in characters, not money |
| MiniMax | the balance in the web console (its billing API is by invitation). Tasks can only be looked up for 7 days, so record at once |
| OpenRouter | a finished job normally returns `usage.cost`; without it the report shows our estimate, so check the account page. A separate key per film also gives a total and a hard limit |
| Gemini API | AI Studio, usage and billing. Responses hold token counts, not money |
| Google Flow | the credit history at <https://one.google.com/ai/activity>. No export |
| Suno | the account page, or ask through its official MCP server |
| OpenAI API | the Costs API with an admin key, in daily totals |
| Runpod | `runpodctl billing pods` |
| Colab | `colab usage`, in compute units |

Two costs that are easy to forget: **licences** (Remotion needs a paid licence for companies with more than 3 employees; free plans of
some music services do not allow commercial use) and **expiry** (unused credit can lapse).

Never put a full card number, an invoice file or an API key in the cost file. A receipt number is enough. Keep the project folder private.

## Agent tokens as money, for comparison

`--token-prices prices.json` shows what the tokens would cost at API prices. Copy today's prices, in USD per million tokens, from the
model's own page:

```json
{"model-id": {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}}
```
