import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AineClient,
  AtlasClient,
  buildAineDeepLinks,
  buildAtlasDeepLinks,
  buildCompleteness,
  buildFocusUrl,
  buildServiceArchitectureUrl,
  classifyModuleLayer,
  extractResourceBindings,
  loadAineConfig,
  mapIrisToAineFacts,
  normalizeAineTypeKind,
  normalizeRedisKeyPrefix,
  resolveServiceTargets,
  selectPrimaryRun,
  validateAineFacts,
  type IrisFacts,
} from "./index.ts";
import { main as cliMain } from "./cli/index.ts";

function sampleRawFacts(): IrisFacts {
  return {
    schemaVersion: "1.3.0",
    analyzer: { name: "iris-go", version: "0.4.1", language: "go", semantic: true },
    files: [
      { path: "internal/api/handler.go", loc: 120, lines: 150, module: "internal/api" },
      { path: "internal/orders/order.go", loc: 200, lines: 240, module: "internal/orders" },
      { path: "internal/kafka/producer.go", loc: 90, lines: 110, module: "internal/kafka" },
    ],
    modules: [
      { id: "internal/kafka", name: "kafka", files: ["internal/kafka/producer.go"], loc: 90, metrics: { ca: 1, ce: 0 } },
      { id: "internal/api", name: "api", files: ["internal/api/handler.go"], loc: 120, metrics: { ca: 0, ce: 2 } },
      { id: "internal/orders", name: "orders", files: ["internal/orders/order.go"], loc: 200, metrics: { ca: 2, ce: 0 } },
    ],
    types: [
      { id: "internal/orders.Order", name: "Order", module: "internal/orders", kind: "struct", isAbstract: false, location: { file: "internal/orders/order.go", startLine: 10, endLine: 25 } },
      { id: "internal/orders.Repo", name: "Repo", module: "internal/orders", kind: "trait", isAbstract: true, location: { file: "internal/orders/order.go", startLine: 30, endLine: 40 } },
      { id: "internal/orders.Status", name: "Status", module: "internal/orders", kind: "enum", isAbstract: false, location: { file: "internal/orders/order.go", startLine: 42, endLine: 48 } },
    ],
    functions: [
      { id: "internal/kafka.PublishOrderCreated", name: "PublishOrderCreated", module: "internal/kafka", location: { file: "internal/kafka/producer.go", startLine: 1, endLine: 15 } },
    ],
    dependencies: [
      { from: "internal/api", to: "internal/orders", kind: "import", phase: "runtime" },
      { from: "internal/api", to: "internal/orders", kind: "import", phase: "runtime" }, // duplicate
      { from: "internal/api", to: "net/http", kind: "import", phase: "runtime", external: true, stdlib: true },
      { from: "internal/orders", to: "internal/kafka", kind: "call", phase: "runtime" },
      { from: "internal/orders.Order", to: "internal/orders.Status", kind: "type-ref", phase: "runtime" },
    ],
  };
}

describe("transform/layers", () => {
  it("classifies modules by explicit rules, tokens, and conservative topology", () => {
    const raw = sampleRawFacts();
    assert.equal(classifyModuleLayer(raw.modules[0]), "infrastructure"); // internal/kafka
    assert.equal(classifyModuleLayer(raw.modules[1]), "api"); // internal/api
    assert.equal(classifyModuleLayer(raw.modules[2]), "domain"); // topology: ca=2, ce=0
    assert.equal(
      classifyModuleLayer(raw.modules[2], { "internal/orders*": "application" }),
      "application",
    );
  });
});

