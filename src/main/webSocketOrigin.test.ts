import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { isAllowedWebSocketOrigin } from "./webSocketOrigin.ts";

test("lets in the TV and phones, however they reach the server", () => {
  for (const [origin, ...hosts] of [
    [undefined, "192.168.1.5:8080"],
    ["file://", "localhost:8080"],
    ["http://localhost:3000", "localhost:8080"],
    ["http://192.168.1.5:8080", "192.168.1.5:8080"],
    ["http://studio.local:8080", "Studio.local:8080"],
    ["http://[fd00::5]:8080", "[fd00::5]:8080"],
    ["https://sing.example.com", "sing.example.com"],
    ["https://sing.example.com", "localhost:8080", "sing.example.com, proxy"],
  ]) {
    assert.ok(isAllowedWebSocketOrigin(origin, hosts), `${origin} ${hosts}`);
  }
});

test("turns away other sites", () => {
  for (const origin of [
    "https://evil.example",
    "http://192.168.1.50:8080",
    "https://192.168.1.5.evil.example",
    "null",
    "garbage",
  ]) {
    assert.equal(
      isAllowedWebSocketOrigin(origin, ["192.168.1.5:8080", undefined]),
      false,
      origin,
    );
  }
});
