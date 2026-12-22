import { type CSSResultGroup, LitElement } from "lit";
import { warmIcons } from "./components/icons.js";
import { localeChanges } from "./localization.js";
import { addShadowRoot, removeShadowRoot } from "./shadow-roots.js";

import baseStyles from "./caffold-element/base.css.js";

/**
 * A Caffold component that renders into an open shadow root. Its styles begin
 * with the base rules every component's elements take, which the document
 * takes through `styles.css`, and its root joins the document's shadow roots
 * while it is connected. It renders again when the display language changes
 * and when the icons, which load after the first render, arrive.
 */
export class CaffoldElement extends LitElement {
  private previousDefaultName: string | null = null;

  protected get defaultAccessibleName(): string | null {
    return null;
  }

  // A renderer that creates its own DOM can relabel that content in place.
  protected updateLocalizedContent?(): void;

  private readonly displayLocaleChanged = () => {
    const name = this.defaultAccessibleName;
    if (name !== null) {
      const current = this.getAttribute("aria-label");
      if (current === null || current === this.previousDefaultName) {
        this.setAttribute("aria-label", name);
      }
      this.previousDefaultName = name;
    }
    this.updateLocalizedContent?.();
    this.requestUpdate();
  };

  private readonly iconsArrived = () => this.requestUpdate();

  protected static override finalizeStyles(styles?: CSSResultGroup) {
    return LitElement.finalizeStyles([baseStyles, styles ?? []]);
  }

  override connectedCallback() {
    super.connectedCallback();
    localeChanges.addEventListener("change", this.displayLocaleChanged);
    this.displayLocaleChanged();
    window.addEventListener("caffold:icons-ready", this.iconsArrived);
    void warmIcons();
    if (this.shadowRoot) {
      addShadowRoot(this.shadowRoot);
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    localeChanges.removeEventListener("change", this.displayLocaleChanged);
    window.removeEventListener("caffold:icons-ready", this.iconsArrived);
    if (this.shadowRoot) {
      removeShadowRoot(this.shadowRoot);
    }
  }
}
