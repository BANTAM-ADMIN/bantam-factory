// Workflow management stays off the model path. Only the selected text is
// copied to the draft, and only a normal Send submits that draft.
export function setup({ $, api, closeDialogs, toast, currentChat }) {
  let workflowRequest = 0;
  function workflowStatus(message, error = false) {
    $("workflowStatus").textContent = message;
    $("workflowStatus").classList.toggle("error", error);
  }
  function workflowForm(item, text = "") {
    const saved = !!item;
    $("workflowName").value = item?.name || "";
    $("workflowText").value = item?.text || text;
    $("workflowText").readOnly = saved;
    $("workflowCreate").hidden = $("workflowSave").hidden = saved;
    $("workflowCopy").hidden =
      $("workflowRemove").hidden =
      $("workflowUse").hidden =
        !saved;
    workflowStatus(
      saved
        ? $("task").value.trim()
          ? "Your current draft will appear below these instructions."
          : "Use in chat to add your own input and review before sending."
        : "Use lowercase letters, numbers and hyphens. Keep secrets out of saved text.",
    );
  }
  async function selectWorkflow() {
    const name = $("workflowPick").value;
    const id = ++workflowRequest;
    workflowForm(null);
    if (!name) {
      $("workflowName").focus();
      return;
    }
    $("workflowCreate").hidden = $("workflowSave").hidden = true;
    $("workflowText").readOnly = true;
    workflowStatus("Loading…");
    try {
      const item = await api("workflows", { action: "show", name });
      if (id === workflowRequest) workflowForm(item);
    } catch (e) {
      if (id === workflowRequest) workflowStatus(e.message, true);
    }
  }
  async function openWorkflows(preferred = "", instructions = null, name = "") {
    closeDialogs();
    const id = ++workflowRequest;
    const dialog = $("workflowDialog");
    const picker = $("workflowPick");
    workflowForm(null, instructions ?? "");
    picker.replaceChildren(new Option("New workflow", ""));
    picker.disabled = true;
    $("workflowName").value = name;
    dialog.showModal();
    try {
      const { names } = await api("workflows");
      if (id !== workflowRequest || !dialog.open) return;
      for (const key of names) picker.add(new Option(key, key));
      picker.disabled = false;
      if (preferred && !names.includes(preferred)) {
        workflowStatus("No saved workflow named " + preferred + ".", true);
        return;
      }
      if (names.length && instructions === null) {
        picker.value = preferred || names[0];
        await selectWorkflow();
        picker.focus();
      } else $("workflowName").focus();
    } catch (e) {
      if (id === workflowRequest) workflowStatus(e.message, true);
    }
  }
  function workflowInComposer(text) {
    $("task").value = text;
    $("task").dispatchEvent(new Event("input"));
    $("task").focus();
  }
  async function workflowShortcut(draft) {
    const [, action = "", name = "", input = ""] =
      /^[:/]workflows?(?:\s+(\S+)(?:\s+(\S+)(?:\s+([\s\S]*))?)?)?$/i.exec(
        draft,
      ) || [];
    if (action === "run" && name) {
      const owner = currentChat();
      try {
        const result = await api("workflows", { action: "show", name, input });
        if (owner === currentChat() && $("task").value.trim() === draft)
          workflowInComposer(result.draft);
      } catch (e) {
        toast(e.message, true);
      }
      return;
    }
    if (
      !action ||
      (action === "list" && !name) ||
      (["show", "remove"].includes(action) && name && !input)
    ) {
      workflowInComposer("");
      return openWorkflows(name);
    }
    if (action === "save") return openWorkflows("", input, name);
    toast(
      "Use /workflow to browse or /workflow run name to draft a message.",
      true,
    );
  }
  $("workflowPick").onchange = selectWorkflow;
  $("workflowCopy").onclick = () => {
    ++workflowRequest;
    $("workflowPick").value = "";
    workflowForm(null, $("workflowText").value);
    $("workflowName").focus();
  };
  $("workflowSave").onclick = async () => {
    const name = $("workflowName").value.trim(),
      text = $("workflowText").value;
    const id = ++workflowRequest;
    $("workflowSave").disabled = true;
    try {
      const item = await api("workflows", { action: "save", name, text });
      if (id !== workflowRequest || !$("workflowDialog").open) return;
      const picker = $("workflowPick");
      picker.add(new Option(name, name));
      picker.value = name;
      picker.disabled = false;
      if (/^[:/]workflows?\s+save(?:\s|$)/i.test($("task").value.trim()))
        workflowInComposer("");
      workflowForm(item);
      workflowStatus("Saved locally. Use in chat to review a draft.");
      $("workflowUse").focus();
    } catch (e) {
      if (id === workflowRequest) workflowStatus(e.message, true);
    } finally {
      $("workflowSave").disabled = false;
    }
  };
  $("workflowUse").onclick = () => {
    const name = $("workflowPick").value;
    if (!name || $("workflowUse").hidden) return;
    const input = $("task").value.trim();
    const text = $("workflowText").value;
    $("workflowDialog").close();
    workflowInComposer(
      "Saved workflow (" +
        name +
        ")\n" +
        text +
        (input && input !== text ? "\n\nInput for this run\n" + input : ""),
    );
  };
  $("workflowRemove").onclick = async () => {
    const name = $("workflowPick").value;
    if (
      !name ||
      !confirm("Remove the saved workflow “" + name + "” from this computer?")
    )
      return;
    const id = ++workflowRequest;
    try {
      await api("workflows", { action: "remove", name });
      if (id !== workflowRequest || !$("workflowDialog").open) return;
      await openWorkflows();
      workflowStatus("Removed " + name + ".");
    } catch (e) {
      if (id === workflowRequest) workflowStatus(e.message, true);
    }
  };

  return { open: openWorkflows, shortcut: workflowShortcut };
}
