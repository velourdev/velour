<p align="center">
  <img src="assets/banner.png" alt="Velour" width="100%">
</p>

<h1 align="center">Velour</h1>

<p align="center">
  The marketplace for uncensored AI models.<br>
  Try them, compare them, run them through one API. Nothing cut.
</p>

<p align="center">
  <a href="https://velour.sh">velour.sh</a>
</p>

---

## What it is

Velour is a single place to find and run open, uncensored AI models.

- **Catalogue** — browse models with a plain description of what each one is good at.
- **Try** — chat with any model before paying for it.
- **Run** — one account, one balance and one API across every model.
- **Publish** — model makers list their work and earn from its usage.

## Status

Early development. This repository currently holds the landing page; the marketplace and API are not live yet.

## Stack

Built on Cloudflare.

## Running the landing page

The page is a single static file with no build step and no dependencies.

```bash
npx serve .
```

Then open the address it prints. Any other static file server works too.

## Repository layout

| Path | Contents |
|---|---|
| `index.html` | Landing page: markup, styles and the WebGL2 renderer in one file |
| `assets/` | Brand images |

## Contact

arez@velour.sh
