import { strict as assert } from "assert";
import { once } from "events";
import { createServer, type AddressInfo } from "net";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { canConnect } from "./canConnect.ts";

test("tells an open port from a closed one", async () => {
  const server = createServer((socket) => socket.destroy()).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  assert.equal(await canConnect("127.0.0.1", port), true);

  server.close();
  await once(server, "close");
  assert.equal(await canConnect("127.0.0.1", port), false);
});

test("resolves false for a host that does not exist", async () => {
  assert.equal(await canConnect("proxy.invalid", 80), false);
});
