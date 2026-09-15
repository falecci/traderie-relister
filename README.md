# Traderie Relisteeer

Playwright automation that logs into Traderie, opens your profile listings page for a specific Traderie game URL, and clicks every visible `Relist` or `Republish` action it can find.

## Setup

1. Install dependencies:

   ```bash
   npm install
   npx playwright install chromium
   ```

2. Create a local env file:

   ```bash
   cp .env.example .env
   ```

3. Set at least:

   ```bash
   TRADERIE_URL=https://traderie.com/diablo2resurrected
   TRADERIE_EMAIL=you@example.com
   TRADERIE_PASSWORD=your-password
   ```

## Usage

Typecheck:

```bash
npm run check
```

Run headless:

```bash
npm run relist
```

Run with a visible browser:

```bash
npm run relist:headed
```

## GitHub Actions

An hourly workflow is included at `.github/workflows/traderie-relist.yml`.

It runs at `17` minutes past every hour under `xvfb` with a headed Chromium session:

```yaml
schedule:
  - cron: "17 * * * *"
```

You can also run it manually from the GitHub Actions UI with `Run workflow`.
Manual runs support optional overrides for:

```bash
traderie_url
traderie_profile_url
```

Set these repository secrets before enabling it:

```bash
TRADERIE_URL
TRADERIE_EMAIL
TRADERIE_PASSWORD
TRADERIE_PROFILE_URL   # optional
```

The workflow also caches `artifacts/browser-profile` between runs so Traderie sessions and browser state can be reused.

## Notes

- `TRADERIE_URL` should be the Traderie game URL you want to target, for example `https://traderie.com/diablo2resurrected`.
- `TRADERIE_PROFILE_URL` is optional. If you set it, the script goes straight to that profile and appends `/listings` when needed.
- `TRADERIE_BASE_URL` is still accepted as a compatibility fallback, but `TRADERIE_URL` is the preferred variable.
- If Traderie shows a captcha or an extra verification step, run with `HEADLESS=false` and complete that step manually in the opened browser.
- Failure screenshots are written to `artifacts/last-error.png`.
