<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { packCapnpFrame } from "capnp-typescript";
import { captureOpenAlbumFrame, probeCorruptedFrame } from "../wire.ts";
import type { CorruptFrameOutcome } from "../wire.ts";

const baseline = ref<Uint8Array>(new Uint8Array(0));
const current = ref<Uint8Array>(new Uint8Array(0));
const packed = ref(false);
const flipped = ref<Set<number>>(new Set());

const outcome = computed<CorruptFrameOutcome>(() => {
  if (current.value.byteLength === 0) {
    return { ok: true, stage: "accepted", summary: "Loading live Call frame..." };
  }
  return probeCorruptedFrame(current.value, packed.value);
});

const hexBytes = computed(() => Array.from(current.value, (b) => b.toString(16).padStart(2, "0")));

function reset(usePacked = packed.value): void {
  packed.value = usePacked;
  flipped.value = new Set();
  if (baseline.value.byteLength === 0) return;
  current.value = usePacked ? packCapnpFrame(baseline.value) : new Uint8Array(baseline.value);
}

function toggleByte(index: number): void {
  const next = new Uint8Array(current.value);
  next[index] = (next[index] ?? 0) ^ 0xff;
  current.value = next;
  const set = new Set(flipped.value);
  if (set.has(index)) set.delete(index);
  else set.add(index);
  flipped.value = set;
}

function injectSegmentBomb(): void {
  packed.value = false;
  const next = new Uint8Array(baseline.value);
  const view = new DataView(next.buffer);
  view.setUint32(0, 999, true);
  current.value = next;
  flipped.value = new Set([0, 1, 2, 3]);
}

function truncateTail(): void {
  if (current.value.byteLength <= 8) return;
  current.value = current.value.slice(0, current.value.byteLength - 5);
}

onMounted(async () => {
  baseline.value = await captureOpenAlbumFrame();
  reset(false);
});
</script>

<template>
  <div class="breaker-panel">
    <div class="breaker-toolbar">
      <button type="button" class="btn-chip" :data-active="!packed ? 'true' : undefined" @click="reset(false)">Unpacked</button>
      <button type="button" class="btn-chip" :data-active="packed ? 'true' : undefined" @click="reset(true)">Packed</button>
      <button type="button" class="btn-chip" @click="injectSegmentBomb">Segment bomb</button>
      <button type="button" class="btn-chip" @click="truncateTail">Truncate tail</button>
      <button type="button" class="btn-chip" @click="reset(packed)">Reset</button>
    </div>

    <div class="hex-grid" role="group" aria-label="Wire bytes (click any byte to invert its bits)">
      <button
        v-for="(hex, idx) in hexBytes"
        :key="idx"
        type="button"
        class="hex-cell"
        :data-flipped="flipped.has(idx) ? 'true' : undefined"
        :title="`Byte ${idx} (0x${hex}) — click to flip bits`"
        @click="toggleByte(idx)"
      >
        {{ hex }}
      </button>
    </div>

    <div class="breaker-status" :data-ok="outcome.ok ? 'true' : 'false'">
      <span class="status-pill">{{ outcome.ok ? outcome.stage.toUpperCase() : `REJECTED (${outcome.stage.toUpperCase()})` }}</span>
      <code>{{ outcome.summary }}</code>
    </div>
  </div>
</template>
