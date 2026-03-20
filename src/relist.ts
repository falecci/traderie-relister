import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import { chromium } from "playwright-extra";
import type { Locator, Page } from "playwright";

type ClickOptions = {
  timeout?: number;
};

type RoleName = Parameters<Page["getByRole"]>[0];

type LocatorCandidate = {
  description: string;
  create: (page: Page) => Locator;
};

type RepublishStats = {
  pagesVisited: number;
  republished: number;
};

const ARTIFACTS_DIR = path.resolve("artifacts");
const USER_DATA_DIR = path.join(ARTIFACTS_DIR, "browser-profile");
const BASE_URL = process.env.TRADERIE_URL || process.env.TRADERIE_BASE_URL || "";
const PROFILE_URL = process.env.TRADERIE_PROFILE_URL || "";
const EMAIL = process.env.TRADERIE_EMAIL || "";
const PASSWORD = process.env.TRADERIE_PASSWORD || "";
const HEADLESS = !/^(false|0|no)$/i.test(process.env.HEADLESS || "true");
const SLOW_MO_MS = Number.parseInt(process.env.SLOW_MO_MS || "0", 10) || 0;
const NAVIGATION_TIMEOUT_MS =
  Number.parseInt(process.env.NAVIGATION_TIMEOUT_MS || "45000", 10) || 45000;
const DEFAULT_LOCALE = process.env.TRADERIE_LOCALE || "en-US";
const DEFAULT_TIMEZONE =
  process.env.TRADERIE_TIMEZONE || "America/Argentina/Buenos_Aires";
const CHALLENGE_PATTERNS = [
  /attention required/i,
  /just a moment/i,
  /you have been blocked/i,
  /verify you are human/i,
  /checking your browser/i,
];

chromium.use(StealthPlugin());

function byRole(role: RoleName, name: RegExp): LocatorCandidate {
  return {
    description: `${role}:${name.toString()}`,
    create: (page) => page.getByRole(role, { name }).first(),
  };
}

function byCss(selector: string): LocatorCandidate {
  return {
    description: selector,
    create: (page) => page.locator(selector).first(),
  };
}

const COOKIE_CANDIDATES: readonly LocatorCandidate[] = [
  byRole("button", /^accept all$/i),
  byRole("button", /^accept$/i),
  byRole("button", /^i agree$/i),
  byRole("button", /^got it$/i),
  byCss('button:has-text("Accept All")'),
  byCss('button:has-text("Accept")'),
  byCss('button:has-text("I Agree")'),
  byCss('button:has-text("Got it")'),
];

const INTERSTITIAL_CLOSE_CANDIDATES: readonly LocatorCandidate[] = [
  byCss("#close-modal"),
];

async function ensureArtifactsDir(): Promise<void> {
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });
}

function assertRequiredEnv(): void {
  const missing: string[] = [];
  if (!BASE_URL) missing.push("TRADERIE_URL");
  if (!EMAIL) missing.push("TRADERIE_EMAIL");
  if (!PASSWORD) missing.push("TRADERIE_PASSWORD");

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }
}

async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function findFirstVisible(
  page: Page,
  candidates: readonly LocatorCandidate[],
  options: ClickOptions = {},
): Promise<{ description: string; locator: Locator } | null> {
  const { timeout = 3000 } = options;
  const perCandidateTimeout = Math.max(
    500,
    Math.floor(timeout / Math.max(candidates.length, 1)),
  );

  for (const candidate of candidates) {
    const locator = candidate.create(page);
    const isVisible = await locator
      .waitFor({ state: "visible", timeout: perCandidateTimeout })
      .then(() => true)
      .catch(() => false);

    if (isVisible) {
      return {
        description: candidate.description,
        locator,
      };
    }
  }

  return null;
}

async function clickWithFallback(locator: Locator): Promise<boolean> {
  const clicked = await locator
    .click()
    .then(() => true)
    .catch(() => false);
  if (clicked) {
    return true;
  }

  return await locator
    .click({ force: true })
    .then(() => true)
    .catch(() => false);
}

