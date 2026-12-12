function bindInput(target, origin) {
  if (location.origin !== origin || window !== top) return null;

  function editable(field) {
    return (
      field instanceof HTMLInputElement &&
      field.type === "password" &&
      !field.matches(":disabled") &&
      !field.readOnly &&
      field.getClientRects().length &&
      getComputedStyle(field).visibility === "visible"
    );
  }

  if (target.kind === "password") {
    function resolve(selector) {
      const fields = document.querySelectorAll(selector);
      return fields.length === 1 ? fields[0] : null;
    }

    const fields = target.selectors.map(resolve);
    if (!fields.every(editable) || new Set(fields).size !== fields.length) {
      return null;
    }

    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;

    return {
      apply(value) {
        const valid = () =>
          location.origin === origin &&
          fields.every((field, i) => resolve(target.selectors[i]) === field);

        if (!valid()) return "expired";
        if (!fields.every(editable)) return "failed";

        for (const [i, field] of fields.entries()) {
          if (!valid() || !editable(field)) return i ? "incomplete" : "expired";
          setter.call(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
          field.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return "applied";
      },
    };
  }

  // Keep the original controls. Some sites reuse a button and change its digit.
  const at = (p) =>
    document
      .elementFromPoint(p.x, p.y)
      ?.closest('button,input[type="button"],[role="button"]');
  const buttons = target.keys.map(at);
  if (
    buttons.some((b) => !(b instanceof HTMLElement)) ||
    new Set(buttons).size !== 10
  ) {
    return null;
  }

  function readDigit(button) {
    const text =
      button instanceof HTMLInputElement ? button.value : button.innerText;
    const label = text.trim() || button.getAttribute("aria-label")?.trim();
    return /^[0-9]$/.test(label) ? label : null;
  }

  const digits = buttons.map(readDigit);
  if (digits.some((digit, i) => digit !== null && digit !== String(i))) {
    return null;
  }

  return {
    apply(digit) {
      if (
        location.origin !== origin ||
        !buttons.every(
          (b, i) =>
            at(target.keys[i]) === b &&
            readDigit(b) === digits[i] &&
            !b.matches(':disabled,[aria-disabled="true"]'),
        )
      ) {
        return "expired";
      }

      buttons[digit].click();
      return "applied";
    },
  };
}
