import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // These packages ship native binaries or ONNX assets. Bundling them breaks the
  // runtime resolution of their `.node` / `.wasm` files, so keep them external and
  // let Node `require` them from node_modules at run time.
  serverExternalPackages: [
    "@lancedb/lancedb",
    "apache-arrow",
    "@huggingface/transformers",
    "onnxruntime-node",
    "@napi-rs/canvas",
    "pdfjs-dist",
    "sharp",
  ],
  experimental: {
    // Retrieval + a full model round trip can exceed the default body/stream budget.
    proxyTimeout: 300_000,
  },
};

export default nextConfig;
