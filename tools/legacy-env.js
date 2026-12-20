/* The tools' variables were called GPT_* before: read the old names as
   GPR_*, with a warning, so an old shell setup doesn't silently run less. */
for (const name of ["PROFILE", "LAYOUTS", "ONLY", "E2E_WRITE", "EXT", "REPO", "DEV_PORT"]) {
  const old = process.env["GPT_" + name];
  if (old === undefined) continue;
  if (process.env["GPR_" + name] === undefined) {
    process.env["GPR_" + name] = old;
    console.warn("GPT_" + name + " is now GPR_" + name + ".");
  } else {
    console.warn("GPT_" + name + " is ignored: GPR_" + name + " is set.");
  }
}
