import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { get } from "./version-canary-fetch.ts";

const url = "https://raw.githubusercontent.com/GeyserMC/mappings/revision/items.json";
const status = (code: number, headers: Record<string, string> = {}) => () => new Response("", { status: code, headers });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** responses を順に返し、尽きたら 200 を返す。待ち時間は偽の時計で進める。 */
async function getWith(responses: (() => Response)[], target = url) {
  const fetcher = vi.fn(async (_url: string, _init: { headers: Headers }) => responses.shift()?.() ?? new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const result = get(target).then(bytes => bytes.toString("utf8"), (error: Error) => error);
  await vi.runAllTimersAsync();
  return { result: await result, fetcher };
}

/** 本体の受信中に接続が切れる応答 */
const broken = () => new Response(new ReadableStream({ start: controller => controller.error(new TypeError("terminated")) }));

it.each([
  ["HTTP 503", status(503)],
  ["HTTP 429", status(429)],
  ["a connection error", () => { throw new TypeError("fetch failed"); }],
  ["a connection lost in the body", broken],
])("succeeds when a 200 follows %s", async (_name, response) => {
  const { result, fetcher } = await getWith([response]);
  expect(result).toBe("{}");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("gives up after five attempts when 503 persists", async () => {
  const { result, fetcher } = await getWith(Array.from({ length: 10 }, () => status(503)));
  expect(result).toMatchObject({ message: `${url}: HTTP 503` });
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it.each([
  ["404", status(404), `${url}: HTTP 404`],
  ["403 from the rate limit", status(403, { "x-ratelimit-remaining": "0" }), `${url}: HTTP 403 (x-ratelimit-remaining: 0)`],
])("does not retry %s", async (_name, response, message) => {
  const { result, fetcher } = await getWith([response]);
  expect(result).toMatchObject({ message });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("sends the token only to the GitHub API, on every attempt", async () => {
  vi.stubEnv("GITHUB_TOKEN", "secret");
  const authorization = (fetcher: Awaited<ReturnType<typeof getWith>>["fetcher"]) =>
    fetcher.mock.calls.map(([, init]) => init.headers.get("authorization"));
  expect(authorization((await getWith([status(503)], "https://api.github.com/repos/a/b")).fetcher)).toEqual(["Bearer secret", "Bearer secret"]);
  expect(authorization((await getWith([])).fetcher)).toEqual([null]);
});