describe("transform/mapper & schema validation", () => {
  it("maps Iris 1.3.0 facts to deterministic, valid AINE 1.0.0 facts", () => {
    const raw = sampleRawFacts();
    const facts = mapIrisToAineFacts(raw, {
      includeTypes: true,
      explicitBindings: [
        { resourceName: "Order 1", moduleId: "internal/kafka", operation: "publish" },
      ],
    });

    assert.equal(validateAineFacts(facts), undefined);
    assert.equal(facts.schemaVersion, "1.0.0");
    assert.equal(facts.language, "go");
    assert.deepEqual(
      facts.modules.map((m) => m.id),
      ["internal/api", "internal/kafka", "internal/orders"],
    );
    assert.equal(facts.modules[0].files, 1);
    assert.equal(facts.edges?.length, 2); // deduplicated and stdlib excluded
    assert.equal(facts.types?.length, 3);
    assert.equal(facts.types?.find((t) => t.name === "Repo")?.kind, "interface");
    assert.equal(facts.types?.find((t) => t.name === "Status")?.kind, "type");
    assert.equal(facts.typeEdges?.length, 1);
    assert.equal(facts.resourceBindings?.length, 1);
  });

  it("omits types and typeEdges when includeTypes is false", () => {
    const facts = mapIrisToAineFacts(sampleRawFacts(), { includeTypes: false });
    assert.equal(validateAineFacts(facts), undefined);
    assert.equal(facts.types, undefined);
    assert.equal(facts.typeEdges, undefined);
  });

  it("normalizes open-set type kinds to iris-facts 1.0.0 enum", () => {
    assert.equal(normalizeAineTypeKind("struct"), "struct");
    assert.equal(normalizeAineTypeKind("protocol"), "interface");
    assert.equal(normalizeAineTypeKind("function"), "func");
    assert.equal(normalizeAineTypeKind("delegate"), "type");
  });
});

