---
title: "capnp-typescript: Cap'n Proto RPC for TypeScript"
description: "Zero-dependency pure TypeScript Cap'n Proto serialization, schema compiler, and Level 1-4 RPC runtime. Runs in browsers, Workers, Deno, Bun, and Node.js."
---

<script setup>
import Breaker from "../src/components/Breaker.vue";
import PipelineDemo from "../src/components/PipelineDemo.vue";
</script>

<section class="screen">

<h1>Cap'n Proto RPC <span>for TypeScript</span></h1>

<p class="lead">
  Zero-dependency pure TypeScript Cap'n Proto wire codec, schema compiler, and Level 1–4 RPC runtime. Zero Node built-ins in the core — runs directly in browsers, Cloudflare Workers, Deno, Bun, and Node.js.
</p>

<div class="cta-row">
  <code class="cta-install">pnpm add capnp-typescript</code>
  <a class="cta-docs" href="/docs/">Read the docs →</a>
</div>

<PipelineDemo />

</section>

<section class="proof">

## Use an answer before it arrives

Both lanes above run the real `capnp-typescript` runtime right in your browser. The sequential lane waits for every round trip. The pipelined lane sends `Bootstrap`, `openAlbum`, and `readPhoto` in a single burst — `album` stands for a capability the server has not returned yet.

```ts mark=pipeline
const gallery = client.bootstrap();
const albumCall = gallery.call(IFACE_GALLERY, 0, (root) => {
  const s = initStructAtPtr(root, new ObjectSize(0, 1));
  s.setText(0, "tokyo-2026");
});
const album = albumCall.pipeline(0);
const photoCall = album.call(IFACE_ALBUM, 0, (root) => {
  const s = initStructAtPtr(root, new ObjectSize(0, 1));
  s.setText(0, "sunset.avif");
});

const photoRes = await photoCall.promise;
```

## Break a wire frame

Networks corrupt bytes and untrusted peers send malformed headers or packed bombs. Click any byte of the live `openAlbum` `Call` frame below, toggle packed framing, inject a segment-count bomb, or truncate the tail to see `capnp-typescript` reject bad frames before allocating oversized buffers.

<Breaker />

</section>
