import type { FastifyInstance } from "fastify";
import type { NullContext } from "../context.ts";
import { aiRoutes } from "./ai.ts";
import { actionRoutes } from "./actions.ts";
import { dataRoutes } from "./data.ts";
import { systemRoutes } from "./system.ts";
import { workflowRoutes } from "./workflows.ts";

export function registerRoutes(app: FastifyInstance, ctx: NullContext) {
  systemRoutes(app, ctx);
  aiRoutes(app, ctx);
  actionRoutes(app, ctx);
  dataRoutes(app, ctx);
  workflowRoutes(app, ctx);
}
