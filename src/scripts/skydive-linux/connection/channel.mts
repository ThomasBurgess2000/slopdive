import { maximumBytes } from "./decoder.mts";
import type { NativeCallbacks } from "./receiver.mts";

// Bind an application channel already selected and owned by the native
// session. Never create a peer, select a channel number or negotiate here.
// The Rust owner's DataChannel::on_message can instead call message(bytes)
// directly. A complete callback is one packet, independent of its binary bit.
export function observeChannel(channel: RTCDataChannel, callbacks: NativeCallbacks, lifetime: AbortSignal) {
  lifetime.throwIfAborted();
  let pending = 0;
  let tail = Promise.resolve();
  const local = new AbortController();
  const signal = AbortSignal.any([lifetime, local.signal]);
  const fail = () => {
    if (!signal.aborted) {
      local.abort();
      callbacks.transportFailed();
    }
  };
  const ready = () => {
    if (!signal.aborted && channel.readyState === "open") callbacks.transportReady();
  };
  function enqueue(work: () => void | Promise<void>) {
    if (signal.aborted) return;
    if (++pending > 64) return fail();
    tail = tail.then(async () => {
      if (!signal.aborted) await work();
    }).catch(fail).finally(() => { pending--; });
  }
  channel.addEventListener("message", ({ data }) => {
    // Preserve ordering across asynchronous Blob reads and the close event.
    // Refuse an oversized allocation before copying anything.
    if (typeof data === "string") {
      if (data.length > maximumBytes) return fail();
      const bytes = new TextEncoder().encode(data);
      enqueue(() => callbacks.message(bytes));
    } else if (data instanceof ArrayBuffer) {
      if (data.byteLength > maximumBytes) return fail();
      const bytes = new Uint8Array(data.slice(0));
      enqueue(() => callbacks.message(bytes));
    } else if (data instanceof Blob) {
      if (data.size > maximumBytes) return fail();
      enqueue(async () => {
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (!signal.aborted) callbacks.message(bytes);
      });
    } else fail();
  }, { signal });
  channel.addEventListener("open", ready, { signal });
  channel.addEventListener("close", () => enqueue(fail), { signal });
  channel.addEventListener("error", fail, { signal });
  if (channel.readyState === "open") ready();
  else if (channel.readyState !== "connecting") fail();
  return () => local.abort();
}