describe("transform/resourceBindings", () => {
  it("normalizes Redis key prefixes identically to All In Eye (AINE)", () => {
    assert.equal(normalizeRedisKeyPrefix("user:550e8400-e29b-41d4-a716-446655440000:profile"), "user:*");
    assert.equal(normalizeRedisKeyPrefix("session:12345"), "session:*");
    assert.equal(normalizeRedisKeyPrefix("a-service-cache:orders"), "a-service-cache:orders");
  });

  it("scans module source files for Kafka, SQL, and Redis bindings with enclosing symbol", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-sdk-bind-"));
    try {
      const producerDir = path.join(tmpDir, "internal", "kafka");
      fs.mkdirSync(producerDir, { recursive: true });
      fs.writeFileSync(
        path.join(producerDir, "producer.go"),
        [
          "package kafka",
          "func PublishOrderCreated() {",
          '  bus.Publish(ctx, "orders.created", payload)',
          '  db.Exec("INSERT INTO transaction_outbox (id) VALUES ($1)", id)',
          '  rdb.Set(ctx, "user:42:cart", data, ttl)',
          "}",
        ].join("\n"),
      );

      const bindings = extractResourceBindings(sampleRawFacts(), {
        root: tmpDir,
        scanSourceFiles: true,
      });

      const names = bindings.map((b) => b.resourceName);
      assert.ok(names.includes("orders.created"), `expected orders.created in ${names.join(", ")}`);
      assert.ok(names.includes("transaction_outbox"), `expected transaction_outbox in ${names.join(", ")}`);
      assert.ok(names.includes("user:*"), `expected user:* in ${names.join(", ")}`);

      const kafkaBinding = bindings.find((b) => b.resourceName === "orders.created");
      assert.equal(kafkaBinding?.moduleId, "internal/kafka");
      assert.equal(kafkaBinding?.filePath, "internal/kafka/producer.go:3");
      assert.equal(kafkaBinding?.symbol, "PublishOrderCreated");
      assert.equal(kafkaBinding?.operation, "publish");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("domain/config & adapter selection", () => {
  it("expands monorepo services[] config into targets", () => {
    const targets = resolveServiceTargets(
      {
        layerRules: { "shared/*": "domain" },
        services: [
          { id: "svc:orders", root: "services/orders", language: "go" },
          { id: "svc:billing", root: "services/billing", includeTypes: false },
        ],
      },
      "/repo",
    );
    assert.equal(targets.length, 2);
    assert.equal(targets[0].id, "svc:orders");
    assert.equal(targets[0].language, "go");
    assert.equal(targets[1].includeTypes, false);
  });

  it("loads iris.aine.json by default", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-sdk-cfg-"));
    try {
      const emptyLoaded = loadAineConfig(undefined, tmpDir);
      assert.equal(emptyLoaded.filePath, undefined);

      const primaryPath = path.join(tmpDir, "iris.aine.json");
      fs.writeFileSync(primaryPath, JSON.stringify({ aineUrl: "http://aine:8080" }));
      const primaryLoaded = loadAineConfig(undefined, tmpDir);
      assert.equal(primaryLoaded.config.aineUrl, "http://aine:8080");
      assert.equal(primaryLoaded.usedLegacyConfig, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("selects primary language by max LOC unless explicitly overridden", () => {
    const goFacts = sampleRawFacts();
    const pyFacts: IrisFacts = {
      ...sampleRawFacts(),
      analyzer: { name: "iris-python", version: "0.4.1", language: "python" },
      modules: [{ id: "scripts", name: "scripts", files: ["scripts/gen.py"], loc: 20 }],
    };
    const runs = [
      { language: "python", facts: pyFacts, partial: false },
      { language: "go", facts: goFacts, partial: false },
    ];
    assert.equal(selectPrimaryRun(runs)?.language, "go");
    assert.equal(selectPrimaryRun(runs, "python")?.language, "python");
  });
});

describe("aine/deeplinks & client & CLI", () => {
  it("builds canonical deep-link URLs with workspace, service, module, and focus", () => {
    assert.equal(
      buildServiceArchitectureUrl("http://aine.local:8080/", {
        workspace: "prod",
        serviceId: "svc:orders",
        moduleId: "internal/kafka",
      }),
      "http://aine.local:8080/?workspace=prod&service=svc%3Aorders&view=architecture&module=internal%2Fkafka",
    );
    assert.equal(
      buildFocusUrl("http://aine.local:8080", { workspace: "prod", targetId: "svc:orders" }),
      "http://aine.local:8080/?workspace=prod&focus=svc%3Aorders",
    );
    const links = buildAineDeepLinks("http://aine.local:8080", "svc:orders", "prod");
    assert.ok(links.architectureUrl.includes("view=architecture"));
    assert.ok(links.focusUrl.includes("focus=svc%3Aorders"));
    assert.equal(buildAtlasDeepLinks("http://aine.local:8080", "svc:orders", "prod").focusUrl, links.focusUrl);
  });

  it("publishes snapshot envelope and release snapshot with Enterprise AINE + legacy headers", async () => {
    const received: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        received.push({ url: req.url ?? "", headers: req.headers, body });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, serviceId: "svc:orders", version: "v1.2.3" }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const facts = mapIrisToAineFacts(sampleRawFacts());
      assert.equal(AineClient, AtlasClient);
      const client = new AineClient({ baseUrl, workspace: "enterprise-ws", token: "secret-tok" });
      await client.publishServiceSnapshot("svc:orders", { version: "v1.2.3", facts });
      await client.createReleaseSnapshot("v1.2.3");

      assert.equal(received.length, 2);
      assert.equal(received[0].url, "/api/services/svc%3Aorders/snapshot");
      assert.equal(received[0].headers["x-aine-workspace"], "enterprise-ws");
      assert.equal(received[0].headers["x-atlas-workspace"], "enterprise-ws");
      assert.equal(received[0].headers.authorization, "Bearer secret-tok");
      assert.equal(received[0].headers["x-aine-token"], "secret-tok");
      assert.equal(received[0].headers["x-atlas-token"], "secret-tok");
      assert.equal(received[0].body.version, "v1.2.3");
      assert.equal(received[0].body.language, "go");
      assert.equal(received[0].body.facts.schemaVersion, "1.0.0");

      assert.equal(received[1].url, "/api/snapshots");
      assert.deepEqual(received[1].body, { label: "v1.2.3" });

      // Test CLI validate + publish (--aine-url + deprecated --atlas-url + AINE_* env + scan --upload validation)
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-sdk-cli-"));
      try {
        const factsFile = path.join(tmpDir, "facts.json");
        fs.writeFileSync(factsFile, JSON.stringify(facts, null, 2));
        assert.equal(await cliMain(["validate", factsFile]), 0);

        // Primary --aine-url flag
        assert.equal(
          await cliMain([
            "publish",
            "--aine-url", baseUrl,
            "--service", "svc:orders",
            "--version", "v1.2.3",
            "--workspace", "enterprise-ws",
            "--token", "secret-tok",
            "--facts", factsFile,
            "--snapshot-release",
            "--json",
          ]),
          0,
        );
        assert.equal(received.length, 4);

        // AINE_URL / AINE_TOKEN / AINE_WORKSPACE environment variables
        const prevUrl = process.env.AINE_URL;
        const prevTok = process.env.AINE_TOKEN;
        const prevWs = process.env.AINE_WORKSPACE;
        process.env.AINE_URL = baseUrl;
        process.env.AINE_TOKEN = "env-tok";
        process.env.AINE_WORKSPACE = "env-ws";
        try {
          assert.equal(
            await cliMain(["publish", "--service", "svc:orders", "--facts", factsFile, "--json"]),
            0,
          );
          assert.equal(received.length, 5);
          assert.equal(received[4].headers["x-aine-workspace"], "env-ws");
          assert.equal(received[4].headers["x-aine-token"], "env-tok");
        } finally {
          if (prevUrl === undefined) delete process.env.AINE_URL;
          else process.env.AINE_URL = prevUrl;
          if (prevTok === undefined) delete process.env.AINE_TOKEN;
          else process.env.AINE_TOKEN = prevTok;
          if (prevWs === undefined) delete process.env.AINE_WORKSPACE;
          else process.env.AINE_WORKSPACE = prevWs;
        }

        // scan --upload without --aine-url fails with exit code 2
        assert.equal(await cliMain(["scan", tmpDir, "--upload"]), 2);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } finally {
      server.close();
    }
  });
});

describe("completeness contract (D-082)", () => {
  it("classifies complete, partial, and incomplete analysis outcomes deterministically", () => {
    const goFacts = sampleRawFacts();
    const goRun = { language: "go", facts: goFacts, partial: false };
    const pyPartial = { language: "python", facts: goFacts, partial: true };

    const complete = buildCompleteness([goRun], [], []);
    assert.equal(complete.status, "complete");
    assert.deepEqual(complete.detectedLanguages, ["go"]);
    assert.deepEqual(complete.analyzedLanguages, ["go"]);
    assert.deepEqual(complete.partialLanguages, []);

    const fromPartial = buildCompleteness([goRun, pyPartial], [], []);
    assert.equal(fromPartial.status, "partial");
    assert.deepEqual(fromPartial.detectedLanguages, ["go", "python"]);
    assert.deepEqual(fromPartial.partialLanguages, ["python"]);

    const fromSkipped = buildCompleteness([goRun], [{ language: "python", reason: "pack missing" }], []);
    assert.equal(fromSkipped.status, "partial");
    assert.deepEqual(fromSkipped.detectedLanguages, ["go", "python"]);
    assert.deepEqual(fromSkipped.analyzedLanguages, ["go"]);

    const fromFailure = buildCompleteness([goRun], [], [{ language: "typescript", message: "boom" }]);
    assert.equal(fromFailure.status, "partial");
    assert.deepEqual(fromFailure.detectedLanguages, ["go", "typescript"]);

    const incomplete = buildCompleteness([], [{ language: "go", reason: "pack missing" }], [{ language: "*", message: "missing" }]);
    assert.equal(incomplete.status, "incomplete");
    assert.deepEqual(incomplete.detectedLanguages, ["go"]);
    assert.deepEqual(incomplete.analyzedLanguages, []);
  });

  it("reports partial exit code 4, honors --allow-partial, and returns 1 on analyzer failures in CLI export", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-sdk-comp-"));
    try {
      const okFacts = JSON.stringify(sampleRawFacts());
      const writeMock = (file: string, body: string, code: number, errText = "") => {
        fs.writeFileSync(
          path.join(tmpDir, file),
          `if (${JSON.stringify(errText)}) console.error(${JSON.stringify(errText)});\n` +
          (code === 0 || code === 4 ? `console.log(${JSON.stringify(body)});\n` : "") +
          `process.exitCode = ${code};\n`,
        );
      };

      const runExportWithMock = async (analyzers: { language: string; command: string[] }[], extraArgs: string[] = []) => {
        fs.writeFileSync(path.join(tmpDir, "iris.json"), JSON.stringify({ schemaVersion: "1.0.0", analyzers }));
        const outFile = path.join(tmpDir, "facts.json");
        const stdoutLines: string[] = [];
        const stderrLines: string[] = [];
        const origLog = console.log;
        const origErr = console.error;
        console.log = (...a: unknown[]) => { stdoutLines.push(a.join(" ")); };
        console.error = (...a: unknown[]) => { stderrLines.push(a.join(" ")); };
        let code: number;
        try {
          code = await cliMain(["export", tmpDir, "--out", outFile, "--json", ...extraArgs]);
        } finally {
          console.log = origLog;
          console.error = origErr;
        }
        return {
          code,
          stdout: stdoutLines.join("\n"),
          stderr: stderrLines.join("\n"),
        };
      };

      // Partial analyzer (exit code 4) -> CLI exit code 4 + warning on stderr + completeness in JSON
      writeMock("partial.mjs", okFacts, 4);
      const partialRes = await runExportWithMock([{ language: "go", command: [process.execPath, path.join(tmpDir, "partial.mjs")] }]);
      assert.equal(partialRes.code, 4);
      assert.match(partialRes.stderr, /warning: partial analysis for go/);
      const partialJson = JSON.parse(partialRes.stdout);
      assert.equal(partialJson.completeness.status, "partial");
      assert.deepEqual(partialJson.completeness.partialLanguages, ["go"]);

      // Same partial analyzer with --allow-partial -> CLI exit code 0, completeness remains partial
      const allowRes = await runExportWithMock(
        [{ language: "go", command: [process.execPath, path.join(tmpDir, "partial.mjs")] }],
        ["--allow-partial"],
      );
      assert.equal(allowRes.code, 0);
      assert.match(allowRes.stderr, /warning: partial analysis for go/);
      assert.equal(JSON.parse(allowRes.stdout).completeness.status, "partial");

      // One healthy analyzer + one failing analyzer -> CLI exit code 1 + failure recorded in completeness
      writeMock("ok.mjs", okFacts, 0);
      writeMock("fail.mjs", "", 1, "boom");
      const failRes = await runExportWithMock([
        { language: "go", command: [process.execPath, path.join(tmpDir, "ok.mjs")] },
        { language: "python", command: [process.execPath, path.join(tmpDir, "fail.mjs")] },
      ]);
      assert.equal(failRes.code, 1);
      assert.match(failRes.stderr, /error: python:/);
      const failJson = JSON.parse(failRes.stdout);
      assert.equal(failJson.completeness.status, "partial");
      assert.deepEqual(failJson.completeness.analyzedLanguages, ["go"]);
      assert.equal(failJson.completeness.failures.length, 1);
      assert.equal(failJson.completeness.failures[0].language, "python");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
