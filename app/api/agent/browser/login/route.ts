import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { createBrowserLoginHandler } from "@/lib/browser-login";
import { submitBrowserLogin } from "@/lib/browser-runtime";
import { rememberSteelLogin } from "@/db/private-logins";

export const runtime = "nodejs";
export const maxDuration = 40;
export const POST = createBrowserLoginHandler({ getSession: () => getServerSession(authOptions), getAgent: getAgentForUser, submit: submitBrowserLogin, remember: rememberSteelLogin });
