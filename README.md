<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/velourdev/velour@595d041726bd/assets/banner.png" alt="Velour" width="100%">
</p>

<h1 align="center">Velour</h1>

<p align="center">
  The first uncensored AI marketplace for hosted and local models on Robinhood Chain.<br>
  Use one API, or run them on your own Mac. Nothing cut.
</p>

<p align="center">
  <a href="https://velour.sh">velour.sh</a> · <a href="https://x.com/useVelour">@useVelour</a>
</p>

---

## What it is

Velour is a single place to find and run open, uncensored AI models.

- **Catalogue**: browse models with a plain description of what each one is good at.
- **Try**: 10 free messages on the low-cost models, no sign-up.
- **Run**: one account, one balance and one API across every hosted model.
- **Run locally**: download open models and run them on your own Mac with the [Velour CLI](https://github.com/velourdev/cli).
- **Pay as you go**: top up with USDG on Robinhood Chain, from $1, with no gas to pay. Models are charged at cost, with no markup.
- **Earn**: holders of $VELOUR claim credit from a daily pool.

## Status

Live at [velour.sh](https://velour.sh). Chat as a guest, or connect a wallet for the full catalogue. The first 100 wallets get $1 of free inference.

Sign-in is by wallet on Robinhood Chain. Signing is free and sends no transaction.

$VELOUR is live on Robinhood Chain. The only contract address is `0x6ec991f45a2f16b87c98a7388afebe9b1ee66f1a`, also shown at [velour.sh/token](https://velour.sh/token).

Full guide: [docs.velour.sh](https://docs.velour.sh). MCP server: [velourdev/mcp](https://github.com/velourdev/mcp). CLI for running open models on your own Mac: [velourdev/cli](https://github.com/velourdev/cli).

## Stack

Built on Cloudflare: one Worker serves the pages and the API, with D1 for wallets, guests and credit.

## Development

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the values
npx wrangler d1 migrations apply velour --local
npm run dev
```

| Path | Contents |
|---|---|
| `src/index.js` | Worker: routing, wallet sign-in, guests, model list, chat, API |
| `src/earn.js` | Hold to earn: holder ledger, daily snapshot, claims |
| `src/meter.js` | Credit: holds, charging and refunds |
| `src/pay.js` | USDG top-ups over x402 |
| `src/chain.js` | Chain servers, with fallbacks |
| `public/` | Pages, styles and the WebGL hero |
| `migrations/` | Database schema |

## Contact

arez@velour.sh · [@useVelour](https://x.com/useVelour)
