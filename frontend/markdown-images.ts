import { imageUrl, taskImageUrl } from "./api.js";
import { fetchInChunks } from "./chunked-fetch.js";
import { directionalValue, message } from "./localization.js";
import { copy } from "./markdown-images.locale.js";
import "./components/loading-text.js";

// An image starts fetching when it comes this close to view, as a
// conversation thumbnail does. `scrollMargin` is newer than TypeScript's DOM
// types.
const NEARBY_MARGIN = "2500px 0px";
const NEARBY_IMAGES: IntersectionObserverInit & { scrollMargin: string } = {
  rootMargin: NEARBY_MARGIN,
  scrollMargin: NEARBY_MARGIN,
};

// The natural size of each workspace image drawn lately, shared by every
// preview in the page. Drawing the same Markdown again holds each image's
// place at that size before its file arrives, so the restored reading position
// stays put.
const drawnImageSizes = new Map<string, { width: number; height: number }>();
const DRAWN_IMAGE_SIZE_LIMIT = 500;

// The Markdown file's folder and the Task root, both from the workspace root.
export interface MarkdownImages {
  folder?: string;
  root?: string;
}

interface FetchedImage {
  // Null once the image has decoded and only its object URL is held.
  fetching: AbortController | null;
  objectUrl: string;
}

// Resolve the address while the original picture is still in a template.
// Only a freshly made image, with a local blob as its source, reaches the page.
export function markdownImage(
  source: Element,
  context: MarkdownImages | { taskRoot: string | null } | null,
) {
  const url = context && localImageUrl(source.getAttribute("src"), context);
  return url ? imageSlot(source, url) : imagePlaceholder(source);
}

export function localizeMarkdownImages(body: HTMLElement) {
  for (const placeholder of body.querySelectorAll<HTMLElement>(
    ".markdown-preview-image-placeholder",
  )) {
    labelImagePlaceholder(placeholder);
  }
  for (const loading of body.querySelectorAll(
    ".markdown-preview-image > caffold-loading-text",
  )) {
    loading.textContent = message(copy.loadingImage);
  }
}

// Each Markdown body owns its observer and the copies of its images. After a
// stream update only removed slots release their work. A detached body can
// show its slots again when it reconnects.
export class MarkdownImageLoader {
  private observer: IntersectionObserver | null = null;
  private readonly slots = new Map<HTMLElement, FetchedImage | null>();

  watch(body: HTMLElement | undefined, active = true) {
    if (!body?.isConnected) return;
    // A hidden conversation keeps only its drawn pictures. The other slots
    // start observing again when the same conversation is shown.
    if (!active) this.observer?.disconnect();
    for (const [slot, record] of this.slots) {
      if (!body.contains(slot) || (!active && record?.fetching !== null)) {
        this.observer?.unobserve(slot);
        this.release(slot, record);
        this.slots.delete(slot);
      }
    }

    if (!active) return;
    for (const slot of body.querySelectorAll<HTMLElement>(
      ".markdown-preview-image",
    )) {
      if (this.slots.has(slot)) continue;
      this.observer ??= new IntersectionObserver(
        (entries) => this.fetchNearbyImages(entries),
        NEARBY_IMAGES,
      );
      this.slots.set(slot, null);
      this.observer.observe(slot);
    }
  }

  releaseAll() {
    this.observer?.disconnect();
    for (const [slot, record] of this.slots) this.release(slot, record);
    this.slots.clear();
  }

  private release(slot: HTMLElement, record: FetchedImage | null) {
    if (!record) return;
    record.fetching?.abort();
    if (record.objectUrl) URL.revokeObjectURL(record.objectUrl);
    const image = slot.querySelector("img");
    if (image) {
      image.removeAttribute("src");
      image.hidden = true;
      const button = image.closest("button");
      if (button) button.hidden = true;
    }
    const loading = slot.querySelector<HTMLElement>(
      ":scope > caffold-loading-text",
    );
    if (loading) loading.hidden = false;
  }

  private fetchNearbyImages(entries: IntersectionObserverEntry[]) {
    for (const { target, isIntersecting } of entries) {
      const slot = target as HTMLElement;
      if (!isIntersecting || this.slots.get(slot) !== null) continue;
      this.observer?.unobserve(slot);
      const image = slot.querySelector("img");
      if (image) void this.fetchImage(slot, image);
    }
  }

