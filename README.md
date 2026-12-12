<p align="center">
  <img src="assets/banner.png" alt="Velour" width="100%">
</p>

<h1 align="center">Velour</h1>

<p align="center">
  The marketplace for uncensored AI models.<br>
  Try them, compare them, run them through one API. Nothing cut.
</p>

<p align="center">
  <a href="https://velour.sh">velour.sh</a> · <a href="https://x.com/useVelour">@useVelour</a>
</p>

---

## What it is

Velour is a single place to find and run open, uncensored AI models.

- **Catalogue**: browse models with a plain description of what each one is good at.
- **Try**: chat with any model before paying for it.
- **Run**: one account, one balance and one API across every model.
- **Publish**: model makers list their work and earn from its usage.

## Status

Private beta.

- [velour.sh](https://velour.sh): waitlist. The first 100 wallets get free inference.
- [beta.velour.sh](https://beta.velour.sh): the app, open to whitelisted wallets.

Sign-in is by wallet on Robinhood Chain. Signing is free and sends no transaction.

## Stack

Built on Cloudflare: one Worker serves the pages and the API, with D1 for the waitlist and credit.

## Development

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the values
npx wrangler d1 migrations apply velour --local
npm run dev
```

| Path | Contents |
|---|---|
| `src/index.js` | Worker: routing, wallet sign-in, waitlist, model list, chat |
| `public/` | Pages, styles and the WebGL hero |
| `migrations/` | Database schema |

## Contact

arez@velour.sh · [@useVelour](https://x.com/useVelour)
