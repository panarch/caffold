import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import type { DrawnRef } from "#components/drawn-refs.js";
import "../(review)/layout.js";
import type { CaffoldTaskReview } from "../(review)/layout.js";

const REVIEW_LIMIT = 6;

/** Keeps each subject's Review in visit order, including the one in the slot. */
export class ReviewCache {
  private readonly bySubject = new Map<string, CaffoldTaskReview>();

  constructor(private readonly slot: DrawnRef<HTMLDivElement>) {}

  get active() {
    return this.slot.value?.querySelector("caffold-task-review") ?? null;
  }

  forSubject(key: string) {
    return this.bySubject.get(key) ?? null;
  }

  show(key: string, liveUpdates: WorkspaceLiveUpdates | null) {
    const slot = this.slot.value;
    if (!key || !slot) return null;

    let review = this.forSubject(key);
    if (review?.parentElement === slot) return review;
    if (!review) {
      review = document.createElement("caffold-task-review");
      review.setLiveUpdates(liveUpdates);
    }
    this.bySubject.delete(key);
    this.bySubject.set(key, review);
    slot.replaceChildren(review);

    if (this.bySubject.size > REVIEW_LIMIT) {
      const oldest = this.bySubject.keys().next().value;
      if (oldest !== undefined) this.bySubject.delete(oldest);
    }
    return review;
  }

  deactivate() {
    this.active?.remove();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null) {
    for (const review of this.bySubject.values()) {
      review.setLiveUpdates(liveUpdates);
    }
  }

  clear() {
    this.deactivate();
    this.bySubject.clear();
  }
}
