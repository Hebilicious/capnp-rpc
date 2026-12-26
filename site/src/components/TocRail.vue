<script setup lang="ts" vapor>
import { computed, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { usePage } from "vaporpress/client";

function measureRail(list: HTMLElement) {
  const commands: string[] = [];
  const spans = new Map<string, { top: number; bottom: number }>();
  for (const link of list.querySelectorAll("a")) {
    const x = link.dataset.level === "3" ? 14 : 2;
    const top = link.offsetTop + 6;
    const bottom = link.offsetTop + link.offsetHeight - 6;
    commands.push(`${commands.length === 0 ? "M" : "L"}${x} ${top}V${bottom}`);
    spans.set(link.hash.slice(1), { top, bottom });
  }
  return { path: commands.join(" "), spans, height: list.offsetHeight };
}

const page = usePage();
const headings = computed(() => page.value.headings.filter(({ level }) => level === 2 || level === 3));
const list = useTemplateRef<HTMLElement>("list");
const rail = shallowRef<ReturnType<typeof measureRail>>();
const active = ref("");
const clip = computed(() => {
  const span = rail.value?.spans.get(active.value);
  return span && rail.value ? `inset(${span.top}px 0 ${rail.value.height - span.bottom}px 0)` : "inset(100%)";
});

function track(): void {
  let current = headings.value[0]?.slug ?? "";
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 1;
  for (const { slug } of headings.value) {
    const heading = document.getElementById(slug);
    if (heading && heading.getBoundingClientRect().top > 112 && !atEnd) break;
    current = slug;
  }
  active.value = current;
}

function measure(): void {
  if (list.value) rail.value = measureRail(list.value);
  track();
}

let observer: ResizeObserver | undefined;
onMounted(() => {
  measure();
  observer = new ResizeObserver(measure);
  if (list.value) observer.observe(list.value);
  window.addEventListener("scroll", track, { passive: true });
});
watch(headings, measure, { flush: "post" });
onUnmounted(() => {
  observer?.disconnect();
  window.removeEventListener("scroll", track);
});
</script>

<template>
  <nav class="toc" aria-label="On this page">
    <p class="label">On this page</p>
    <div ref="list">
      <svg v-if="rail" width="18" :height="rail.height" aria-hidden="true" fill="none" stroke-linecap="round">
        <path :d="rail.path" stroke="var(--line)" stroke-width="2"/>
        <path :d="rail.path" stroke="var(--accent)" stroke-width="3" :style="{ clipPath: clip }"/>
      </svg>
      <a v-for="heading in headings" :key="heading.slug" :href="'#' + heading.slug"
        :data-level="heading.level" :aria-current="active === heading.slug ? 'location' : undefined">{{ heading.title }}</a>
    </div>
  </nav>
</template>
