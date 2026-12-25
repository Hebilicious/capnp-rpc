import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { compileCodeGeneratorRequest } from "../src/compiler.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const testdataDir = path.join(repoRoot, "testdata");
const srcWirePath = path.join(repoRoot, "src/wire.ts");
const srcRpcTypesPath = path.join(repoRoot, "src/rpc-types.ts");
const srcCliPath = path.join(repoRoot, "src/cli.ts");

function capnpCompileRequest(files: readonly string[]): Uint8Array {
  const buf = execFileSync("capnp", ["compile", "-I", "/usr/include", "-o-", ...files], {
    cwd: repoRoot,
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function capnpDecode(schemaPath: string, typeName: string, bytes: Uint8Array): string {
  return execFileSync("capnp", ["decode", "-I", "/usr/include", schemaPath, typeName], {
    cwd: repoRoot,
    input: Buffer.from(bytes),
    encoding: "utf-8",
  });
}

function capnpEncode(schemaPath: string, typeName: string, text: string): Uint8Array {
  const buf = execFileSync("capnp", ["encode", "-I", "/usr/include", schemaPath, typeName], {
    cwd: repoRoot,
    input: text,
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function writeCompiledBatch(outDir: string, schemaFiles: readonly string[]): string[] {
  const cgr = capnpCompileRequest(schemaFiles);
  const compiled = compileCodeGeneratorRequest(cgr, {
    runtimeImport: srcWirePath,
    rpcTypesImport: srcRpcTypesPath,
    importExtension: ".ts",
  });
  const written: string[] = [];
  for (const file of compiled) {
    const target = path.join(outDir, file.outputFilename);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.content, "utf-8");
    written.push(target);
  }
  return written;
}

function strictCheckGeneratedDir(outDir: string): void {
  writeFileSync(
    path.join(outDir, "package.json"),
    JSON.stringify({ name: "capnp-ts-test-gen", private: true, type: "module" }, null, 2),
  );
  const tsconfigPath = path.join(outDir, "tsconfig.json");
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: "esnext",
          module: "nodenext",
          moduleResolution: "nodenext",
          strict: true,
          noEmit: true,
          noUncheckedIndexedAccess: true,
          exactOptionalPropertyTypes: true,
          noImplicitOverride: true,
          noImplicitReturns: true,
          noFallthroughCasesInSwitch: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          allowUnreachableCode: false,
          allowUnusedLabels: false,
          verbatimModuleSyntax: true,
          erasableSyntaxOnly: true,
          allowImportingTsExtensions: true,
          skipLibCheck: false,
          typeRoots: [path.join(repoRoot, "node_modules/@types")],
          types: ["node"],
        },
        include: ["**/*.ts"],
      },
      null,
      2,
    ),
  );

  execFileSync(path.join(repoRoot, "node_modules/.bin/tsc"), ["-p", tsconfigPath], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  const rawOxlint: unknown = JSON.parse(readFileSync(path.join(repoRoot, ".oxlintrc.json"), "utf-8"));
  if (typeof rawOxlint !== "object" || rawOxlint === null) {
    throw new Error("Invalid .oxlintrc.json");
  }
  const oxlintCfgPath = path.join(outDir, ".oxlintrc.json");
  writeFileSync(oxlintCfgPath, JSON.stringify({ ...rawOxlint, ignorePatterns: [] }, null, 2));
  execFileSync(
    path.join(repoRoot, "node_modules/.bin/oxlint"),
    ["--no-ignore", "--type-aware", "--deny-warnings", "--config", oxlintCfgPath, "--tsconfig", tsconfigPath, outDir],
    { cwd: repoRoot, stdio: "inherit" },
  );
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function runGeneratedRunner(runnerPath: string, workDir: string): void {
  execFileSync("node", [runnerPath], { cwd: workDir, stdio: "inherit" });
}

test("compiler emits strict, lint-clean TypeScript for all testdata schemas", () => {
  const workDir = makeTempDir("capnp-ts-check-");
  try {
    writeCompiledBatch(workDir, ["testdata/wire-full.capnp"]);
    writeCompiledBatch(workDir, ["testdata/addressbook.capnp"]);
    writeCompiledBatch(workDir, ["testdata/calculator.capnp"]);
    writeCompiledBatch(workDir, ["testdata/common.capnp", "testdata/inheritance.capnp"]);
    writeCompiledBatch(workDir, ["testdata/aircon-subset.capnp"]);

    const generated = [
      "testdata/wire-full.capnp.ts",
      "testdata/addressbook.capnp.ts",
      "testdata/calculator.capnp.ts",
      "testdata/common.capnp.ts",
      "testdata/inheritance.capnp.ts",
      "testdata/aircon-subset.capnp.ts",
    ];
    for (const rel of generated) {
      const text = readFileSync(path.join(workDir, rel), "utf-8");
      assert.doesNotMatch(text, /\bany\b/);
      assert.doesNotMatch(text, /@ts-/);
      assert.doesNotMatch(text, /oxlint-disable/);
    }

    strictCheckGeneratedDir(workDir);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("CLI plugin works via capnp compile -o <plugin>, stdin pipe, and --out-dir", () => {
  const workDir = makeTempDir("capnp-ts-cli-");
  try {
    const cgr = capnpCompileRequest(["testdata/addressbook.capnp"]);
    const stdoutText = execFileSync(
      "node",
      [srcCliPath, "--stdout", "--runtime-import", "capnp-typescript/wire"],
      { cwd: repoRoot, input: Buffer.from(cgr), encoding: "utf-8" },
    );
    assert.match(stdoutText, /export class AddressBook extends StructView/);
    assert.match(stdoutText, /export class Person extends StructView/);

    const cgrFile = path.join(workDir, "req.bin");
    const outDir1 = path.join(workDir, "out-flag");
    writeFileSync(cgrFile, cgr);
    execFileSync("node", [srcCliPath, "--input", cgrFile, "--out-dir", outDir1], { cwd: repoRoot });
    const flagOut = readFileSync(path.join(outDir1, "testdata/addressbook.capnp.ts"), "utf-8");
    assert.equal(flagOut, stdoutText);

    const outDir2 = path.join(workDir, "out-plugin");
    mkdirSync(outDir2, { recursive: true });
    const shimPath = path.join(workDir, "capnpc-ts-shim.mjs");
    writeFileSync(shimPath, `#!/usr/bin/env node\nimport ${JSON.stringify(pathToFileURL(srcCliPath).href)};\n`, "utf-8");
    chmodSync(shimPath, 0o755);
    execFileSync("capnp", ["compile", `-o${shimPath}:${outDir2}`, "testdata/addressbook.capnp"], {
      cwd: repoRoot,
    });
    const pluginOut = readFileSync(path.join(outDir2, "testdata/addressbook.capnp.ts"), "utf-8");
    assert.equal(pluginOut, stdoutText);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("addressbook.capnp runtime round-trip with defaults, unions, groups, fromObject, toJSON, and C++ capnp parity", () => {
  const workDir = makeTempDir("capnp-ts-addr-");
  try {
    writeCompiledBatch(workDir, ["testdata/addressbook.capnp"]);
    const schemaPath = path.join(testdataDir, "addressbook.capnp");
    const outBin = path.join(workDir, "ts-out.bin");
    const cppBin = path.join(workDir, "cpp-in.bin");

    const cppBytes = capnpEncode(
      schemaPath,
      "AddressBook",
      `(people = [
        (id = 77, name = "Charlie", email = "c@acme.test", active = false, score = 42.5,
         phones = [(number = "555-0001", type = work)],
         employment = (employer = "Acme Corp"),
         metadata = (createdAt = -999999999999, note = "cpp")),
        (id = 88)
      ])`,
    );
    writeFileSync(cppBin, cppBytes);

    const runnerPath = path.join(workDir, "run.ts");
    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Message } from ${JSON.stringify(srcWirePath)};
import {
  AddressBook,
  Person,
  Person_PhoneNumber_Type,
  Person_employment_Which,
} from "./testdata/addressbook.capnp.ts";

const emptyMsg = new Message();
const emptyPerson = emptyMsg.initRoot(Person);
assert.equal(emptyPerson.getName(), "Anonymous");
assert.equal(emptyPerson.getActive(), true);
assert.equal(emptyPerson.getScore(), 1.5);
assert.equal(emptyPerson.getMetadata().getCreatedAt(), 1700000000n);
assert.equal(emptyPerson.getMetadata().getNote(), "none");
assert.equal(emptyPerson.getEmployment().which(), Person_employment_Which.UNEMPLOYED);
assert.equal(emptyPerson.getEmployment().isUnemployed(), true);

const msg = new Message();
const book = msg.initRoot(AddressBook).fromObject({
  people: [
    {
      id: 123,
      name: "Alice",
      email: "alice@example.com",
      active: true,
      score: 9.25,
      phones: [
        { number: "555-1212", type: Person_PhoneNumber_Type.MOBILE },
        { number: "555-3434", type: Person_PhoneNumber_Type.WORK },
      ],
      employment: { school: "MIT" },
      metadata: { createdAt: 1700001234, note: "student" },
    },
    {
      id: 456,
      name: "Bob",
      email: "bob@example.com",
      active: false,
      score: -2.5,
      phones: [{ number: "555-7654", type: Person_PhoneNumber_Type.HOME }],
      employment: { selfEmployed: true },
      metadata: { createdAt: 9007199254740995n, note: "founder" },
    },
  ],
});

const json = book.toJSON();
assert.equal(json.people.length, 2);
assert.equal(json.people[0]?.name, "Alice");
assert.equal(json.people[0]?.employment.which, "school");
assert.equal(json.people[0]?.employment.school, "MIT");
assert.equal(json.people[0]?.metadata.createdAt, "1700001234");
assert.equal(json.people[1]?.employment.which, "selfEmployed");
assert.equal(json.people[1]?.employment.selfEmployed, null);
assert.equal(json.people[1]?.metadata.createdAt, "9007199254740995");
assert.ok(JSON.stringify(book).includes("9007199254740995"));

writeFileSync(${JSON.stringify(outBin)}, msg.toBytes());

const fromCpp = Message.fromBytes(new Uint8Array(readFileSync(${JSON.stringify(cppBin)}))).getRoot(AddressBook);
const people = fromCpp.getPeople();
assert.equal(people.length, 2);
const p0 = people.get(0);
assert.equal(p0.getId(), 77);
assert.equal(p0.getName(), "Charlie");
assert.equal(p0.getActive(), false);
assert.equal(p0.getScore(), 42.5);
assert.equal(p0.getEmployment().which(), Person_employment_Which.EMPLOYER);
assert.equal(p0.getEmployment().getEmployer(), "Acme Corp");
assert.equal(p0.getPhones().get(0).getType(), Person_PhoneNumber_Type.WORK);
assert.equal(p0.getMetadata().getCreatedAt(), -999999999999n);

const p1 = people.get(1);
assert.equal(p1.getName(), "Anonymous");
assert.equal(p1.getActive(), true);
assert.equal(p1.getScore(), 1.5);
assert.equal(p1.getMetadata().getCreatedAt(), 1700000000n);
assert.equal(p1.getMetadata().getNote(), "none");
`,
      "utf-8",
    );

    strictCheckGeneratedDir(workDir);
    runGeneratedRunner(runnerPath, workDir);

    const decodedText = capnpDecode(schemaPath, "AddressBook", new Uint8Array(readFileSync(outBin)));
    assert.match(decodedText, /name = "Alice"/);
    assert.match(decodedText, /school = "MIT"/);
    assert.match(decodedText, /createdAt = 1700001234/);
    assert.match(decodedText, /name = "Bob"/);
    assert.match(decodedText, /selfEmployed = void/);
    assert.match(decodedText, /createdAt = 9007199254740995/);
    assert.match(decodedText, /active = false/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("wire-full.capnp XOR defaults, all list kinds, nested lists, adopt/disown/set, constants, annotations, and C++ parity", () => {
  const workDir = makeTempDir("capnp-ts-wirefull-");
  try {
    writeCompiledBatch(workDir, ["testdata/wire-full.capnp"]);
    const schemaPath = path.join(testdataDir, "wire-full.capnp");
    const outBin = path.join(workDir, "ts-out.bin");
    const cppBin = path.join(workDir, "cpp-in.bin");

    writeFileSync(
      cppBin,
      capnpEncode(
        schemaPath,
        "WireAll",
        `(color = red, text = "from-cpp", nestedList = [[100, 200], [300]], choice = (label = "chosen-label"))`,
      ),
    );

    const runnerPath = path.join(workDir, "run.ts");
    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Message, bytesToBase64 } from ${JSON.stringify(srcWirePath)};
import {
  Child,
  Color,
  SubIface,
  WireAll,
  WireAll_choice_Which,
  answer,
  greeting,
} from "./testdata/wire-full.capnp.ts";

assert.equal(answer, 42);
assert.equal(greeting, "capnp-typescript");
assert.equal(SubIface.annotations.length, 1);
assert.deepEqual(SubIface.annotations[0]?.value, { kind: "text", value: "sub" });

const def = new Message().initRoot(WireAll);
assert.equal(def.getBFalse(), false);
assert.equal(def.getBTrue(), true);
assert.equal(def.getI8(), -42);
assert.equal(def.getU8(), 200);
assert.equal(def.getI16(), -12345);
assert.equal(def.getU16(), 54321);
assert.equal(def.getI32(), -987654321);
assert.equal(def.getU32(), 305419896);
assert.equal(def.getI64(), -9223372036854775000n);
assert.equal(def.getU64(), 18446744073709551000n);
assert.equal(def.getF32(), -12.5);
assert.equal(def.getF64(), 3.141592653589793);
assert.equal(def.getColor(), Color.BLUE);
assert.equal(def.getText(), "hello-default");
assert.deepEqual(def.getData(), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
assert.equal(def.getMeta().getTag(), 99);

const msg = new Message();
const w = msg.initRoot(WireAll).fromObject({
  bFalse: true,
  bTrue: false,
  i8: -120,
  u8: 250,
  i16: 31000,
  u16: 1234,
  i32: -1000000,
  u32: 4000000000,
  i64: -9000000000000000000n,
  u64: 18000000000000000000n,
  f32: 6.25,
  f64: -1234.5,
  color: Color.AMBER,
  text: "compiled-utf8-🚀",
  child: { id: 999n, label: "first-child", active: false, payload: new Uint8Array([0xaa, 0xbb]) },
  empty: {},
  meta: { tag: 777, note: "meta-ok" },
  choice: { nested: { a: 4321, b: true } },
  voidList: 3,
  boolList: [true, false, true, true],
  int8List: [-128, 0, 127],
  uint16List: [0, 65535],
  int32List: [-2147483648, 2147483647],
  float32List: [-0.5, 1024.25],
  int64List: [-9223372036854775808n, 9223372036854775807n],
  float64List: [-1.25, 2.5],
  textList: ["alpha", "", "gamma"],
  dataList: [new Uint8Array([1, 2, 3]), new Uint8Array([])],
  nestedList: [[11, 22], [33, 44, 55]],
  childList: [{ id: 1n, label: "c0" }, { id: 2n, label: "c1", active: false }],
  emptyList: [{}, {}],
  bitStructList: [{ flag: true }, { flag: false }],
  byteStructList: [{ value: 7 }, { value: 99 }],
  twoByteStructList: [{ value: -5 }, { value: 400 }],
  fourByteStructList: [{ value: 1.5 }, { value: -2.25 }],
  eightByteStructList: [{ value: 99n }, { value: 5000000000n }],
  ptrStructList: [{ label: "p0" }, { label: "p1" }],
});

const rawBuf = w.initData(4);
rawBuf.set([0xca, 0xfe, 0xba, 0xbe]);
assert.deepEqual(w.getData(), new Uint8Array([0xca, 0xfe, 0xba, 0xbe]));

assert.equal(w.hasChild(), true);
const orphan = w.disownChild();
assert.equal(w.hasChild(), false);
assert.equal(orphan.isConsumed, false);
assert.equal(orphan.get().getLabel(), "first-child");
w.adoptChild(orphan);
assert.equal(orphan.isConsumed, true);
assert.equal(w.hasChild(), true);
assert.equal(w.getChild().getLabel(), "first-child");
assert.throws(() => { w.adoptChild(orphan); }, /already been adopted/);

const otherChild = new Message().initRoot(Child).fromObject({
  id: 55555n,
  label: "copied-child",
  active: false,
  payload: new Uint8Array([0x01, 0x02, 0x03]),
});
w.setChild(otherChild);
assert.equal(w.getChild().getId(), 55555n);
assert.equal(w.getChild().getLabel(), "copied-child");

assert.equal(w.getChoice().which(), WireAll_choice_Which.NESTED);
assert.equal(w.getChoice().isNested(), true);
const json = w.toJSON();
assert.equal(json.data, bytesToBase64(new Uint8Array([0xca, 0xfe, 0xba, 0xbe])));
assert.equal(json.i64, "-9000000000000000000");
assert.equal(json.u64, "18000000000000000000");
assert.deepEqual(json.nestedList, [[11, 22], [33, 44, 55]]);
assert.equal(json.choice.which, "nested");
assert.deepEqual(json.choice.nested, { a: 4321, b: true });

writeFileSync(${JSON.stringify(outBin)}, msg.toBytes());

const fromCpp = Message.fromBytes(new Uint8Array(readFileSync(${JSON.stringify(cppBin)}))).getRoot(WireAll);
assert.equal(fromCpp.getI8(), -42);
assert.equal(fromCpp.getColor(), Color.RED);
assert.equal(fromCpp.getText(), "from-cpp");
assert.deepEqual(fromCpp.getNestedList().get(0).toArray(), [100, 200]);
assert.deepEqual(fromCpp.getNestedList().get(1).toArray(), [300]);
assert.equal(fromCpp.getChoice().which(), WireAll_choice_Which.LABEL);
assert.equal(fromCpp.getChoice().getLabel(), "chosen-label");
`,
      "utf-8",
    );

    strictCheckGeneratedDir(workDir);
    runGeneratedRunner(runnerPath, workDir);

    const decodedText = capnpDecode(schemaPath, "WireAll", new Uint8Array(readFileSync(outBin)));
    assert.match(decodedText, /i8 = -120/);
    assert.match(decodedText, /u64 = 18000000000000000000/);
    assert.match(decodedText, /color = amber/);
    assert.match(decodedText, /label = "copied-child"/);
    assert.match(decodedText, /nestedList = \[\s*\[11, 22\],\s*\[33, 44, 55\]\s*\]/);
    assert.match(decodedText, /a = 4321/);
    assert.match(decodedText, /b = true/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("calculator.capnp typed RPC Client/Server, 1-RTT promise pipelining, and multi-hop struct pipelining", () => {
  const workDir = makeTempDir("capnp-ts-calc-");
  try {
    writeCompiledBatch(workDir, ["testdata/calculator.capnp"]);
    const schemaPath = path.join(testdataDir, "calculator.capnp");
    const exprBin = path.join(workDir, "expr.bin");
    const runnerPath = path.join(workDir, "run.ts");

    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Message } from ${JSON.stringify(srcWirePath)};
import { createLocalRpcClient } from ${JSON.stringify(srcRpcTypesPath)};
import type { RpcServerContext } from ${JSON.stringify(srcRpcTypesPath)};
import {
  Calculator,
  Calculator_Expression,
  Calculator_Expression_Which,
  Calculator_Function,
  Calculator_Operator,
  Calculator_Value,
} from "./testdata/calculator.capnp.ts";
import type { Calculator_Handler } from "./testdata/calculator.capnp.ts";

async function evalExpr(
  expr: Calculator_Expression,
  paramValues: readonly number[],
  ctx: RpcServerContext,
): Promise<number> {
  switch (expr.which()) {
    case Calculator_Expression_Which.LITERAL:
      return expr.getLiteral();
    case Calculator_Expression_Which.PARAMETER: {
      const idx = expr.getParameter();
      const val = paramValues[idx];
      if (val === undefined) throw new Error(\`Parameter \${idx} out of range\`);
      return val;
    }
    case Calculator_Expression_Which.PREVIOUS_RESULT: {
      const prev = expr.getPreviousResultClient(ctx.getCap);
      if (prev === null) throw new Error("Missing previousResult capability");
      const res = await prev.read();
      return res.results.getValue();
    }
    case Calculator_Expression_Which.CALL: {
      const callGroup = expr.getCall();
      const fnClient = callGroup.getFunctionClient(ctx.getCap);
      if (fnClient === null) throw new Error("Missing function capability");
      const argExprs = callGroup.getParams();
      const evaluatedArgs: number[] = [];
      for (let i = 0; i < argExprs.length; i++) {
        evaluatedArgs.push(await evalExpr(argExprs.get(i), paramValues, ctx));
      }
      const res = await fnClient.call({ params: evaluatedArgs });
      return res.results.getValue();
    }
  }
}

function makeValueServer(val: number) {
  return new Calculator_Value.Server({
    read(_params, results) {
      results.setValue(val);
    },
  });
}

function makeOperatorServer(op: Calculator_Operator) {
  return new Calculator_Function.Server({
    call(params, results) {
      const list = params.getParams();
      const a = list.get(0);
      const b = list.get(1);
      switch (op) {
        case Calculator_Operator.ADD:
          results.setValue(a + b);
          break;
        case Calculator_Operator.SUBTRACT:
          results.setValue(a - b);
          break;
        case Calculator_Operator.MULTIPLY:
          results.setValue(a * b);
          break;
        case Calculator_Operator.DIVIDE:
          results.setValue(a / b);
          break;
      }
    },
  });
}

const handler: Calculator_Handler = {
  async evaluate(params, results, ctx) {
    const num = await evalExpr(params.getExpression(), [], ctx);
    results.setValueCapIndex(ctx.exportCap(makeValueServer(num)));
  },
  defFunction(params, results, ctx) {
    const bodyMsg = new Message();
    bodyMsg.rootPointer().setStruct(params.getBody());
    const savedBody = bodyMsg.getRoot(Calculator_Expression);
    const fnServer = new Calculator_Function.Server({
      async call(callParams, callResults, callCtx) {
        const val = await evalExpr(savedBody, callParams.getParams().toArray(), callCtx);
        callResults.setValue(val);
      },
    });
    results.setFuncCapIndex(ctx.exportCap(fnServer));
  },
  getOperator(params, results, ctx) {
    results.setFuncCapIndex(ctx.exportCap(makeOperatorServer(params.getOp())));
  },
  async getWrapped(params, results, ctx) {
    const num = await evalExpr(params.getExpression(), [], ctx);
    const wrapped = results.initWrapped();
    wrapped.setLabel("wrapped-answer");
    wrapped.setValueCapIndex(ctx.exportCap(makeValueServer(num)));
  },
};

const server = new Calculator.Server(handler);
const calc = new Calculator.Client(createLocalRpcClient(server));

const evalResp = await calc.evaluate({ expression: { literal: 123.5 } });
const valClient = evalResp.results.getValueClient(evalResp.getCap);
assert.ok(valClient !== null);
const readResp = await valClient.read();
assert.equal(readResp.results.getValue(), 123.5);

const pipelinedRead = await calc.evaluate({ expression: { literal: 42 } }).value().read();
assert.equal(pipelinedRead.results.getValue(), 42);

const sumRes = await calc.getOperator({ op: Calculator.Operator.ADD }).func().call({ params: [19, 23] });
assert.equal(sumRes.results.getValue(), 42);

const mulCap = calc.getOperator({ op: Calculator.Operator.MULTIPLY }).func().client;
const prodRead = await calc
  .evaluate((p, addCap) => {
    const callGroup = p.initExpression().initCall();
    callGroup.setFunctionCapIndex(addCap(mulCap));
    const args = callGroup.initParams(2);
    args.get(0).setLiteral(6);
    args.get(1).setLiteral(7);
  })
  .value()
  .read();
assert.equal(prodRead.results.getValue(), 42);

const wrappedPromise = calc.getWrapped({ expression: { literal: 77.25 } });
const multiHopRead = await wrappedPromise.wrapped().value().read();
assert.equal(multiHopRead.results.getValue(), 77.25);
const wrappedRes = await wrappedPromise;
assert.equal(wrappedRes.results.getWrapped().getLabel(), "wrapped-answer");

const exprMsg = new Message();
exprMsg.initRoot(Calculator_Expression).fromObject({
  call: {
    params: [{ literal: 10 }, { parameter: 1 }],
  },
});
writeFileSync(${JSON.stringify(exprBin)}, exprMsg.toBytes());
`,
      "utf-8",
    );

    strictCheckGeneratedDir(workDir);
    runGeneratedRunner(runnerPath, workDir);

    const decodedExpr = capnpDecode(schemaPath, "Calculator.Expression", new Uint8Array(readFileSync(exprBin)));
    assert.match(decodedExpr, /literal = 10/);
    assert.match(decodedExpr, /parameter = 1/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("common.capnp + inheritance.capnp cross-file imports, diamond inheritance, generics, constants, reserved keywords, and C++ parity", () => {
  const workDir = makeTempDir("capnp-ts-inherit-");
  try {
    writeCompiledBatch(workDir, ["testdata/common.capnp", "testdata/inheritance.capnp"]);
    const inheritanceSchema = path.join(testdataDir, "inheritance.capnp");
    const outBin = path.join(workDir, "container.bin");
    const cppBin = path.join(workDir, "cpp-container.bin");

    writeFileSync(
      cppBin,
      capnpEncode(
        inheritanceSchema,
        "Container",
        `(textBox = (value = "cpp-box"), itemBox = (value = (default = "cpp-item", class = 101, return = true)), pair = (key = "cpp-k", val = (default = "v", class = 2, return = false)), boxList = [(value = "x"), (value = "y")], priority = medium)`,
      ),
    );

    const runnerPath = path.join(workDir, "run.ts");
    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Message, textPointerCodec } from ${JSON.stringify(srcWirePath)};
import { createLocalRpcClient } from ${JSON.stringify(srcRpcTypesPath)};
import {
  Box,
  Grandparent,
  Item,
  Pair,
  Priority,
  defaultItem,
  defaultPriority,
  magicBytes,
  primeList,
} from "./testdata/common.capnp.ts";
import {
  Child,
  Container,
  ParentA,
  ParentB,
} from "./testdata/inheritance.capnp.ts";

assert.equal(defaultItem.getDefault(), "const-item");
assert.equal(defaultItem.getClass(), 99);
assert.equal(defaultItem.getReturn(), false);
assert.deepEqual(magicBytes, new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]));
assert.deepEqual(primeList.toArray(), [2, 3, 5, 7, 11]);
assert.equal(defaultPriority, Priority.HIGH);

const TextBox = Box.of(textPointerCodec);
const tb = new Message().initRoot(TextBox).fromObject({ value: "generic-text" });
assert.equal(tb.getValue(), "generic-text");
assert.deepEqual(tb.toJSON(), { value: "generic-text" });

const TextItemPair = Pair.of(textPointerCodec, Item.codec);
const pair = new Message().initRoot(TextItemPair).fromObject({
  key: "k1",
  val: { default: "item-v", class: 12, return: false },
});
assert.equal(pair.getKey(), "k1");
assert.equal(pair.getVal().getDefault(), "item-v");
assert.equal(pair.getVal().getClass(), 12);
assert.equal(pair.getVal().getReturn(), false);

assert.equal(Child.methods.length, 5);
const byName = new Map(Child.methods.map((m) => [m.name, m]));
assert.equal(byName.get("ping")?.interfaceId, Grandparent.interfaceId);
assert.equal(byName.get("ping")?.methodId, 0);
assert.equal(byName.get("fromA")?.interfaceId, ParentA.interfaceId);
assert.equal(byName.get("fromA")?.methodId, 0);
assert.equal(byName.get("fromB")?.interfaceId, ParentB.interfaceId);
assert.equal(byName.get("fromB")?.methodId, 0);
assert.equal(byName.get("namedCall")?.interfaceId, Child.interfaceId);
assert.equal(byName.get("namedCall")?.methodId, 0);
assert.equal(byName.get("makeBox")?.interfaceId, Child.interfaceId);
assert.equal(byName.get("makeBox")?.methodId, 1);

assert.deepEqual(Child.annotations[0]?.value, { kind: "text", value: "diamond-child" });
assert.deepEqual(byName.get("namedCall")?.annotations[0]?.value, { kind: "text", value: "named-method" });

const childServer = new Child.Server({
  ping(params, results) {
    results.setReply(\`pong:\${params.getMsg()}\`);
  },
  fromA(params, results) {
    results.setY(params.getX() * 2);
  },
  fromB(params, results) {
    results.setOk(params.getTag() === "yes");
  },
  namedCall(params, results) {
    results.setSummary(\`\${params.getLabel()}x\${params.getCount()}\`);
    results.setTotal(BigInt(params.getCount()) * 100n);
  },
  makeBox(params, results) {
    results.initBoxed().setValue(params.getItem());
  },
});

const childClient = new Child.Client(createLocalRpcClient(childServer));
assert.equal((await childClient.ping({ msg: "hi" })).results.getReply(), "pong:hi");
assert.equal((await childClient.fromA({ x: 21 })).results.getY(), 42);
assert.equal((await childClient.fromB({ tag: "yes" })).results.getOk(), true);
const named = await childClient.namedCall({ label: "widgets", count: 5 });
assert.equal(named.results.getSummary(), "widgetsx5");
assert.equal(named.results.getTotal(), 500n);
const boxedRes = await childClient.makeBox({ item: { default: "wrapped", class: 33, return: false } });
assert.equal(boxedRes.results.getBoxed().getValue().getDefault(), "wrapped");
assert.equal(boxedRes.results.getBoxed().getValue().getClass(), 33);

const defaultContainer = new Message().initRoot(Container);
assert.equal(defaultContainer.getPriority(), Priority.HIGH);
assert.equal(defaultContainer.getDefaultStruct().getDefault(), "const-item");
assert.equal(defaultContainer.getDefaultStruct().getClass(), 99);
assert.equal(defaultContainer.getDefaultStruct().getReturn(), false);

const anySource = new Message();
anySource.rootPointer().setText("any-payload");

const cMsg = new Message();
const container = cMsg.initRoot(Container).fromObject({
  textBox: { value: "hello-box" },
  itemBox: { value: { default: "boxed-item", class: 55, return: false } },
  pair: { key: "pair-k", val: { default: "pair-v", class: 88, return: true } },
  boxList: [{ value: "b0" }, { value: "b1" }],
  priority: Priority.LOW,
  anyVal: anySource.rootPointer(),
});
assert.equal(container.getTextBox().getValue(), "hello-box");
assert.equal(container.getItemBox().getValue().getDefault(), "boxed-item");
assert.equal(container.getPair().getKey(), "pair-k");
assert.equal(container.getPair().getVal().getClass(), 88);
assert.equal(container.getBoxList().get(0).getValue(), "b0");
assert.equal(container.getBoxList().get(1).getValue(), "b1");
assert.equal(container.getAnyVal().getText(), "any-payload");

writeFileSync(${JSON.stringify(outBin)}, cMsg.toBytes());

const fromCpp = Message.fromBytes(new Uint8Array(readFileSync(${JSON.stringify(cppBin)}))).getRoot(Container);
assert.equal(fromCpp.getTextBox().getValue(), "cpp-box");
assert.equal(fromCpp.getItemBox().getValue().getDefault(), "cpp-item");
assert.equal(fromCpp.getItemBox().getValue().getClass(), 101);
assert.equal(fromCpp.getPair().getKey(), "cpp-k");
assert.equal(fromCpp.getPair().getVal().getReturn(), false);
assert.equal(fromCpp.getBoxList().get(0).getValue(), "x");
assert.equal(fromCpp.getBoxList().get(1).getValue(), "y");
assert.equal(fromCpp.getPriority(), Priority.MEDIUM);
`,
      "utf-8",
    );

    strictCheckGeneratedDir(workDir);
    runGeneratedRunner(runnerPath, workDir);

    const decoded = capnpDecode(inheritanceSchema, "Container", new Uint8Array(readFileSync(outBin)));
    assert.match(decoded, /value = "hello-box"/);
    assert.match(decoded, /default = "boxed-item"/);
    assert.match(decoded, /class = 55/);
    assert.match(decoded, /key = "pair-k"/);
    assert.match(decoded, /priority = low/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("aircon-subset.capnp recursive JSON union, enum lists, Int64 lists, RPC pipelining, and C++ parity", () => {
  const workDir = makeTempDir("capnp-ts-aircon-");
  try {
    writeCompiledBatch(workDir, ["testdata/aircon-subset.capnp"]);
    const schemaPath = path.join(testdataDir, "aircon-subset.capnp");
    const jsonBin = path.join(workDir, "json.bin");
    const statusBin = path.join(workDir, "status.bin");
    const runnerPath = path.join(workDir, "run.ts");

    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Message } from ${JSON.stringify(srcWirePath)};
import { createLocalRpcClient } from ${JSON.stringify(srcRpcTypesPath)};
import {
  AcidCatJsonValue,
  AcidCatSubscriptionHandle,
  AirconService,
  AirconStatusCall,
  Alert,
  FanSpeed,
  Mode,
  Status,
  StatusOutcome_Which,
} from "./testdata/aircon-subset.capnp.ts";

const jsonMsg = new Message();
const root = jsonMsg.initRoot(AcidCatJsonValue).fromObject({
  object: [
    { key: "ok", value: { boolean: true } },
    { key: "count", value: { number: 3.5 } },
    { key: "empty", value: { isNull: true } },
    {
      key: "items",
      value: {
        array: [{ text: "first" }, { number: 2 }],
      },
    },
  ],
});
const plain = root.toJSON();
assert.equal(plain.which, "object");
assert.equal(plain.object?.length, 4);
assert.equal(plain.object?.[3]?.value?.which, "array");

const statusMsg = new Message();
statusMsg.initRoot(Status).fromObject({
  fan: FanSpeed.HIGH,
  mode: Mode.COOL,
  power: true,
  roomCelsius: 24.5,
  targetCelsius: 21.0,
  alerts: [Alert.FILTER, Alert.FROST],
  timestamps: [1700000000n, 1700003600],
});

let cancelled = false;
const service = new AirconService.Server({
  getStatus(_params, results, ctx) {
    const callServer = new AirconStatusCall.Server({
      wait(_wp, wResults) {
        wResults.setNegative(false);
        wResults.initOutcome().initValue().fromObject({
          fan: FanSpeed.LOW,
          mode: Mode.HEAT,
          power: true,
          roomCelsius: 19.5,
          targetCelsius: 22.0,
          alerts: [Alert.FILTER],
          timestamps: [123456789n],
        });
      },
      cancel() {
        cancelled = true;
      },
    });
    results.setCallCapIndex(ctx.exportCap(callServer));
  },
  subscribe(_params, results, ctx) {
    const handleServer = new AcidCatSubscriptionHandle.Server({
      cancel() {
        cancelled = true;
      },
    });
    results.setHandleCapIndex(ctx.exportCap(handleServer));
  },
});

const client = new AirconService.Client(createLocalRpcClient(service));
const waitRes = await client.getStatus().call().wait();
assert.equal(waitRes.results.getNegative(), false);
const outcome = waitRes.results.getOutcome();
assert.equal(outcome.which(), StatusOutcome_Which.VALUE);
assert.equal(outcome.getValue().getFan(), FanSpeed.LOW);
assert.equal(outcome.getValue().getMode(), Mode.HEAT);
assert.deepEqual(outcome.getValue().getAlerts().toArray(), [Alert.FILTER]);

await client.subscribe().handle().cancel();
assert.equal(cancelled, true);

writeFileSync(${JSON.stringify(jsonBin)}, jsonMsg.toBytes());
writeFileSync(${JSON.stringify(statusBin)}, statusMsg.toBytes());
`,
      "utf-8",
    );

    strictCheckGeneratedDir(workDir);
    runGeneratedRunner(runnerPath, workDir);

    const decodedJson = capnpDecode(schemaPath, "AcidCatJsonValue", new Uint8Array(readFileSync(jsonBin)));
    assert.match(decodedJson, /key = "ok"/);
    assert.match(decodedJson, /boolean = true/);
    assert.match(decodedJson, /text = "first"/);

    const decodedStatus = capnpDecode(schemaPath, "Status", new Uint8Array(readFileSync(statusBin)));
    assert.match(decodedStatus, /fan = high/);
    assert.match(decodedStatus, /mode = cool/);
    assert.match(decodedStatus, /alerts = \[filter, frost\]/);
    assert.match(decodedStatus, /timestamps = \[1700000000, 1700003600\]/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
