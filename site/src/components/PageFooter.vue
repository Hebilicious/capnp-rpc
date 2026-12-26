<script setup lang="ts" vapor>
import { computed } from "vue";
import { usePage } from "vaporpress/client";
import { docs, repository } from "../nav.ts";

const page = usePage();
const index = computed(() => docs.findIndex((doc) => doc.path === page.value.path));
const previous = computed(() => docs[index.value - 1]);
const next = computed(() => docs[index.value + 1]);
</script>

<template>
  <footer class="page-footer">
    <div>
      <a :href="repository + '/edit/main/site/' + page.file">Edit page ↗</a>
      <a :href="repository + '/issues/new'">Report issue ↗</a>
    </div>
    <nav aria-label="Page navigation">
      <a v-if="previous" :href="previous.path"><span>← Previous</span> {{ previous.shortTitle }}</a>
      <a v-if="next" class="next" :href="next.path"><span>Next →</span> {{ next.shortTitle }}</a>
    </nav>
  </footer>
</template>
