// A page read (Operation.page): opens a page of the site in Chrome as a visitor would see it, lets `steps` drive it, and
// keeps the answers the page's own scripts got from the requests `collect` names. For data that only the page's own
// calls carry, sent with tokens or ids the CLI cannot make. The page may send GETs and the collected requests; every
// other request that is no GET is aborted, so it cannot write, and site.never is enforced on every request and hop.
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page, Request, Response } from "playwright-core";
import { blockSignal, SIGN_IN_WALL } from "./bot-wall";
import { closeContext, launchInMemory, launchWithDiskCache, onSignInWall, runsHeadless, type Refuse } from "./chrome-context";
import { parsedBody } from "./decode-body";
import { relayedBytes } from "./proxy-relay";
import { Failure } from "./envelope";
import { forbiddenRequest, neverRuleLabel } from "./never";
import type { PageContract } from "./operation";
import { stateDir } from "./session";
import { tokenMatches, type Env, type NeverRule, type Site } from "./site";

/** How long the page has to load. */
export const PAGE_READ_LOAD_MS = 30_000;
/** How long `steps` may drive the page before the read goes on with what it has. */
export const PAGE_READ_STEPS_MS = 90_000;

/** One collected answer, as the page got it. */
export type PageAnswer = { url: string; status: number; text: string };

/**
 * What a page read saw: the page's own answer and the collected ones; the bot protection (or SIGN_IN_WALL) that answered
 * instead; or the site.never rule the page itself broke (its own address, aborted, never loaded).
 */
export type PageSeen = { status: number; html: string; answers: PageAnswer[] } | { blocked: string } | { never: NeverRule };

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

export function collects(contract: PageContract, r: Pick<Request, "url" | "headers">): boolean {
  if (!tokenMatches(contract.collect.url, r.url())) return false;
  const header = contract.collect.header;
  if (!header) return true;
  const value = r.headers()[header.name.toLowerCase()];
  return value !== undefined && tokenMatches(header.value, value);
}

type Paused = { requestId: string; resourceType: string; request: { url: string; method: string; headers: Record<string, string>; postData?: string } };

/**
 * Decides every request of the page, each redirect hop included, over CDP's Fetch domain: `block`'s kinds and URLs, a
 * write that is no collected request, and what site.never forbids are failed; the rest go on. Not Playwright's route,
 * which turns Chrome's HTTP cache off (and with it `contract.cache`).
 */