async function maybeAcceptCookies(page: Page): Promise<boolean> {
  const match = await findFirstVisible(page, COOKIE_CANDIDATES, {
    timeout: 2000,
  });
  if (!match) {
    return false;
  }

  await clickWithFallback(match.locator);
  await pause(500);
  return true;
}

async function maybeDismissInterstitial(
  page: Page,
  options: ClickOptions = {},
): Promise<boolean> {
  const match = await findFirstVisible(page, INTERSTITIAL_CLOSE_CANDIDATES, {
    timeout: options.timeout ?? 3000,
  });
  if (!match) {
    return false;
  }

  const dismissed = await clickWithFallback(match.locator);
  if (!dismissed) {
    return false;
  }

  await match.locator.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  await pause(500);
  console.log(`Dismissed interstitial via ${match.description}.`);
  return true;
}

async function assertNotOnChallengePage(page: Page): Promise<void> {
  const title = await page.title().catch(() => "");
  const bodyText = await page
    .locator("body")
    .innerText()
    .catch(() => "");
  const snapshot = `${title}\n${bodyText}`.slice(0, 5000);

  if (!CHALLENGE_PATTERNS.some((pattern) => pattern.test(snapshot))) {
    return;
  }

  throw new Error(
    "Traderie is presenting a Cloudflare challenge/block page. The stealth browser still did not get through.",
  );
}

async function gotoAndSettle(page: Page, url: string): Promise<void> {
  await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: NAVIGATION_TIMEOUT_MS,
  });
  await maybeAcceptCookies(page);
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await assertNotOnChallengePage(page);
  await maybeDismissInterstitial(page);
}

async function isLoggedIn(page: Page): Promise<boolean> {
  return await page
    .locator("#navbar-profile-link")
    .first()
    .isVisible()
    .catch(() => false);
}

async function login(page: Page): Promise<void> {
  await gotoAndSettle(page, BASE_URL);
  console.log(`Opened Traderie home: ${page.url()}`);

  if (await isLoggedIn(page)) {
    console.log("Already logged in.");
    return;
  }

  await page
    .getByRole("link", { name: /^log in$/i })
    .first()
    .click();
  console.log("Opened login flow.");
  await pause(1200);
  await assertNotOnChallengePage(page);

  const usernameInput = page
    .locator(
      'input[name*="user" i], input[type="email"], input[autocomplete="email"]',
    )
    .first();
  await usernameInput.waitFor({ state: "visible", timeout: 8000 });
  await usernameInput.fill(EMAIL);
  console.log("Filled username.");

  const continueButton = page
    .getByRole("button", { name: /^continue$/i })
    .first();
  await continueButton.waitFor({ state: "visible", timeout: 8000 });
  await continueButton.click();
  console.log("Submitted username step.");

  const passwordPathButton = page
    .getByRole("button", { name: /^log in with password$/i })
    .first();
  await passwordPathButton.waitFor({ state: "visible", timeout: 8000 });
  await passwordPathButton.click();
  console.log("Opened password step.");

  const passwordInput = page
    .locator(
      'input[type="password"], input[name*="password" i], input[autocomplete="current-password"]',
    )
    .first();
  await passwordInput.waitFor({ state: "visible", timeout: 15000 });
  await passwordInput.fill(PASSWORD);
  console.log("Filled password.");

  const loginButton = page.getByRole("button", { name: /^log in$/i }).first();
  await loginButton.waitFor({ state: "visible", timeout: 8000 });
  await loginButton.click();
  console.log("Submitted password step.");
  await page
    .waitForLoadState("networkidle", { timeout: 15000 })
    .catch(() => {});
  await pause(1500);
  await assertNotOnChallengePage(page);
  await maybeDismissInterstitial(page, { timeout: 15000 });

  console.log("Login successful.");
}

function normalizeListingsUrl(rawUrl: string): string {
  const url = new URL(rawUrl, BASE_URL);
  url.hash = "";
  url.search = "";

  if (/\/profile\/[^/]+\/listings\/?$/i.test(url.pathname)) {
    return url.toString();
  }

  const replaced = url.pathname.replace(/(\/profile\/[^/]+).*/i, "$1/listings");
  url.pathname = replaced;
  return url.toString();
}

