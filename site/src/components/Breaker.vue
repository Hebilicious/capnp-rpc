<script setup lang="ts" vapor>
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { packCapnpFrame } from "capnp-typescript";
import { annotateCapnpFrame, captureOpenAlbumFrame, probeCorruptedFrame } from "../wire.ts";

const props = defineProps<{ album: string }>();
const raw = shallowRef(new Uint8Array());
const packed = ref(false);
const original = computed(() => packed.value ? packCapnpFrame(raw.value) : raw.value);
const bytes = shallowRef<Uint8Array>(raw.value);
const selected = ref(0);
const annotations = computed(() => annotateCapnpFrame(original.value, packed.value, props.album));
const cells = computed(() => annotations.value.slice(0, bytes.value.length));
const outcome = computed(() => bytes.value.length ? probeCorruptedFrame(bytes.value, packed.value) : undefined);
const regions = computed(() => packed.value
  ? ["packed-tag", "packed-data"]
  : ["segment-table", "root-pointer", "rpc-body", "text-payload"]);

function reset(usePacked = packed.value): void {
  packed.value = usePacked;
  bytes.value = original.value;
  selected.value = 0;
}

async function capture(): Promise<void> {
  const album = props.album;
  const frame = await captureOpenAlbumFrame(album);
  if (album !== props.album) return;
  raw.value = new Uint8Array(frame);
  reset();
}

function flip(index: number): void {
  const next = bytes.value.slice();
  next[index] = (next[index] ?? 0) ^ 0xff;
  bytes.value = next;
  selected.value = index;
}

function segmentBomb(): void {
  if (!raw.value.length) return;
  reset(false);
  const next = raw.value.slice();
  new DataView(next.buffer).setUint32(0, 999, true);
  bytes.value = next;
}

function truncate(): void {
  if (bytes.value.length <= 8) return;
  bytes.value = bytes.value.slice(0, Math.max(8, bytes.value.length - 5));
  selected.value = Math.min(selected.value, bytes.value.length - 1);
}

onMounted(capture);
watch(() => props.album, capture);
</script>

<template>
  <section class="breaker">
    <p class="label">02 / Wire format</p>
    <h2>Break a wire frame</h2>
    <p>Inspect the <code>openAlbum</code> call. Click a byte to invert its bits and see what the decoder accepts.</p>
    <div class="console">
      <div class="toolbar">
        <div class="presets" role="group" aria-label="Wire encoding">
          <button type="button" :aria-pressed="!packed" @click="reset(false)">Unpacked</button>
          <button type="button" :aria-pressed="packed" @click="reset(true)">Packed</button>
        </div>
        <div class="faults">
          <button type="button" @click="segmentBomb">Segment bomb</button>
          <button type="button" @click="truncate">Truncate tail</button>
          <button type="button" @click="reset()">Reset</button>
        </div>
      </div>
      <div class="verdict" :class="{ error: outcome && !outcome.ok }" role="status">
        <strong>{{ !outcome ? 'Decoding' : outcome.ok ? 'Accepted' : 'Rejected · ' + outcome.stage }}</strong>
        <code>{{ outcome?.summary }}</code>
      </div>
      <div class="frame">
        <div class="legend">
          <span v-for="region in regions" :key="region" :data-region="region">{{ region.replace("-", " ") }}</span>
        </div>
        <div class="byte-info">
          <strong>{{ bytes.length }} B</strong>
          <span>0x{{ selected.toString(16).padStart(2, '0') }} · {{ cells[selected]?.label }}</span>
        </div>
        <div class="hex" role="group" aria-label="Frame bytes">
          <button v-for="cell in cells" :key="cell.index" type="button"
            :data-region="cell.region" :aria-pressed="bytes[cell.index] !== original[cell.index]"
            :aria-label="`Invert byte ${cell.index}, ${cell.label}, 0x${bytes[cell.index]?.toString(16).padStart(2, '0')}`"
            @focus="selected = cell.index" @mouseenter="selected = cell.index" @click="flip(cell.index)"
          >{{ bytes[cell.index]?.toString(16).padStart(2, "0") }}</button>
          <div v-if="packed" class="savings">
            <strong>{{ raw.length - original.length }} bytes saved</strong>
            {{ raw.length }} B unpacked → {{ original.length }} B packed
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
