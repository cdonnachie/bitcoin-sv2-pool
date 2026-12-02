// Copying has to work over plain HTTP, which is how Umbrel serves this dashboard on a LAN
// address. navigator.clipboard exists only in a secure context (HTTPS, or localhost), so
// there it is simply absent and every call throws. document.execCommand("copy") is
// deprecated but still works in every browser and needs no secure context, so it is the
// fallback that actually copies rather than asking someone to select the text by hand.
async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Blocked or refused; the selection path below still works.
    }
  }

  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  // Off-screen, but not display:none or visibility:hidden -- an unrendered field cannot
  // hold a selection, and the copy would silently do nothing.
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  document.body.appendChild(area);

  const previous = document.activeElement;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (previous && typeof previous.focus === "function") previous.focus();
  }
}

// When copying is refused outright, leave the value selected so Ctrl+C finishes the job.
function selectElementText(element) {
  if (!element) return;
  try {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // Nothing more to offer; the value is on screen either way.
  }
}

// Wires a button to copy a value, and says what happened rather than what to do next.
function wireCopyButton(button, getText, { label = "Copy", valueElement = null } = {}) {
  if (!button) return;
  button.onclick = async () => {
    const copied = await copyText(getText());
    if (!copied) selectElementText(valueElement);
    button.textContent = copied ? "Copied" : "Press Ctrl+C";
    setTimeout(() => {
      button.textContent = label;
    }, 2000);
  };
}
