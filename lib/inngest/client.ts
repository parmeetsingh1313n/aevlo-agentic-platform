import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "aevlo",
  eventKey: process.env.INNGEST_EVENT_KEY,
  ...(process.env.NODE_ENV === "development" ? { isDev: true } : {}),
});
