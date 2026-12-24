const assert = require("assert");

// Nothing here needs DAM or JOYSOUND. The app under test starts with no
// accounts and an empty queue.
const remoconUrl = () =>
  `http://localhost:${process.env.KARAFRIENDS_REMOCON_PORT}/`;

// Asks the server directly, so a UI that only looks as if it worked fails.
async function askServer(query) {
  const response = await fetch(`${remoconUrl()}graphql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const { data, errors } = await response.json();
  assert.ifError(errors && new Error(JSON.stringify(errors)));
  return data;
}

describe("Remocon", () => {
  // Differs per browser so a second one can't pass on the first one's work.
  let nickname;

  before(() => {
    nickname = `wdio-${browser.capabilities.browserName}`;
  });

  it("gets past the identity screen and renders", async () => {
    await browser.url(remoconUrl());
    await $("button=+ New account").waitForClickable({ timeout: 60 * 1000 });
    await $("button=+ New account").click();
    await $("form input").setValue(nickname);
    await $("button=Start singing").click();

    await $('a[href="#/tuning"]').waitForDisplayed();
    // The avatars and fonts arrive after the first paint.
    await browser.pause(1000);
    await browser.saveScreenshot(
      `remocon-${browser.capabilities.browserName}.png`,
    );
  });

  it("navigates between pages", async () => {
    await $('a[href="#/history"]').click();
    await browser.waitUntil(async () =>
      (await browser.getUrl()).endsWith("#/history"),
    );
    await $('a[href="#/tuning"]').waitForExist({ reverse: true });

    await $('a[href="#/"]').click();
    await $('a[href="#/tuning"]').click();
    await $("button=Queue the warm-up").waitForDisplayed();
  });

  it("queues the vocal warm-up", async () => {
    await $("button=Queue the warm-up").click();

    // The big screen may already have taken it off the queue to play it.
    const item = "{ ... on TuningQueueItem { userIdentity { nickname } } }";
    await browser.waitUntil(
      async () => {
        const { queue, currentSong } = await askServer(
          `{ queue ${item} currentSong ${item} }`,
        );
        return [...queue, currentSong].some(
          (song) => song?.userIdentity?.nickname === nickname,
        );
      },
      {
        timeout: 60 * 1000,
        timeoutMsg: "the warm-up never reached the server",
      },
    );
  });

  it("changes a room setting", async () => {
    const enabled = async () =>
      (await askServer("{ micOutputEnabled }")).micOutputEnabled;
    const before = await enabled();

    await $('button[aria-label="Toggle settings"]').click();
    const toggle = await $(
      '//button[@role="switch"][.//span[text()="Software Echo"]]',
    );
    // The switch shows a default until the server's value has arrived.
    await browser.waitUntil(
      async () =>
        (await toggle.getAttribute("aria-checked")) === String(before),
    );
    // The drawer slides open, and a click during the slide misses.
    await toggle.waitForStable();
    await toggle.waitForClickable();
    await toggle.click();

    await browser.waitUntil(async () => (await enabled()) === !before, {
      timeoutMsg: "the setting never reached the server",
    });
    await browser.waitUntil(
      async () =>
        (await toggle.getAttribute("aria-checked")) === String(!before),
      { timeoutMsg: "the switch never showed the new value" },
    );
  });
});
