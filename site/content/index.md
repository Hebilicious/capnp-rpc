---
title: "Cap'n Proto for TypeScript"
description: "Zero-dependency Cap'n Proto serialization, schema compiler, and Level 1–4 RPC in pure TypeScript. Runs in browsers, Workers, Deno, Bun, and Node.js."
---

<script setup>
import { ref } from "vue";
import Breaker from "../src/components/Breaker.vue";
import PipelineDemo from "../src/components/PipelineDemo.vue";
const album = ref("tokyo-2026");
</script>

<section class="hero">
  <div>
    <p class="label">capnp-typescript <span>v%CAPNP_TYPESCRIPT_VERSION%</span></p>
    <h1>Cap'n Proto <br>for <em>TypeScript</em></h1>
    <p class="lead">Zero-dependency serialization, schema compiler and Level 1–4 RPC. Runs in browsers, Workers, Deno, Bun and Node.js.</p>
    <div class="actions">
      <button type="button" class="install" aria-label="Copy install command"><code>pnpm add capnp-typescript</code><span aria-live="polite"></span></button>
      <a class="primary" href="/docs/">Read the docs →</a>
    </div>
  </div>
  <img src="/stack.svg" width="580" height="430" alt="TypeScript over 64-bit words and the Cap'n Proto wire format">
</section>

<PipelineDemo v-model:album="album" />

<section class="example">
<div>

## Use an answer before it arrives

`albumCall.pipeline(0)` addresses the album capability in the first pointer slot of a future answer. Send `readPhoto` now and await the photo directly.

[Explore RPC pipelining →](/docs/rpc/#pipelining-and-cancellation)

</div>

```ts mark=pipeline
const gallery = client.bootstrap();
const albumCall = gallery.call(IFACE_GALLERY, 0, openAlbum);
const album = albumCall.pipeline(0);
const photoCall = album.call(IFACE_ALBUM, 0, readPhoto);
const photo = await photoCall.promise;
```

</section>

<Breaker :album="album" />

<section class="architecture">
  <p class="label">03 / Documentation</p>
  <h2>Inside the package</h2>
  <div class="map">
    <a href="/docs/wire/"><strong>Wire &amp; packing ↗</strong> Read and encode multi-segment messages.</a>
    <a href="/docs/compiler/"><strong>Schema compiler ↗</strong> Generate typed clients and servers from schemas.</a>
    <a href="/docs/rpc/"><strong>RPC Levels 1–4 ↗</strong> Pipeline calls, persist and hand off capabilities.</a>
  </div>
  <p>Every frame above runs live in your browser with zero-dependency <code>capnp-typescript</code>.</p>
</section>