async function navigateToListings(page: Page): Promise<void> {
  if (PROFILE_URL) {
    const listingsUrl = normalizeListingsUrl(PROFILE_URL);
    console.log(`Opening listings page: ${listingsUrl}`);
    await gotoAndSettle(page, listingsUrl);
    return;
  }

  const profileLink = page.locator("#navbar-profile-link").first();
  await profileLink.waitFor({ state: "visible", timeout: 15000 });
  await profileLink.click();
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await pause(1000);
  await maybeDismissInterstitial(page);
  console.log(`Opened profile page: ${page.url()}`);
}

async function republishAllListings(page: Page): Promise<RepublishStats> {
  const stats: RepublishStats = {
    pagesVisited: 1,
    republished: 0,
  };

  await maybeDismissInterstitial(page);

  while (true) {
    let clickedAnyRelist = false;

    while (true) {
      const relistButton = page
        .getByRole("button", { name: /^(relist|republish)$/i })
        .first();
      const isVisible = await relistButton.isVisible().catch(() => false);
      if (!isVisible) {
        break;
      }

      await relistButton.scrollIntoViewIfNeeded().catch(() => {});
      await relistButton.click().catch(async () => {
        await relistButton.click({ force: true }).catch(() => {});
      });
      stats.republished += 1;
      clickedAnyRelist = true;
      console.log(`Relisted listing ${stats.republished}.`);
      await page
        .waitForLoadState("networkidle", { timeout: 6000 })
        .catch(() => {});
      await pause(1000);
    }

    const loadMoreButton = page
      .getByRole("button", { name: /^load more$/i })
      .first();
    const hasLoadMore = await loadMoreButton.isVisible().catch(() => false);
    if (!hasLoadMore) {
      break;
    }

    await loadMoreButton.scrollIntoViewIfNeeded().catch(() => {});
    await loadMoreButton.click().catch(async () => {
      await loadMoreButton.click({ force: true }).catch(() => {});
    });
    console.log("Loaded more listings.");
    await page
      .waitForLoadState("networkidle", { timeout: 10000 })
      .catch(() => {});
    await pause(1500);

    if (!clickedAnyRelist) {
      const nextRelistVisible = await page
        .getByRole("button", { name: /^(relist|republish)$/i })
        .first()
        .isVisible()
        .catch(() => false);
      if (!nextRelistVisible) {
        break;
      }
    }
  }

  return stats;
}

function isChallengeError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("Cloudflare challenge/block page")
  );
}

async function runRelister(headless: boolean): Promise<RepublishStats> {
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless,
    slowMo: SLOW_MO_MS,
    viewport: { width: 1440, height: 1200 },
    locale: DEFAULT_LOCALE,
    timezoneId: DEFAULT_TIMEZONE,
    colorScheme: "light",
    ignoreHTTPSErrors: true,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  let page: Page | undefined;

  try {
    page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);

    await login(page);
    await navigateToListings(page);
    return await republishAllListings(page);
  } catch (error) {
    if (page) {
      await page
        .screenshot({
          path: path.join(ARTIFACTS_DIR, "last-error.png"),
          fullPage: true,
        })
        .catch(() => {});
    }

    throw error;
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  assertRequiredEnv();
  await ensureArtifactsDir();

  try {
    const stats = await runRelister(HEADLESS);
    console.log(
      `Finished. Republished ${stats.republished} listing(s) across ${stats.pagesVisited} page(s).`,
    );
    return;
  } catch (error) {
    if (HEADLESS && isChallengeError(error)) {
      console.log(
        "Cloudflare blocked the headless session. Retrying in a visible browser on the same profile.",
      );
      const stats = await runRelister(false);
      console.log(
        `Finished. Republished ${stats.republished} listing(s) across ${stats.pagesVisited} page(s).`,
      );
      return;
    }

    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
