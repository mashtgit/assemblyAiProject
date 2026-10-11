// graphify OpenCode plugin (V2).
// Auto-loaded from .opencode/plugins/ — no config entry needed.
// Injects a knowledge graph reminder into the system prompt when the graph exists.
import { existsSync } from "fs";
import { join } from "path";

export default {
  id: "graphify",
  async setup(ctx) {
    await ctx.session.hook("context", (event) => {
      try {
        const dir = ctx.location?.directory;
        if (!dir) return;
        if (!existsSync(join(dir, "graphify-out", "graph.json"))) return;
        event.system.push({ type: "text", text: "[graphify] knowledge graph at graphify-out/. For focused questions, run graphify query with your question (scoped subgraph, usually much smaller than GRAPH_REPORT.md) instead of grepping raw files. Read GRAPH_REPORT.md only for broad architecture context." });
      } catch {
        // never break the request pipeline on a reminder failure
      }
    });
  },
};
