export function enableReuseGuidance(t) {
  const old = process.env.BANTAM_REUSE_FIRST;
  t.after(() => {
    if (old === undefined) delete process.env.BANTAM_REUSE_FIRST;
    else process.env.BANTAM_REUSE_FIRST = old;
  });
  process.env.BANTAM_REUSE_FIRST = "1";
}
