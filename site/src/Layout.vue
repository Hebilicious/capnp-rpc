<script setup lang="ts" vapor>
import { computed, ref, watch } from "vue";
import { RouterView, usePage } from "vaporpress/client";
import { docs, npmPackage, repository } from "./nav.ts";
import PageFooter from "./components/PageFooter.vue";
import TocRail from "./components/TocRail.vue";

const page = usePage();
const inDocs = computed(() => page.value.path.startsWith("/docs/"));
const expanded = ref(false);
watch(() => page.value.path, () => { expanded.value = false; });
</script>

<template>
  <a class="skip" href="#content">Skip to content</a>
  <header class="header">
    <div class="wrap">
      <a class="brand" href="/"><img src="/favicon.svg" alt="" width="32" height="32">capnp-typescript</a>
      <nav aria-label="Primary">
        <a href="/docs/" :aria-current="inDocs ? 'true' : undefined">Docs</a>
        <a :href="npmPackage">npm <span aria-hidden="true">↗</span></a>
        <a :href="repository">GitHub <span aria-hidden="true">↗</span></a>
      </nav>
    </div>
  </header>
  <div class="wrap body" :class="{ docs: inDocs }">
    <nav v-if="inDocs" class="sidebar" aria-label="Documentation" @keydown.esc="expanded = false">
      <p class="label">Documentation</p>
      <button type="button" :aria-expanded="expanded" aria-controls="doc-menu" @click="expanded = !expanded">
        Documentation <span aria-hidden="true">{{ expanded ? '−' : '+' }}</span>
      </button>
      <div id="doc-menu">
        <a v-for="(doc, index) in docs" :key="doc.path" :href="doc.path"
          :aria-current="page.path === doc.path ? 'page' : undefined" @click="expanded = false">
          <span>0{{ index + 1 }}</span>{{ doc.shortTitle }}
        </a>
      </div>
    </nav>
    <main id="content" :class="{ prose: page.path !== '/' }" tabindex="-1">
      <RouterView />
      <PageFooter v-if="inDocs" />
    </main>
    <TocRail v-if="inDocs" />
  </div>
  <footer class="footer">
    <div class="wrap">
      <a class="brand" href="/"><img src="/favicon.svg" alt="" width="25" height="25">capnp-typescript</a>
      <nav aria-label="Resources">
        <a href="/docs/">Docs</a>
        <a href="/llms.txt">llms.txt</a>
        <a :href="repository">GitHub</a>
        <a :href="npmPackage">npm</a>
        <a :href="repository + '/blob/main/LICENSE'">MIT license</a>
        <a href="https://capnproto.org">Cap'n Proto</a>
      </nav>
    </div>
  </footer>
</template>
