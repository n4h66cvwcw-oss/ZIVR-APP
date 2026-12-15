import express, { type Express, type Request, type Response } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import subProfilesRouter from "./routes/sub-profiles";
import agentRouter from "./routes/agent";
import gptActionsRouter from "./routes/gpt-actions";
import calendarProposalsRouter from "./routes/calendar-proposals";
import { logger } from "./lib/logger";
import { MAX_MESSAGE_REQUEST_BYTES } from "./lib/message-content";
import { rejectBannedUser, rejectFrozenUser } from "./lib/moderation";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
// 4 MiB fits one inline image (2 MiB decoded / ~2.7 MiB base64) plus JSON.
app.use(express.json({ limit: MAX_MESSAGE_REQUEST_BYTES }));
app.use(express.urlencoded({ extended: true, limit: MAX_MESSAGE_REQUEST_BYTES }));

app.use("/api", rejectFrozenUser);
app.use("/api", rejectBannedUser);
app.use("/api", router);
// External agents call /v1 directly. The same routers are also mounted at /api/v1.
app.use("/v1", rejectFrozenUser);
app.use("/v1/sub-profiles", subProfilesRouter);
app.use("/v1/agent", agentRouter);
// ChatGPT Actions OAuth. Connector-owned; not part of /v1/agent.
app.use("/v1/gpt-actions", gptActionsRouter);
app.use("/v1/calendar/proposals", calendarProposalsRouter);

const PRIVACY_URL = "https://zivrapp.com/privacy";
const SUPPORT_URL = "https://zivrapp.com/support";

function redirectPermanent(location: string) {
  return (_req: Request, res: Response) => {
    res.status(301).setHeader("Location", location).end();
  };
}

for (const path of ["/privacy", "/privacy/"]) {
  app.get(path, redirectPermanent(PRIVACY_URL));
  app.head(path, redirectPermanent(PRIVACY_URL));
}
for (const path of ["/support", "/support/"]) {
  app.get(path, redirectPermanent(SUPPORT_URL));
  app.head(path, redirectPermanent(SUPPORT_URL));
}

export default app;
