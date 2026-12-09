import { hostname } from "node:os";
// Page reads (Operation.page): a page opened in Chrome whose own calls' answers the Contract parses. Chrome itself is
// faked here (deps.pageRead); these tests cover what the Client makes of what Chrome saw, the JSON-lines parsing and
// the proxy setting.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { chromeProxy } from "../src/runtime/chrome-context";
import { defineOperation } from "../src/runtime/operation";
import { jsonDocuments, pageHeaders, type PageSeen } from "../src/runtime/page-read";
import { client, failure, fakeFetch, makeDeps, makeSite, tempHome } from "./helpers";

let home: ReturnType<typeof tempHome>;
beforeEach(() => (home = tempHome()));
afterEach(() => home.cleanup());

const feed = defineOperation({
  name: "GET /feed/:id",
  effect: "read",
  rest: { method: "GET", path: "/feed/:id" },
  page: { collect: { url: "/api/graphql/" }, html: { title: "title" } },
  variables: z.object({ id: z.string() }),
  response: z.object({ html: z.object({ title: z.string() }), answers: z.array(z.object({ n: z.number() })) }),
});

function withPage(seen: PageSeen | ((url: string) => PageSeen), site = makeSite()) {
  const { deps, notes } = makeDeps(fakeFetch(() => new Response("no fetch in a page read", { status: 500 })).fetch, home.dir);
  const urls: string[] = [];
  deps.pageRead = async (url) => {
    urls.push(url);
    return typeof seen === "function" ? seen(url) : seen;
  };
  return { c: client(site, deps), urls, notes };
}

describe("jsonDocuments", () => {
  test("one JSON document, JSON lines, and the anti-hijacking prefixes", () => {
    expect(jsonDocuments('{"a":1}')).toEqual([{ a: 1 }]);
    expect(jsonDocuments('{"a":1}\n{"b":2}\n\n{"c":3}\n')).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
    expect(jsonDocuments('for (;;);{"a":1}')).toEqual([{ a: 1 }]);
    expect(jsonDocuments(")]}'\n[1,2]")).toEqual([[1, 2]]);
    expect(jsonDocuments("")).toEqual([]);
  });

  test("a line that is no JSON makes the answer unreadable", () => {
    expect(jsonDocuments('{"a":1}\n<html>')).toBeUndefined();
  });
});

