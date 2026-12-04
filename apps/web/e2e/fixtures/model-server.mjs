// Test-only model server speaking the Ollama wire protocol. Used by e2e tests so
// the real NULL server and UI can be exercised without a GPU or a downloaded model.
// It is never used by NULL itself.
import http from "node:http";

const port = Number(process.env.PORT ?? 11999);
const filePath = process.env.E2E_FILE ?? "";

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/api/tags") {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ models: [{ name: "e2e-model:3b", size: 2_000_000_000, details: { parameter_size: "3B", quantization_level: "Q4_K_M" } }] }));
      }
      if (req.url !== "/api/chat") {
        res.statusCode = 404;
        return res.end();
      }
      const parsed = JSON.parse(body);
      const last = parsed.messages.at(-1)?.content ?? "";
      const hasTool = parsed.messages.some((m) => m.content.includes("<tool_output"));
      let lines;
      if (hasTool) lines = [{ message: { content: "The file contains: hello from e2e." } }];
      else if (parsed.tools && /read/i.test(last) && filePath) lines = [{ message: { content: "I'll read that file.", tool_calls: [{ function: { name: "fs__read", arguments: { path: filePath } } }] } }];
      else lines = "NULL is online. Streaming works.".split(" ").map((w, i) => ({ message: { content: (i ? " " : "") + w } }));
      lines.push({ done: true, done_reason: "stop", prompt_eval_count: 20, eval_count: lines.length });
      res.setHeader("content-type", "application/x-ndjson");
      let i = 0;
      const tick = () => {
        if (i >= lines.length) return res.end();
        res.write(JSON.stringify(lines[i++]) + "\n");
        setTimeout(tick, 40);
      };
      tick();
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`e2e model server on ${port}`));
