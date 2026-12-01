import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cloudModelProbe, initProbeSchema, pendingModelProbe } from "../cloud/src/model-probes";
import { type ModelServiceManifest } from "../cloud/src/model-services";

test("only the selected host may take a probe, once; the owner receives a redacted result", async () => {
  const db = new Database(":memory:");
  const sql = {
    exec(q: string, ...args: any[]) {
      if (q.includes(";")) {
        db.exec(q);
        return { toArray: () => [] };
      }
      const rows = db.query(q).all(...args);
      return { toArray: () => rows };
    },
  };
  try {
    initProbeSchema(sql);
    const catalog: ModelServiceManifest = {
      services: [
        { id: "lab", revision: 1, name: "Test", model: "custom", protocol: "responses", baseUrl: "https://example.com/v1" },
      ],
      bindings: {},
    };
    const hosts = [
      { host: "mac", caps: ["byok-v1"], primary: false },
      { host: "old", caps: [], primary: false },
    ];
    const results: unknown[] = [];
    const request = (path: string, method: string, machine: boolean, body?: unknown, host = "mac") =>
      cloudModelProbe(
        sql,
        new Request("http://hub" + path, { method, headers: { "x-noop-host": host }, body: JSON.stringify(body) }),
        path,
        machine,
        () => catalog,
        () => hosts,
        () => {
          throw new Error("secondary should use its normal pull");
        },
        (r) => results.push(r),
      );
    const start = "/api/model-services/test",
      data = { id: "lab", host: "mac", revision: 1 };
    expect((await request(start, "POST", true, data)).status).toBe(403);
    expect((await request(start, "POST", false, { ...data, host: "missing" })).status).toBe(409);
    expect((await request(start, "POST", false, { ...data, host: "old" })).status).toBe(409);
    const { testId } = (await (await request(start, "POST", false, data)).json()) as { testId: string };
    expect(pendingModelProbe(sql, "mac")).toBe(testId);
    expect((await request(start, "POST", false, data)).status).toBe(409);
    const control = "/api/host/model-tests/" + testId,
      status = start + "/" + testId;
    expect((await request(control, "POST", false)).status).toBe(403);
    expect((await request(control, "POST", true, undefined, "wrong")).status).toBe(409);
    expect(await (await request(control, "POST", true)).json()).toEqual({ id: "lab", revision: 1 });
    expect((await request(control, "POST", true)).status).toBe(409);
    expect(pendingModelProbe(sql, "mac")).toBeUndefined();
    expect((await request(status, "GET", true)).status).toBe(403);
    expect(
      (await request(control, "PUT", true, { state: "error", ms: 15, error: "sensitive upstream response" })).status,
    ).toBe(200);
    const result = { state: "error", host: "mac", model: "custom", ms: 15, error: "Model service unavailable" };
    expect(await (await request(status, "GET", false)).json()).toEqual(result);
    expect(results).toEqual([{ ...result, testId }]);
  } finally {
    db.close();
  }
});
