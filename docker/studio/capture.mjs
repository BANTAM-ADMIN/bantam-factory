// Capture retries operate on the existing viewport. Input has already been dispatched.
export async function captureStudioViewport(send, session) {
  const options = { format: "jpeg", quality: 78, captureBeyondViewport: false };
  const capture = (extra = {}) => send("Page.captureScreenshot", { ...options, ...extra }, session, 3000);
  try {
    return await capture();
  } catch (first) {
    // Reactivate the headless surface before asking Chromium to paint again.
    await send("Page.bringToFront", {}, session, 1500).catch(() => {});
    try {
      return await capture();
    } catch {
      try {
        return await capture({ fromSurface: false });
      } catch (last) {
        return { frameError: "Page.captureScreenshot failed after retry: " + last.message + " (first: " + first.message + ")" };
      }
    }
  }
}