describe("pageHeaders", () => {
  test("several Set-Cookie lines, as a page that sets more than one cookie sends them, do not fail", () => {
    const h = pageHeaders([
      { name: "set-cookie", value: "a=1; Path=/" },
      { name: "set-cookie", value: "b=2; Path=/" },
      { name: "cf-mitigated", value: "challenge" },
      { name: "x-bad", value: "line\nbreak" },
    ]);
    expect(h.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(h.get("cf-mitigated")).toBe("challenge");
    expect(h.has("x-bad")).toBe(false);
  });
});

describe("a page read in the Client", () => {
  test("opens the GET rest builds, and parses the page's picks and every collected document", async () => {
    const { c, urls } = withPage({ status: 200, html: "<title>Group</title>", answers: [{ url: "x", status: 200, text: '{"n":1}\n{"n":2}' }, { url: "y", status: 200, text: '{"n":3}' }] });
    expect(await c.call(feed, { id: "abc" })).toEqual({ html: { title: "Group" }, answers: [{ n: 1 }, { n: 2 }, { n: 3 }] });
    expect(urls).toEqual(["https://shop.example.test/feed/abc"]);
  });

  test("steps get the call's variables, so a read can decide how far to go", async () => {
    const got: unknown[] = [];
    const op = defineOperation({ ...feed, page: { ...feed.page!, steps: async (_page, _collected, variables) => void got.push(variables) } });
    const { deps } = makeDeps(fakeFetch(() => new Response("no fetch in a page read", { status: 500 })).fetch, home.dir);
    deps.pageRead = async (_url, contract) => {
      await contract.steps?.({} as never, () => 0);
      return { status: 200, html: "<title>Group</title>", answers: [] };
    };
    await client(makeSite(), deps).call(op, { id: "abc" });
    expect(got).toEqual([{ id: "abc" }]);
  });

  test("a collected answer that is no JSON is Drift", async () => {
    const { c } = withPage({ status: 200, html: "<title>Group</title>", answers: [{ url: "x", status: 200, text: "<html>busy</html>" }] });
    const f = await failure(c.call(feed, { id: "abc" }));
    expect(f.kind).toBe("drift");
    expect(f.fingerprint).toContain(":zod:answers:not_json");
  });

  test("an answer that failed (a 5xx error page) carries nothing to read: it is skipped, not Drift", async () => {
    const { c } = withPage({
      status: 200,
      html: "<title>Group</title>",
      answers: [
        { url: "x", status: 200, text: '{"n":1}' },
        { url: "y", status: 502, text: "<html>Sorry, something went wrong</html>" },
      ],
    });
    expect(await c.call(feed, { id: "abc" })).toEqual({ html: { title: "Group" }, answers: [{ n: 1 }] });
  });

  test("a changed answer is zod Drift, a moved page element html Drift", async () => {
    const changed = withPage({ status: 200, html: "<title>Group</title>", answers: [{ url: "x", status: 200, text: '{"n":"one"}' }] });
    expect((await failure(changed.c.call(feed, { id: "abc" }))).fingerprint).toContain(":zod:answers[].n:");
    const moved = withPage({ status: 200, html: "<p>no title</p>", answers: [] });
    expect((await failure(moved.c.call(feed, { id: "abc" }))).kind).toBe("drift");
  });

  test("the sign-in wall is a block, not Drift", async () => {
    const { c } = withPage({ blocked: "sign-in-wall" }, makeSite({ signInWall: { paths: ["/login"] } }));
    const f = await failure(c.call(feed, { id: "abc" }));
    expect(f.kind).toBe("network");
    expect(f.details.blocked).toBe("sign-in-wall");
  });

  test("a page whose address site.never forbids is never opened", async () => {
    const { c, urls } = withPage({ status: 200, html: "", answers: [] }, makeSite({ never: [{ path: "/feed/*", why: "Never the feed" }] }));
    await expect(c.call(feed, { id: "abc" })).rejects.toThrow(/site.never forbids/);
    expect(urls).toEqual([]);
  });
});

describe("chromeProxy (SITE_CLI_PROXY)", () => {
  test("unset is no proxy", () => {
    expect(chromeProxy({})).toBeUndefined();
    expect(chromeProxy({ SITE_CLI_PROXY: " " })).toBeUndefined();
  });

  test("picks one of the list, with its credentials apart from the server", () => {
    const env = { SITE_CLI_PROXY: "http://u%40x:p%3Aw@one.example:8000, socks5://two.example:1080" };
    expect(chromeProxy(env, () => 0)).toEqual({ server: "http://one.example:8000", username: "u@x", password: "p:w" });
    expect(chromeProxy(env, () => 0.99)).toEqual({ server: "socks5://two.example:1080" });
    expect(chromeProxy({ SITE_CLI_PROXY: "three.example:3128" })).toEqual({ server: "http://three.example:3128" });
  });

  test("an entry that is no URL is an input failure that does not echo it", () => {
    expect(() => chromeProxy({ SITE_CLI_PROXY: "http://secret@:bad" })).toThrow(/SITE_CLI_PROXY holds an entry that is no proxy URL/);
  });
});

describe("startProxyRelay", () => {
  test("passes a CONNECT on to the proxy with its sign-in added, and the tunnel's bytes both ways", async () => {
    const net = await import("node:net");
    const { startProxyRelay, relayedBytes } = await import("../src/runtime/proxy-relay");
    const before = relayedBytes();
    const heads: string[] = [];
    const upstream = net.createServer((s) => {
      let buf = "";
      s.on("data", (d) => {
        buf += d.toString("latin1");
        const end = buf.indexOf("\r\n\r\n");
        if (end >= 0 && heads.length === 0) {
          heads.push(buf.slice(0, end));
          s.write("HTTP/1.1 200 Connection established\r\n\r\n");
          s.on("data", (more) => s.write(`echo:${more}`));
          const rest = buf.slice(end + 4);
          if (rest) s.write(`echo:${rest}`);
        }
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const port = (upstream.address() as { port: number }).port;
    const relay = await startProxyRelay({ server: `http://127.0.0.1:${port}`, username: "u@x", password: "p:w" });
    const reply = await new Promise<string>((resolve) => {
      const c = net.connect(Number(new URL(relay.server).port), "127.0.0.1", () => c.write("CONNECT site.test:443 HTTP/1.1\r\nHost: site.test:443\r\nProxy-Authorization: Basic old\r\n\r\nhello"));
      let got = "";
      c.on("data", (d) => {
        got += d;
        if (got.includes("echo:hello")) {
          c.destroy();
          resolve(got);
        }
      });
    });
    relay.close();
    upstream.close();
    expect(reply).toContain("200 Connection established");
    // Chrome's CONNECT and "hello" out, the established line and the echo back.
    const sent = "CONNECT site.test:443 HTTP/1.1\r\nHost: site.test:443\r\nProxy-Authorization: Basic old\r\n\r\nhello";
    expect(relayedBytes() - before).toBe(sent.length + reply.length);
    const lines = heads[0]!.split("\r\n");
    expect(lines[0]).toBe("CONNECT site.test:443 HTTP/1.1");
    expect(lines.filter((l) => /^proxy-authorization:/i.test(l))).toEqual([`Proxy-Authorization: Basic ${Buffer.from("u@x:p:w").toString("base64")}`]);
  });
});

describe("page-read options", () => {
  test("block names resource types and URL patterns", async () => {
    const { blocks } = await import("../src/runtime/page-read");
    const contract = { collect: { url: "/x" }, block: ["image" as const, /^https:\/\/cdn\.test\//] };
    const r = (type: string, url: string) => ({ resourceType: () => type, url: () => url });
    expect(blocks(contract, r("image", "https://site.test/a.png"))).toBe(true);
    expect(blocks(contract, r("xhr", "https://cdn.test/photo"))).toBe(true);
    expect(blocks(contract, r("script", "https://site.test/app.js"))).toBe(false);
  });

  test("cache slots: one per process, a slot whose process is gone is taken over, none when all are held", async () => {
    const { takeSlot } = await import("../src/runtime/page-read");
    const base = `${home.dir}/page-cache`;
    const alive = (pid: number) => pid === process.pid;
    const a = takeSlot(base, 2, alive)!;
    const b = takeSlot(base, 2, alive)!;
    expect([a.dir, b.dir]).toEqual([`${base}/0`, `${base}/1`]);
    expect(takeSlot(base, 2, alive)).toBeUndefined();
    a.release();
    expect(takeSlot(base, 2, alive)!.dir).toBe(`${base}/0`);
    await Bun.write(`${base}/1.lock`, `${hostname()} 999999`);
    expect(takeSlot(base, 2, alive)!.dir).toBe(`${base}/1`);
  });

  test("a cache slot locked on another host is taken over, even when its process number is alive here", async () => {
    const { takeSlot } = await import("../src/runtime/page-read");
    const base = `${home.dir}/page-cache-host`;
    await Bun.write(`${base}/0.lock`, `old-container ${process.pid}`);
    expect(takeSlot(base, 1, (pid) => pid === process.pid)!.dir).toBe(`${base}/0`);
  });
});
