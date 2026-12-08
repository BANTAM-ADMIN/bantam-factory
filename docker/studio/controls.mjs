import { randomBytes } from "node:crypto";

const roles = new Set([
  "button", "checkbox", "combobox", "DisclosureTriangle", "link", "listbox",
  "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio",
  "searchbox", "slider", "spinbutton", "switch", "tab", "textbox", "treeitem",
]);
const pageSize = 48;
const disabled = node => node.properties?.some(p => p.name === "disabled" && p.value?.value === true);

// This runs in the target's document. Check the topmost hit inside each enclosing shadow root.
function visibleCenter(focusText) {
  const rect = this.getBoundingClientRect();
  const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
  if (right <= left || bottom <= top) return null;
  const x = (left + right) / 2, y = (top + bottom) / 2;
  for (let target = this; target;) {
    const root = target.getRootNode();
    if (!target.contains(root.elementFromPoint(x, y))) return null;
    target = root.host;
  }
  if (focusText) {
    const editable = this.isContentEditable || this instanceof HTMLTextAreaElement ||
      (this instanceof HTMLInputElement && ["text", "search", "email", "url", "tel", "password", "number"].includes(this.type));
    if (!editable || this.readOnly || this.matches(":disabled"))
      throw Error("The named control cannot accept text");
    this.focus({ preventScroll: true });
    if (this.getRootNode().activeElement !== this) throw Error("The named control could not receive focus");
  }
  return { x, y };
}

export class StudioControls {
  constructor(send) {
    this.send = send;
    this.prefix = randomBytes(3).toString("hex");
    this.revision = 0;
    this.targets = new Map();
  }

  clear() {
    this.targets.clear();
  }

  async snapshot(offset = 0) {
    this.clear();
    this.revision++;
    const { nodes } = await this.send("Accessibility.getFullAXTree");
    const controls = nodes.filter(n => !n.ignored && n.backendDOMNodeId && roles.has(n.role?.value));
    const items = controls.slice(offset, offset + pageSize).map((node, index) => {
      const role = node.role.value, name = node.name?.value ?? "";
      const item = { role, name: name.slice(0, 160) };
      if (disabled(node)) item.disabled = true;
      else {
        item.ref = this.prefix + "-" + this.revision + "." + (index + offset + 1);
        this.targets.set(item.ref, { backendNodeId: node.backendDOMNodeId, role, name });
      }
      for (const prop of node.properties ?? []) {
        if (["checked", "pressed", "selected", "expanded"].includes(prop.name)) item[prop.name] = prop.value.value;
      }
      return item;
    });
    const end = offset + items.length;
    return { items, total: controls.length, nextOffset: end < controls.length ? end : null };
  }

  async resolveTarget(ref, focusText = false) {
    const target = this.targets.get(ref);
    if (!target) throw Error("Unknown or stale control reference.");
    const { backendNodeId } = target;
    let objectId;
    try {
      await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      const { nodes } = await this.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false });
      const node = nodes.find(n => n.backendDOMNodeId === backendNodeId);
      if (!node || node.ignored || disabled(node) || node.role?.value !== target.role || (node.name?.value ?? "") !== target.name)
        throw Error("The control has changed or is disabled");
      const { object } = await this.send("DOM.resolveNode", { backendNodeId });
      objectId = object.objectId;
      const { result, exceptionDetails } = await this.send("Runtime.callFunctionOn", {
        objectId, functionDeclaration: visibleCenter.toString(), arguments: [{ value: focusText }], returnByValue: true,
      });
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description?.split("\n")[0] || exceptionDetails.text);
      if (!result.value) throw Error("The control is covered or outside the viewport");
      return result.value;
    } finally {
      if (objectId) await this.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }
}