async function guardPage(context: BrowserContext, page: Page, contract: PageContract, refuse: Refuse): Promise<void> {
  const cdp = await context.newCDPSession(page);
  cdp.on("Fetch.requestPaused", (e: Paused) => {
    const { method, url, postData } = e.request;
    const headers = Object.fromEntries(Object.entries(e.request.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const r = { url: () => url, headers: () => headers, resourceType: () => e.resourceType.toLowerCase() };
    const fail =
      blocks(contract, r) ||
      // A write the page sends is failed first, quietly: the page read never writes, whatever site.never says.
      (!READS.has(method) && !collects(contract, r)) ||
      refuse({ method, url, body: postData });
    const send = fail ? cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }) : cdp.send("Fetch.continueRequest", { requestId: e.requestId });
    void send.catch(() => {});
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
}

/**
 * Opens `url` in Chrome kept in memory (headless unless site.browserWindow), runs `contract.steps` for at most
 * PAGE_READ_STEPS_MS, and returns what it saw. A request site.never forbids is aborted and named once on `note`; when
 * it is the page itself, the read is `never`. With no Chrome, chromeMissing's Failure; a page that does not load,
 * network. A bot wall's answer, or a page that ended on site.signInWall, is `blocked`.
 */
export async function pageRead(site: Site, env: Env, url: string, contract: PageContract, note: (message: string) => void): Promise<PageSeen> {
  const before = relayedBytes();
  const { context, done } = await openChrome(site, env, contract);
  const named = new Set<string>();
  let ownRule: NeverRule | undefined;
  const refuse: Refuse = (req) => {
    const rule = forbiddenRequest(site, req);
    if (!rule) return false;
    if (new URL(req.url).href === new URL(url).href) ownRule ??= rule;
    const label = neverRuleLabel(rule);
    if (!named.has(label)) note(`the page sent a request site.never forbids (${label}); it was aborted`);
    named.add(label);
    return true;
  };
  const kept: Promise<PageAnswer | null>[] = [];
  try {
    const page = await context.newPage();
    context.on("page", (other) => void other.close().catch(() => {})); // only the read's own page loads anything
    await guardPage(context, page, contract, refuse);
    page.on("response", (r: Response) => {
      if (r.request().isNavigationRequest() || !collects(contract, r.request())) return;
      kept.push(r.text().then((text) => ({ url: r.url(), status: r.status(), text }), () => null));
    });
    const doc = await page.goto(url, { waitUntil: "domcontentloaded", timeout: PAGE_READ_LOAD_MS }).catch((e: Error) => e);
    if (ownRule) return { never: ownRule };
    if (doc instanceof Error) throw new Failure("network", `Chrome could not load ${url} (${String(doc.message).split("\n")[0]}).`);
    const html = (await doc?.text().catch(() => "")) ?? "";
    const blocked = doc ? blockSignal(doc.status(), pageHeaders(await doc.headersArray()), parsedBody(html)) : undefined;
    if (blocked) return { blocked };
    if (await onSignInWall(site, page, url)) return { blocked: SIGN_IN_WALL };
    if (contract.steps) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const steps = contract.steps(page, () => kept.length).catch(() => {}); // a step that fails ends the driving, not the read
      await Promise.race([steps, new Promise<void>((resolve) => (timer = setTimeout(resolve, PAGE_READ_STEPS_MS)))]);
      clearTimeout(timer);
    }
    const answers = (await Promise.all(kept)).filter((a): a is PageAnswer => a !== null);
    note(`the page got ${answers.length} answer${answers.length === 1 ? "" : "s"} to collect`);
    return { status: doc?.status() ?? 200, html, answers };
  } finally {
    await done();
    const bytes = relayedBytes() - before;
    if (bytes > 0) note(`proxy traffic: ${Math.round(bytes / 1000)} KB`);
  }
}

/** Whether `contract.block` names this request: by its resource type, or a RegExp of its URL. */
export function blocks(contract: PageContract, r: Pick<Request, "resourceType" | "url">): boolean {
  return (contract.block ?? []).some((b) => (b instanceof RegExp ? b.test(r.url()) : b === r.resourceType()));
}

/** How many page reads may each keep a disk cache at once (boligher reads four groups side by side). */
const CACHE_SLOTS = 4;

/**
 * Chrome for a page read: in memory, or with `contract.cache` on a fresh profile with a disk cache kept in the state
 * dir (page-cache/<slot>). A slot is held by a lock file naming the process; one whose process is gone is taken over.
 * When every slot is held, the read goes without a cache. `done` closes Chrome and gives the slot back.
 */
async function openChrome(site: Site, env: Env, contract: PageContract): Promise<{ context: BrowserContext; done(): Promise<void> }> {
  const headless = runsHeadless(site, env);
  const slot = contract.cache ? takeSlot(join(stateDir(site, env), "page-cache")) : undefined;
  if (!slot) {
    const context = await launchInMemory(site, headless, env, undefined, { blockServiceWorkers: true });
    return { context, done: () => closeContext(context) };
  }
  const profile = mkdtempSync(join(tmpdir(), "site-cli-page-"));
  const cleanup = () => {
    rmSync(profile, { recursive: true, force: true });
    slot.release();
  };
  try {
    const context = await launchWithDiskCache(site, headless, env, profile, slot.dir, { blockServiceWorkers: true });
    return {
      context,
      done: async () => {
        await closeContext(context);
        cleanup();
      },
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/**
 * The first free cache slot under `base`, locked for this process; undefined when all are held. The lock names the
 * host as well as the process: a container numbers its processes from 1 each start, so a lock left by a container that
 * was stopped mid-read names a process number that can be alive again in the next one, and would hold the slot forever.
 */
export function takeSlot(base: string, slots = CACHE_SLOTS, alive: (pid: number) => boolean = processAlive): { dir: string; release(): void } | undefined {
  mkdirSync(base, { recursive: true });
  for (let i = 0; i < slots; i++) {
    const lock = join(base, `${i}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(lock, "wx");
        writeSync(fd, `${hostname()} ${process.pid}`);
        closeSync(fd);
        return { dir: join(base, String(i)), release: () => rmSync(lock, { force: true }) };
      } catch {
        const [host, pid] = readFileSafe(lock).split(" ");
        if (host === hostname() && Number(pid) > 0 && alive(Number(pid))) break; // held: try the next slot
        try {
          unlinkSync(lock); // left by a process that is gone
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

function readFileSafe(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A page answer's headers as fetch's Headers. Each header line is appended on its own: Playwright's allHeaders() joins
 * several Set-Cookie lines with a newline, which Headers refuses (a page that sets more than one cookie). A line
 * Headers still refuses is left out: these headers only tell a bot wall's answer.
 */
export function pageHeaders(lines: { name: string; value: string }[]): Headers {
  const out = new Headers();
  for (const { name, value } of lines) {
    try {
      out.append(name, value);
    } catch {
      // a value fetch cannot hold
    }
  }
  return out;
}

/** Anti-hijacking prefixes some sites put before JSON (Meta's `for (;;);`, Google's `)]}'`). */
const JSON_PREFIX = /^\s*(?:for\s*\(;;\);|\)\]\}'\s*,?)/;

/**
 * The JSON documents in an answer: the whole text as one document, else one per non-empty line (a streamed GraphQL
 * result, JSON lines). Undefined when some line is no JSON: the answer is not what the Contract expects.
 */
export function jsonDocuments(text: string): unknown[] | undefined {
  const body = text.replace(JSON_PREFIX, "").trim();
  if (body === "") return [];
  try {
    return [JSON.parse(body)];
  } catch {
    // several documents, one per line
  }
  const docs: unknown[] = [];
  for (const line of body.split("\n")) {
    const l = line.replace(JSON_PREFIX, "").trim();
    if (l === "") continue;
    try {
      docs.push(JSON.parse(l));
    } catch {
      return undefined;
    }
  }
  return docs;
}
