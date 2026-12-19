import type { Presentation } from "./receiver.mts";

// Use a dedicated plain-text element in the approved companion window. Its
// owner controls placement. No HTML, cursor, keyboard or tool path exists.
// Receipts and task markers are independent of the last visible operation.
export function passiveText(surface: Pick<HTMLElement, "textContent">) {
  let visible: string | undefined;
  return (event: Presentation) => {
    switch (event.kind) {
      case "preview":
      case "content":
        visible = event.id;
        surface.textContent = event.text;
        break;
      case "retire":
        if (visible !== event.id) break;
        visible = undefined;
        surface.textContent = "";
        break;
      case "clear":
        visible = undefined;
        surface.textContent = "";
    }
  };
}
