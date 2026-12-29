// A capture of the whole page, panel and view, as `vitrall check` leaves it (or as a step has it), posted beside the
// render for the gpu gate, which checks them (tools/gate_checks/check_images.py). The browser's
// own tab capture: headless Edge, started with --auto-accept-this-tab-capture, gives its tab with no user gesture.
// It adds no key to the report and logs no step; a capture that cannot be made throws.
import { api } from "../net/api.ts";
import { nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";

/** What a step's own capture may be called: letters, digits, - and _. */
const CAPTURE_NAME = /^[A-Za-z0-9_-]+$/;

/** How long the tab's stream may take to give its first frame before the capture fails. */
const FRAME_TIMEOUT_MS = 10_000;

/** How long the page may take to get its size back once the capture has stopped, before the capture fails. */
const SIZE_TIMEOUT_MS = 10_000;

/**
 * Wait until the window is width x height again, and the view's canvas resized to it (its ResizeObserver, a frame
 * later): while the tab is captured the browser's bar saying so takes the top of the window, and the view measured
 * after the capture (the report's canvas, on_screen and targets) must be the view as it was before it.
 */
async function sizeBack(width: number, height: number): Promise<void> {
  const started = performance.now();
  while (window.innerWidth !== width || window.innerHeight !== height) {
    if (performance.now() - started > SIZE_TIMEOUT_MS) {
      throw new Error(`the page is ${window.innerWidth}x${window.innerHeight} after its capture, not ${width}x${height}`);
    }
    await nextFrames(1);
  }
  await nextFrames(2);
}

/** The tab as it is now, one frame of its own capture, encoded as PNG; the window's size put back afterwards. */
async function captureTab(): Promise<Blob> {
  const { innerWidth: width, innerHeight: height } = window;
  const png = await captureFrame();
  await sizeBack(width, height);
  return png;
}

/** One frame of the tab's own capture, encoded as PNG; the capture stopped afterwards. */
async function captureFrame(): Promise<Blob> {
  // preferCurrentTab is Chromium's: offered first, the page's own tab is what --auto-accept-this-tab-capture accepts.
  // The page's size is asked for: with `video: true` alone, Edge gives the tab 800 pixels wide.
  const dpr = window.devicePixelRatio || 1;
  const size = { width: { ideal: Math.round(window.innerWidth * dpr) },
    height: { ideal: Math.round(window.innerHeight * dpr) } };
  const options = { video: size, preferCurrentTab: true };
  const stream = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
  const video = document.createElement("video");
  try {
    video.muted = true;
    video.srcObject = stream;
    // Playback and the first frame share one timeout, both observed at once: a stream that stalls (play() never
    // settling, or no frame coming) fails the capture instead of leaving it pending.
    const loaded = new Promise<void>((resolve) => {
      video.addEventListener("loadeddata", () => resolve(), { once: true });
    });
    await withTimeout(Promise.all([video.play(), loaded]), FRAME_TIMEOUT_MS, "the tab's capture gave no frame");
    // The stream's first frames can be scaled down (half the page's size): wait for frames as large as the page, but
    // for a pixel. The browser's bar, once up, leaves the page 719 pixels high, and a video's sides are even: 718.
    const started = performance.now();
    while (video.videoWidth < window.innerWidth - 1 || video.videoHeight < window.innerHeight - 1) {
      if (performance.now() - started > FRAME_TIMEOUT_MS) {
        throw new Error(`the tab's capture is ${video.videoWidth}x${video.videoHeight}, not the page's `
          + `${window.innerWidth}x${window.innerHeight}`);
      }
      await nextFrames(1);
    }
    // A frame or two more, so that the frame drawn is the page as it is now.
    await nextFrames(2);
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) throw new Error("the tab's capture has no size");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas to draw the tab's capture on");
    context.drawImage(video, 0, 0, width, height);
    video.srcObject = null;
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("the tab's capture gave no PNG"))),
        "image/png");
    });
  } finally {
    video.srcObject = null;
    for (const track of stream.getTracks()) track.stop();
  }
}

/** `promise`, or a failure with `message` if it has not settled within `ms`; the timer cleared either way. */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Capture the whole page as it is, panel and view, and post it as `<check>-page` (check-page.png), or, given a name,
 * as `<check>-page-<name>` (letters, digits, - and _): a step's capture of its own state. The gate keeps six at most
 * in all. The page paints its state first. Throws if the capture cannot be made or posted.
 */
export async function postPageCapture(ctx: CheckCtx, name?: string): Promise<void> {
  if (name !== undefined && !CAPTURE_NAME.test(name)) {
    throw new Error(`page capture name ${JSON.stringify(name)}: letters, digits, - and _ only`);
  }
  await nextFrames(2);
  const png = await captureTab();
  const image = name === undefined ? `${ctx.check}-page` : `${ctx.check}-page-${name}`;
  const response = await api(`/api/image/${image}`, { method: "POST", body: png });
  if (!response.ok) throw new Error(`posting the page capture ${image}: ${response.status}`);
}
