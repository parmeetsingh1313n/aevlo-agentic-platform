import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { createBrowserCaptchaHandler } from "@/lib/browser-login";
import { captureBrowserLoginCaptcha } from "@/lib/browser-runtime";

export const runtime = "nodejs";
export const maxDuration = 30;
export const GET = createBrowserCaptchaHandler({ getSession: () => getServerSession(authOptions), getAgent: getAgentForUser, capture: captureBrowserLoginCaptcha });