  private async fetchImage(slot: HTMLElement, image: HTMLImageElement) {
    const url = slot.dataset.imageUrl ?? "";
    const fetching = new AbortController();
    const record: FetchedImage = { fetching, objectUrl: "" };
    this.slots.set(slot, record);
    try {
      const { file } = await fetchInChunks(url, { signal: fetching.signal });
      if (this.slots.get(slot) !== record) return;
      record.objectUrl = URL.createObjectURL(file);
      image.src = record.objectUrl;
      await image.decode();
    } catch {
      if (this.slots.get(slot) !== record) return;
      this.release(slot, record);
      this.slots.delete(slot);
      // Keep the slot so a paragraph still being written can retain this
      // result without requesting the failed file on every addition.
      slot.className = "";
      delete slot.dataset.reserved;
      slot.replaceChildren(imagePlaceholder(image));
      return;
    }

    if (this.slots.get(slot) !== record) return;
    record.fetching = null;
    rememberDrawnSize(url, image);
    image.hidden = false;
    const button = image.closest("button");
    if (button) button.hidden = false;
    const loading = slot.querySelector<HTMLElement>(
      ":scope > caffold-loading-text",
    );
    if (loading) loading.hidden = true;
    delete slot.dataset.reserved;
    slot.classList.remove("markdown-image-reserved");
  }
}

// A document reads / from the Task root. In conversation an agent can
// name an absolute file under the server's configured filesystem root.
function localImageUrl(
  source: string | null,
  context: MarkdownImages | { taskRoot: string | null },
) {
  const address = (source ?? "").trim().split(/[?#]/, 1)[0];
  if (
    !address ||
    address.startsWith("//") ||
    /^[a-z][a-z\d+.-]*:/i.test(address)
  )
    return "";
  let path: string;
  try {
    path = decodeURIComponent(address);
  } catch {
    return "";
  }
  if (path.startsWith("//") || path.includes("\0")) return "";

  const absolute = path.startsWith("/");
  if ("taskRoot" in context && absolute) return taskImageUrl(path);
  const base =
    "taskRoot" in context
      ? context.taskRoot
      : ((absolute ? context.root : context.folder) ?? "");
  if (base === null) return "";

  const parts: string[] = [];
  for (const part of `${base}/${path}`.split("/")) {
    if (part === "..") {
      if (!parts.length) return "";
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.length ? imageUrl(parts.join("/")) : "";
}

function imagePlaceholder(image: Element) {
  const placeholder = document.createElement("span");
  placeholder.className = "markdown-preview-image-placeholder";
  placeholder.dataset.imageAlt = (image.getAttribute("alt") ?? "").trim();
  labelImagePlaceholder(placeholder);
  return placeholder;
}

function labelImagePlaceholder(placeholder: HTMLElement) {
  const alt = placeholder.dataset.imageAlt;
  placeholder.textContent = alt
    ? message(copy.imageAlt, { alt: directionalValue(alt) })
    : message(copy.image);
}

// A fresh picture with only what describes and sizes it, kept hidden behind
// its loading phrase until its file is fetched. A size known before then
// holds the picture's place.
function imageSlot(source: Element, url: string) {
  const slot = document.createElement("span");
  slot.className = "markdown-preview-image";
  slot.dataset.imageUrl = url;
  const image = document.createElement("img");
  for (const name of ["alt", "title"]) {
    const value = source.getAttribute(name);
    if (value !== null) {
      image.setAttribute(name, value);
    }
  }
  for (const name of ["width", "height"]) {
    const value = `${source.getAttribute(name) ?? ""}`.trim();
    if (/^\d+$/.test(value) && Number(value) > 0) {
      image.setAttribute(name, value);
    }
  }

  const drawn = drawnImageSizes.get(url);
  const width = Number(image.getAttribute("width")) || drawn?.width;
  const ratio = drawn
    ? `${drawn.width} / ${drawn.height}`
    : image.hasAttribute("height") &&
      `${width} / ${image.getAttribute("height")}`;
  if (width && ratio) {
    slot.dataset.reserved = "";
    slot.classList.add("markdown-image-reserved");
    slot.style.setProperty("--markdown-image-width", `${width}px`);
    slot.style.setProperty("--markdown-image-ratio", ratio);
  }

  image.hidden = true;
  const loading = document.createElement("caffold-loading-text");
  loading.className = "markdown-image-loading";
  loading.textContent = message(copy.loadingImage);
  slot.append(image, loading);
  return slot;
}

function rememberDrawnSize(url: string, image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight) {
    return;
  }
  drawnImageSizes.delete(url);
  drawnImageSizes.set(url, {
    width: image.naturalWidth,
    height: image.naturalHeight,
  });
  if (drawnImageSizes.size > DRAWN_IMAGE_SIZE_LIMIT) {
    const oldest = drawnImageSizes.keys().next().value;
    if (oldest !== undefined) {
      drawnImageSizes.delete(oldest);
    }
  }
}
