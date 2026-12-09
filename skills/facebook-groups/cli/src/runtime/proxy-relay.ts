// A local relay for a proxy that wants a sign-in (SITE_CLI_PROXY with user:password). Chrome is given the relay, on
// 127.0.0.1 with no sign-in, and the relay passes each connection on to the proxy with Proxy-Authorization added.
// Without it Playwright answers the proxy's 407 by intercepting Chrome's requests, which turns Chrome's HTTP cache off
// (and with it a page read's `cache`), and Chrome would hold the password. HTTPS (CONNECT) is what sites use; a plain
// http request gets the header on the first request of its connection.
import net from "node:net";

export type Relay = { server: string; close(): void };

let relayed = 0;

/** The bytes every relay of this process has passed to and from the proxy, both ways: what the proxy bills. */
export function relayedBytes(): number {
  return relayed;
}

/** Starts a relay to `upstream` (`http://host:port`) that signs in as `username`/`password`. */
export function startProxyRelay(upstream: { server: string; username: string; password?: string }): Promise<Relay> {
  const u = new URL(upstream.server);
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const auth = `Proxy-Authorization: Basic ${Buffer.from(`${upstream.username}:${upstream.password ?? ""}`).toString("base64")}`;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > 64 * 1024) client.destroy(); // no request head that long
        return;
      }
      client.off("data", onData);
      client.pause();
      relayed += head.length;
      const lines = head.subarray(0, end).toString("latin1").split("\r\n").filter((l) => !/^proxy-authorization:/i.test(l));
      lines.splice(1, 0, auth);
      const up = net.connect(port, u.hostname, () => {
        up.write(`${lines.join("\r\n")}\r\n\r\n`);
        up.write(head.subarray(end + 4));
        client.on("data", (d: Buffer) => (relayed += d.length));
        up.on("data", (d: Buffer) => (relayed += d.length));
        client.pipe(up);
        up.pipe(client);
        client.resume();
      });
      sockets.add(up);
      up.on("close", () => sockets.delete(up));
      up.on("error", () => client.destroy());
      client.on("close", () => up.destroy());
    };
    client.on("data", onData);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port: local } = server.address() as net.AddressInfo;
      resolve({
        server: `http://127.0.0.1:${local}`,
        close: () => {
          server.close();
          for (const s of sockets) s.destroy();
        },
      });
    });
  });
}
