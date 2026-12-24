<script setup lang="ts">
import { onMounted, ref } from "vue";
import { runPipelined, runTrueSequential } from "../wire.ts";
import type { PipelineRunResult } from "../wire.ts";

const latencyMs = ref(60);
const running = ref(false);
const seqResult = ref<PipelineRunResult | null>(null);
const pipeResult = ref<PipelineRunResult | null>(null);
const seqStep = ref(0);
const pipeStep = ref(0);

async function runRace(): Promise<void> {
  if (running.value) return;
  running.value = true;
  seqStep.value = 0;
  pipeStep.value = 0;

  const [seq, pipe] = await Promise.all([
    runTrueSequential(),
    runPipelined(),
  ]);
  seqResult.value = seq;
  pipeResult.value = pipe;

  const stepDelay = Math.max(80, Math.min(400, latencyMs.value * 3));
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  const pipeAnim = (async () => {
    await wait(stepDelay);
    pipeStep.value = 1;
  })();

  const seqAnim = (async () => {
    await wait(stepDelay);
    seqStep.value = 1;
    await wait(stepDelay);
    seqStep.value = 2;
    await wait(stepDelay);
    seqStep.value = 3;
  })();

  await Promise.all([pipeAnim, seqAnim]);
  running.value = false;
}

onMounted(() => {
  void runRace();
});
</script>

<template>
  <div class="demo-panel">
    <div class="demo-toolbar">
      <button type="button" class="btn-primary" :disabled="running" @click="runRace">
        {{ running ? "Running live RPC..." : "Run live RPC race" }}
      </button>
      <label class="latency-control">
        <span>Simulated RTT: <strong>{{ latencyMs }} ms</strong></span>
        <input v-model.number="latencyMs" type="range" min="10" max="200" step="10">
      </label>
    </div>

    <div class="lanes">
      <div class="lane">
        <div class="lane-head">
          <span class="lane-title">Sequential RPC</span>
          <span class="badge-muted">{{ seqResult ? `${seqResult.roundTrips} RTT · ${seqResult.roundTrips * latencyMs} ms` : "3 RTT" }}</span>
        </div>
        <div class="track">
          <div class="bar bar-seq" :style="{ width: `${(seqStep / 3) * 100}%` }" />
        </div>
        <ol class="frame-list">
          <li :data-done="seqStep >= 1 ? 'true' : undefined">RTT 1: <code>Bootstrap</code> → wait for gallery</li>
          <li :data-done="seqStep >= 2 ? 'true' : undefined">RTT 2: <code>openAlbum("tokyo-2026")</code> → wait for album</li>
          <li :data-done="seqStep >= 3 ? 'true' : undefined">RTT 3: <code>readPhoto("sunset.avif")</code> → <code>{{ seqResult?.photoText ?? "..." }}</code></li>
        </ol>
      </div>

      <div class="lane lane-pipe">
        <div class="lane-head">
          <span class="lane-title">Promise Pipelining</span>
          <span class="badge-ok">{{ pipeResult ? `${pipeResult.roundTrips} RTT · ${pipeResult.roundTrips * latencyMs} ms` : "1 RTT" }}</span>
        </div>
        <div class="track">
          <div class="bar bar-pipe" :style="{ width: `${pipeStep * 100}%` }" />
        </div>
        <ol class="frame-list">
          <li :data-done="pipeStep >= 1 ? 'true' : undefined">
            RTT 1 burst: <code>Bootstrap</code> + <code>openAlbum()</code> + <code>album.pipeline(0).call(readPhoto)</code> → <code>{{ pipeResult?.photoText ?? "..." }}</code>
          </li>
        </ol>
      </div>
    </div>

    <div v-if="pipeResult" class="wire-summary">
      <span>Live wire frames: <strong>{{ pipeResult.frames.length }}</strong></span>
      <span>Unpacked: <strong>{{ pipeResult.totalUnpackedBytes }} B</strong></span>
      <span>Packed: <strong>{{ pipeResult.totalPackedBytes }} B</strong> ({{ Math.round((1 - pipeResult.totalPackedBytes / pipeResult.totalUnpackedBytes) * 100) }}% smaller)</span>
    </div>
  </div>
</template>
