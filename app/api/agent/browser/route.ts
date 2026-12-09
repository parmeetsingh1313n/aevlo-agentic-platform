import { browserHandlers } from "./handlers";
export const runtime = "nodejs";
// Steel release and profile confirmation may each take up to one minute.
export const maxDuration = 300;
export const GET = browserHandlers.GET;
export const POST = browserHandlers.POST;
export const PATCH = browserHandlers.PATCH;
