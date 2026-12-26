import assert from "node:assert/strict";
import { test } from "node:test";
import { packCapnpFrame } from "capnp-typescript";

import {
  annotateCapnpFrame,
  captureOpenAlbumFrame,
  probeCorruptedFrame,
  runPipelined,
  runTrueSequential,
} from "../src/wire.ts";

test("live capnp-typescript comparison proves 3 round trips sequential vs 1 round trip pipelined", async () => {
  const seq = await runTrueSequential();
  const pipe = await runPipelined();

  assert.equal(seq.roundTrips, 3);
  assert.equal(pipe.roundTrips, 1);
  assert.equal(seq.errorText, null);
  assert.equal(pipe.errorText, null);
  assert.equal(seq.photoText, "photo:sunset.avif:4096x2160.avif");
  assert.equal(pipe.photoText, seq.photoText);
  assert.ok(pipe.totalPackedBytes < pipe.totalUnpackedBytes);
});

test("live capnp-typescript propagates forbidden album error in 1 RTT when pipelined vs 2 RTT sequential", async () => {
  const seq = await runTrueSequential({ album: "forbidden" });
  const pipe = await runPipelined({ album: "forbidden" });

  assert.equal(seq.roundTrips, 2);
  assert.equal(pipe.roundTrips, 1);
  assert.equal(seq.photoText, null);
  assert.equal(pipe.photoText, null);
  assert.match(seq.errorText ?? "", /Album access denied/u);
  assert.match(pipe.errorText ?? "", /Album access denied/u);
});

test("wire frame annotator identifies segment table, root pointer, text payload, and packed tags", async () => {
  const raw = await captureOpenAlbumFrame("tokyo-2026");
  const unpacked = annotateCapnpFrame(raw, false, "tokyo-2026");
  assert.equal(unpacked.length, raw.byteLength);
  assert.equal(unpacked[0]?.region, "segment-table");
  assert.equal(unpacked[8]?.region, "root-pointer");
  assert.ok(unpacked.some((entry) => entry.region === "text-payload"));

  const packed = packCapnpFrame(raw);
  const packedRegions = annotateCapnpFrame(packed, true);
  assert.equal(packedRegions.length, packed.byteLength);
  assert.equal(packedRegions[0]?.region, "packed-tag");
});

test("wire breaker handles every single-byte bit-flip without throwing", async () => {
  const raw = await captureOpenAlbumFrame();
  const clean = probeCorruptedFrame(raw, false);
  assert.equal(clean.ok, true);
  assert.match(clean.summary, /tokyo-2026/u);

  const packed = packCapnpFrame(raw);
  const cleanPacked = probeCorruptedFrame(packed, true);
  assert.equal(cleanPacked.ok, true);

  for (let i = 0; i < raw.byteLength; i++) {
    const mutated = new Uint8Array(raw);
    mutated[i] = (mutated[i] ?? 0) ^ 0xff;
    const outcome = probeCorruptedFrame(mutated, false);
    assert.equal(typeof outcome.summary, "string");
    assert.ok(outcome.summary.length > 0);
  }
});
