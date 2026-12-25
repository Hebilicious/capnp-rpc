<script setup lang="ts" vapor>
import { RouterView, usePage } from "vaporpress/client";

const page = usePage();
</script>

<template>
  <a class="skip" href="#content">Skip to content</a>
  <header class="header">
    <a class="brand" href="/"><img src="/favicon.svg" alt="" width="28" height="28">capnp-typescript</a>
    <nav class="nav" aria-label="Primary">
      <a class="nav-link" href="/docs/" :aria-current="page.path === '/docs/' ? 'page' : undefined">Docs</a>
      <a class="nav-link" href="https://www.npmjs.com/package/capnp-typescript">npm</a>
      <a class="nav-link" href="https://github.com/Hebilicious/capnp-typescript">GitHub</a>
    </nav>
  </header>
  <div class="body" :data-home="page.path === '/' ? '' : undefined">
    <aside v-if="page.path === '/docs/'" class="toc" aria-label="On this page">
      <p class="toc-title">On this page</p>
      <a v-for="heading in page.headings" :key="heading.slug" :href="`#${heading.slug}`">{{ heading.title }}</a>
    </aside>
    <main id="content" class="content" tabindex="-1">
      <RouterView />
    </main>
  </div>
  <footer class="footer">
    <a href="https://github.com/Hebilicious/capnp-typescript/blob/main/LICENSE">MIT license</a>
    <a href="https://capnproto.org">Cap'n Proto</a>
    <a href="https://github.com/unjs/capnp-es">capnp-es</a>
    <a href="https://github.com/Hebilicious/capnp-blood">capnp-blood</a>
  </footer>
</template>
