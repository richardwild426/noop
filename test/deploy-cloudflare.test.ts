import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { adoptedWorker } from "../src/setup";

const root = join(import.meta.dir, "..");
const template = join(root, "deploy", "cloudflare");
const cli = Bun.TOML.parse(readFileSync(join(root, "cloud", "wrangler.toml"), "utf8")) as any;
// full-line // comments only: values such as "/*.wasm" contain comment-like characters
const jsonc = readFileSync(join(template, "wrangler.jsonc"), "utf8");
const button = JSON.parse(jsonc.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"));

test("the Deploy to Cloudflare template deploys the same Worker as `noop cloud deploy`", () => {
  expect(button.name).toBe(cli.name);
  expect(button.main).toBe(`noop/cloud/${cli.main}`);
  expect(button.compatibility_date).toBe(cli.compatibility_date);
  expect(button.workers_dev).toBe(cli.workers_dev);
  const { directory, ...assets } = button.assets;
  const { directory: cliDirectory, ...cliAssets } = cli.assets;
  expect(cliDirectory).toBe("../app/dist/web/noop");
  expect(directory).toBe("noop/app/dist/web/noop");
  expect(assets).toEqual(cliAssets);
  expect(button.durable_objects).toEqual(cli.durable_objects);
  expect(button.migrations).toEqual(cli.migrations);
  expect(button.send_email).toEqual(cli.send_email);
});

test("the repository root deploys the same release assets and bindings as the standalone template", () => {
  const config = Bun.TOML.parse(readFileSync(join(root, "wrangler.toml"), "utf8")) as any;
  expect(config).toEqual({
    ...button,
    main: "deploy/cloudflare/worker.mjs",
    assets: { ...button.assets, directory: `deploy/cloudflare/${button.assets.directory}` },
  });
  expect(readFileSync(join(root, config.main), "utf8")).toContain(`from "./${button.main}"`);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const standalone = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
  expect(pkg.cloudflare).toEqual(standalone.cloudflare);
  expect(readFileSync(join(root, ".dev.vars.example"), "utf8")).toBe(readFileSync(join(template, ".dev.vars.example"), "utf8"));
});

test("the one-click form asks for the machine token, recipient and sender without preset values", () => {
  const vars = readFileSync(join(template, ".dev.vars.example"), "utf8");
  const fields = ["HUB_TOKEN", "HUB_OWNER_EMAIL", "HUB_MAIL_FROM"];
  expect(vars.trim().split(/\r?\n/).sort()).toEqual(fields.map((field) => field + "=").sort());
  const pkg = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
  expect(pkg.scripts.build).toBe("node build.mjs");
  expect(Object.keys(pkg.cloudflare.bindings).sort()).toEqual([...fields].sort());
  for (const field of fields) expect(pkg.cloudflare.bindings[field].description.trim().length).toBeGreaterThan(0);
});

test("both README deploy buttons send the public repository root to the clone form", () => {
  const buttonUrl = "https://deploy.workers.cloudflare.com/?url=https://github.com/richardwild426/noop";
  for (const file of ["README.md", "deploy/cloudflare/README.md"]) {
    const readme = readFileSync(join(root, file), "utf8");
    expect(readme).toContain(`[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](${buttonUrl})`);
  }
});

test("a primary adopts a button-deployed Worker by its address and token", () => {
  expect(adoptedWorker("https://noop.alice.workers.dev/", " t0ken ")).toEqual({ cloud: { url: "https://noop.alice.workers.dev", name: "noop" }, token: "t0ken" });
  expect(adoptedWorker("https://my-team.alice.workers.dev", "t")?.cloud.name).toBe("my-team");
  expect(adoptedWorker("https://noop.example.com", "t")?.cloud).toEqual({ url: "https://noop.example.com", name: "noop" });
  expect(adoptedWorker("https://noop.alice.workers.dev", "")).toBeNull();
  expect(adoptedWorker("https://noop.alice.workers.dev")).toBeNull();
  expect(adoptedWorker("noop.alice.workers.dev", "t")).toBeNull();
});
