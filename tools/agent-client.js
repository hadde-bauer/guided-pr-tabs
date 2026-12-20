#!/usr/bin/env node
/* Talks to native/guided-pr-agent.js the way the browser does
   (length-prefixed JSON) and prints every message it sends back.
   Usage: node tools/agent-client.js '{"type":"detect"}'
          node tools/agent-client.js '{"type":"regenerate","repo":"o/r","number":1,"tool":"claude","dryRun":true}' */
const { spawn } = require("child_process");
const path = require("path");
const host = spawn(process.execPath, [path.join(__dirname, "..", "native", "guided-pr-agent.js")], { stdio: ["pipe", "pipe", "inherit"] });
const message = Buffer.from(process.argv[2] || '{"type":"detect"}');
const header = Buffer.alloc(4);
header.writeUInt32LE(message.length, 0);
host.stdin.write(Buffer.concat([header, message]));
let pending = Buffer.alloc(0);
host.stdout.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE(0)) {
    const size = pending.readUInt32LE(0);
    const reply = JSON.parse(pending.subarray(4, 4 + size).toString());
    pending = pending.subarray(4 + size);
    console.log(new Date().toISOString().slice(11, 19), JSON.stringify(reply).slice(0, 4000));
    if (["tools", "models", "done", "error", "review-comments", "comment", "reply"].includes(reply.type)) { host.stdin.end(); }
  }
});
