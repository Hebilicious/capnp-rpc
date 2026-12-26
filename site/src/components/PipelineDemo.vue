<script setup lang="ts" vapor>
import { onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { runPipelined, runTrueSequential, type PipelineRunResult } from "../wire.ts";

type Mode = PipelineRunResult["mode"];
interface Flight {
  id: number;
  mode: Mode;
  start: number;
  duration: number;
  trips: number;
}

const album = defineModel<string>("album", { required: true });
const latency = ref(60);
const presets = [[10, "Local"], [60, "Regional"], [180, "Ocean"]] as const;
const modes = ["sequential", "pipelined"] as const;
const steps = ["Bootstrap", "openAlbum", "readPhoto"];
const results = ref<Partial<Record<Mode, PipelineRunResult>>>({});
const pulses = shallowRef<{ id: number; mode: Mode; left: string; top: string }[]>([]);
let flights: Flight[] = [];
let serial = 0;
let frame = 0;
let disposed = false;

function trips(mode: Mode): number {
  return results.value[mode]?.roundTrips ?? (mode === "sequential" ? 3 : 1);
}

function animate(now: number): void {
  flights = flights.filter((flight) => now - flight.start < flight.duration * flight.trips);
  pulses.value = flights.map(({ id, mode, start, duration }) => {
    const elapsed = Math.max(0, now - start) / duration;
    const gate = Math.floor(elapsed);
    const progress = elapsed - gate;
    const sequential = mode === "sequential";
    const x = sequential ? (gate + Math.min(progress / 0.78, 1)) / 3 : progress;
    const y = sequential ? gate + Math.max(0, (progress - 0.88) / 0.12) : 0;
    return { id, mode, left: `${100 * x}%`, top: `${20 * Math.min(y, 2)}px` };
  });
  frame = flights.length ? requestAnimationFrame(animate) : 0;
}

async function launch(mode: Mode): Promise<void> {
  const selected = album.value;
  const run = mode === "sequential" ? runTrueSequential : runPipelined;
  const result = await run({ album: selected });
  if (disposed || selected !== album.value) return;
  results.value[mode] = result;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  flights.push({
    id: ++serial,
    mode,
    start: performance.now(),
    duration: 260 + latency.value * 3,
    trips: result.roundTrips,
  });
  if (!frame) frame = requestAnimationFrame(animate);
}

function clearFlights(): void {
  flights = [];
  pulses.value = [];
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

function runBoth(): void {
  for (const mode of modes) void launch(mode);
}

onMounted(runBoth);
watch([album, latency], () => {
  clearFlights();
  runBoth();
});
onUnmounted(() => {
  disposed = true;
  cancelAnimationFrame(frame);
});
</script>

<template>
  <section class="lab">
    <p class="label">01 / Promise pipelining</p>
    <h2>{{ trips('sequential') }} round trips <em>vs 1</em></h2>
    <p>Fetch a photo from an album. Sequential RPC waits for each reply. Cap'n Proto sends all three requests together.</p>
    <div class="console">
      <div class="toolbar">
        <button class="primary" type="button" @click="runBoth"><span class="play"></span>Run both</button>
        <div class="presets" role="group" aria-label="Simulated round-trip time">
          <button v-for="[ms, name] in presets" :key="ms" type="button" :aria-pressed="latency === ms" @click="latency = ms">
            {{ ms }} ms <span>{{ name }}</span>
          </button>
        </div>
        <label class="scenario">
          <span>Scenario</span>
          <select v-model="album">
            <option value="tokyo-2026">tokyo-2026 / sunset.avif</option>
            <option value="forbidden">forbidden / access denied</option>
          </select>
        </label>
      </div>
      <div v-for="mode in modes" :key="mode" class="lane" :class="mode">
        <button type="button" class="launch" :aria-label="mode === 'sequential' ? 'Run sequential RPC' : 'Run promise pipelining'" @click="launch(mode)">
          <span class="play"></span>{{ mode === "sequential" ? "Sequential RPC" : "Promise pipelining" }}
        </button>
        <div class="diagram" :class="{ denied: results[mode]?.errorText }">
          <div v-if="mode === 'sequential'" class="relay">
            <div v-for="(step, i) in steps" :key="step" :style="{ top: i * 20 + 'px' }">
              <span>{{ i + 1 }}. {{ step }}</span>
              <b v-if="i < 2" aria-hidden="true">{{ i === 1 && results[mode]?.errorText ? '×' : '⇄' }}</b>
            </div>
          </div>
          <div v-else class="conduit">
            <span>Bootstrap</span> + <span>openAlbum</span> + <span>readPhoto</span>
          </div>
          <div class="flow" aria-hidden="true">
            <i v-for="pulse in pulses.filter(p => p.mode === mode)" :key="pulse.id" :style="{ left: pulse.left, top: pulse.top }"></i>
          </div>
        </div>
        <div class="time">
          <strong>{{ trips(mode) * latency }} ms</strong>
          {{ trips(mode) }} RTT
        </div>
        <div class="stats">
          <span>{{ results[mode]?.frames.length ?? "–" }} frames</span>
          <span>{{ results[mode]?.totalUnpackedBytes ?? "–" }} B unpacked</span>
          <span>{{ results[mode]?.totalPackedBytes ?? "–" }} B packed</span>
        </div>
        <code class="result" :class="{ error: results[mode]?.errorText }" aria-live="polite">{{ results[mode]?.errorText ?? results[mode]?.photoText ?? "Reading photo…" }}</code>
      </div>
    </div>
    <p class="note">RTT is simulated network latency. The animation slows each trip so you can follow the calls.</p>
  </section>
</template>
