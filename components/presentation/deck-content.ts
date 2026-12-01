export type SlideId =
  | "cover" | "product" | "architecture" | "stack" | "auth" | "create"
  | "config" | "conflict" | "chat" | "runtime" | "toolstates" | "connect"
  | "disconnect" | "questions" | "routine" | "schedule" | "storage"
  | "boundaries" | "example" | "roadmap" | "routine-management" | "history"
  | "activity" | "marketplace" | "launch" | "desktop" | "recap" | "quiz"
  | "references" | "finale";

export type DeckSlide = {
  id: SlideId;
  section: string;
  eyebrow: string;
  title: string;
  description: string;
  takeaway: string;
  status?: "Future";
  notes: string[];
  sources: { label: string; path?: string; url?: string; detail: string }[];
};

function slide(
  id: SlideId,
  section: string,
  title: string,
  description: string,
  takeaway: string,
  notes: string[],
  status?: "Future",
): DeckSlide {
  return { id, section, eyebrow: "", title, description, takeaway, notes, sources: [], ...(status ? { status } : {}) };
}

export const slides: DeckSlide[] = [
  slide("cover", "The idea", "Make room for real work",
    "Explore Aevlo's product vision: purposeful agents, connected accounts, and a clear path from a request to work you can review.",
    "Put the work, the choices, and the outcome in one workspace.", [
      "Aevlo is a personal workspace for giving AI agents a clear purpose and working with them through a conversation.",
      "This walkthrough presents the product vision through interactive examples, including the intended experience for recurring work and reviewing results.",
      "The examples use authored content and do not access an inbox, send messages, or change a person's accounts.",
    ]),
  slide("product", "The idea", "An agent for each purpose",
    "Give an agent a job, shape how it helps, choose the apps it can use, and keep the conversation focused on that work.",
    "A clear assignment makes an agent easier to guide and evaluate.", [
      "An inbox assistant, a meeting organizer, and a research assistant have different goals and need different instructions.",
      "Each agent combines a saved purpose, a current conversation, and the integrations selected for its work.",
      "Start with one useful job rather than giving an agent an open-ended assignment.",
    ]),
  slide("architecture", "The idea", "A request has four parts",
    "Your request states the goal, the agent's instructions shape its approach, connected apps provide access, and the result shows what happened.",
    "Follow the goal, the guidance, the access, and the outcome.", [
      "The person supplies the goal and any details that matter to the result.",
      "Saved instructions establish the agent's role and preferences across new requests.",
      "An integration supplies a specific capability only when the agent is allowed to use it and account access is ready.",
      "The final response should distinguish an answer, a proposal, and a confirmed action.",
    ]),
  slide("stack", "The idea", "Different work, one workspace",
    "Bring inbox triage, meeting preparation, project updates, and recurring briefs into a consistent flow of requests, clarification, and review.",
    "Use the same workflow while giving each agent a specific job.", [
      "An inbox workflow can group messages by priority and identify items that need a reply.",
      "A meeting workflow can collect the time, attendees, and agenda before taking the next step.",
      "A project workflow can turn updates into a concise brief with clear next actions.",
      "These are example workloads; the exact actions depend on the instructions and integrations available to the agent.",
    ]),
  slide("auth", "Your workspace", "Your agents belong to you",
    "Sign in with Google or GitHub to open your workspace and work with the agents attached to your account.",
    "A personal workspace keeps ownership clear.", [
      "Sign-in identifies the person using the workspace.",
      "An agent is attached to its owner, and access to that agent is checked when its details or conversation are requested.",
      "Signing in to Aevlo is separate from granting an agent access to Gmail, Slack, or another app.",
    ]),
  slide("create", "Your workspace", "Give your agent a job",
    "Choose a name and avatar, describe the work, then create a dedicated space for that agent's instructions and conversation.",
    "Name the job and explain what a useful result looks like.", [
      "A specific name makes an agent easy to find among several different workloads.",
      "Instructions can describe the goal, preferred tone, important constraints, and the format of the result.",
      "The creation example changes only the presentation; the real workspace saves the agent to its owner's account.",
    ]),
  slide("config", "Your workspace", "Save the guidance you want",
    "Edit the agent's instructions as a draft, review the changes, and choose Save when you want new requests to use them.",
    "The agent follows saved instructions, not unfinished edits.", [
      "The editing area is a working draft until Save confirms the change.",
      "A new request uses the saved instructions, so finish saving before asking the agent to follow updated guidance.",
      "Discard restores the saved version when the latest draft is not the one you want.",
    ]),
  slide("conflict", "Your workspace", "Keep control of competing edits",
    "If another session changes the agent while you are editing, compare both versions and deliberately choose which changes to keep.",
    "Preserve the draft and check the saved result before writing again.", [
      "Another tab or session can save newer instructions while an older draft is still open.",
      "A conflict preserves the draft so the person can use the saved version or retain their own edits for a deliberate save.",
      "A missing save response does not prove the change failed; read back the saved details before deciding how to recover.",
    ]),
  slide("chat", "Doing the work", "Start with a useful request",
    "State the outcome you need, add the context that matters, and let the agent answer or ask for the missing details.",
    "Describe the outcome before prescribing every step.", [
      "A request such as summarize important emails is clearer when it also explains the time range and what counts as important.",
      "The conversation can produce a completed reply, a focused question, an integration suggestion, or a routine draft.",
      "Each agent restores its saved conversation after a reload, with recent turns kept for three days within message and size limits.",
    ]),
  slide("runtime", "Doing the work", "The next step follows the need",
    "The agent can answer directly, ask a focused question, propose recurring work, or use an available integration to complete an immediate request.",
    "Choose the path that moves the request toward a useful result.", [
      "A direct answer needs no external action when the required information is already present.",
      "A missing detail can become a question, while a recurring request can become a draft for review.",
      "An immediate task can use an integration when that capability is available and account access is verified.",
      "An action's result can lead to another step; an uncertain external outcome needs a check before the action is repeated.",
    ]),
  slide("toolstates", "Doing the work", "Selection and access are separate",
    "Choose an integration for the agent, then connect the account it needs. Both choices matter before an app can support the request.",
    "Selecting Gmail does not connect a Gmail account.", [
      "The integration catalog describes the apps the workspace supports.",
      "Enabling an integration allows this agent to use that capability and saves the selection immediately.",
      "Connecting an account grants access separately, and a current readiness check confirms whether that access is usable.",
      "A ready account establishes access; it does not establish that a requested action succeeded.",
    ]),
  slide("connect", "Connected work", "Connect with a clear purpose",
    "Enable the integration, check account access, and complete consent when needed. A complete waiting request continues once every required app is ready.",
    "Verified access can continue a complete waiting request once.", [
      "Connect first checks whether a selected account is already ready, avoiding unnecessary repeat consent.",
      "When consent is needed, the person authorizes the connection in the app's account flow.",
      "Returning from consent triggers a readiness check; the return itself does not prove the account is ready.",
      "A complete immediate request waiting only for access continues once after all required apps are verified ready. Cancel waiting task or start a new conversation to stop it; connection-only requests and routine drafts do not execute from account changes.",
    ]),
  slide("disconnect", "Connected work", "Remove access with clear consequences",
    "Review the shared-account impact, confirm the connection to remove, and refresh readiness to see what access remains.",
    "Disable changes an agent's selection; Disconnect removes an account connection.", [
      "Disconnect removes the verified account connection while retaining the agent's enabled integration preference.",
      "The same account connection may support other agents belonging to the person, so removal can affect those agents too.",
      "Another authorized account may still leave the integration connected after one connection is removed.",
      "If the removal result is unclear, refresh status before making another deliberate attempt.",
    ]),
  slide("questions", "Connected work", "Clarify what changes the result",
    "Choose a useful option, write your own answer, or add context when the agent needs a detail before it can continue.",
    "A good question removes uncertainty that matters to the task.", [
      "The agent asks for missing scope, timing, destination, or message details before requesting access or taking action.",
      "Choices make common answers easy, while custom text allows a person to explain a different need.",
      "Submitting the answers creates the next conversation turn and keeps the details visible in context.",
    ]),
  slide("routine", "Connected work", "Turn recurring work into a draft",
    "Describe the goal, schedule, destination, and required apps, then review a routine proposal before deciding what to do with it.",
    "A complete draft defines the work without claiming it has run.", [
      "A routine proposal gathers the goal, instructions, local time, start date, recurrence, and required integrations.",
      "The schedule should make the time zone and selected weekdays clear.",
      "The proposal restores with the saved conversation; Create or Update separately saves its routine definition. Unsubmitted card edits remain local.",
      "A newly created routine is inactive. Activate it after reviewing the saved instructions, timing, and required apps.",
    ]),
  slide("schedule", "Connected work", "Give recurring work a rhythm",
    "Review the local schedule, keep the routine active, check access when it is due, and record the result of each run.",
    "Recurring work needs clear timing, current access, and a visible outcome.", [
      "Saved routines become eligible for background execution after activation, illustrated here with a morning inbox brief.",
      "The routine's local time, time zone, and recurrence determine when the work is due.",
      "Each run checks current instructions and app access before acting, and records failed or uncertain outcomes clearly.",
      "Schedule shows the next occurrence; History shows each run's status and output, and terminal results also appear in chat.",
    ]),
  slide("storage", "Staying in control", "Know what stays with you",
    "Saved agents, integration choices, and recent conversations return with your workspace; unfinished local edits remain drafts until submitted.",
    "Saved choices and temporary drafts have different lifetimes.", [
      "The agent's name, avatar, saved instructions, and selected integrations survive a reload.",
      "Submitted messages, guided answers, and original routine proposals restore for three days within message and size limits. Unsent composer text, incomplete answers, and unsaved card or profile edits remain local.",
      "Account connections are managed separately from the conversation and checked when the agent needs access.",
      "New conversation clears the agent's saved thread and cancels waiting work; a late reply cannot restore the cleared conversation.",
    ]),
  slide("boundaries", "Staying in control", "Keep intent, access, and outcome clear",
    "A request describes what you want, account access determines what the agent can use, and the action's result establishes what actually happened.",
    "A confident reply is not a substitute for a confirmed result.", [
      "An answer or proposal should be described according to what it actually contains.",
      "An enabled integration, connected account, or routine draft cannot prove that an external action completed.",
      "If an action may have run but its result is uncertain, inspect the connected service before repeating the task.",
      "The conversation should make uncertainty visible rather than implying success.",
    ]),
  slide("example", "Staying in control", "A morning inbox brief",
    "Choose the agent, save its guidance, connect demo Gmail, request a brief, and inspect which sample messages need attention.",
    "Connect first, then deliberately request and review the result.", [
      "This walkthrough uses three authored sample emails and fixed sample summaries; it does not read a real inbox or call an agent.",
      "Saving the instructions is a prerequisite in the example, while the authored result does not change based on the typed instructions or request.",
      "Changing instructions or account access requires a new example request before the result can be revisited.",
      "The example summarizes content only; no email is sent and no recurring work is activated.",
    ]),
  slide("roadmap", "Your wider workspace", "Carry work beyond one conversation",
    "Connect the experience across managed routines, returning conversations, reviewable activity, integration discovery, and a workspace ready for regular use.",
    "The product vision joins requesting, repeating, and reviewing work.", [
      "The next part connects routine management, saved conversations, and run results with the wider product vision.",
      "Routine management turns a reviewed proposal into work the person can manage over time.",
      "History and activity help the person understand earlier choices and the outcome of each run.",
      "Integration discovery and a consistent access point make the workspace easier to use regularly; the virtual workspace remains future work.",
    ]),
  slide("routine-management", "Your wider workspace", "Manage the work you repeat",
    "Review a complete proposal, save the routine, adjust its timing, pause it when needed, and confirm removal when the work is finished.",
    "Keep recurring work editable and under the person's control.", [
      "This experience begins with a complete routine proposal and explicit Create or Update; a new routine starts inactive until activated.",
      "A routine list brings the goal, schedule, required apps, and next occurrence into one place.",
      "Edits remain reviewable until the person confirms Update, and pausing preserves the routine for later use.",
      "Removal identifies the routine and asks for confirmation before deleting it; recent run results remain available in History.",
    ]),
  slide("history", "Your wider workspace", "Return to the conversation",
    "Open an agent, revisit earlier requests and decisions, and continue the same thread with the context you need.",
    "Returning to work should not mean reconstructing every earlier choice.", [
      "Each agent has one saved conversation that restores across visits, with recent turns kept for three days within message and size limits.",
      "Submitted questions and answers, original routine proposals, and integration suggestions return with the requests they helped clarify. Restored proposals still require explicit Create or Update.",
      "Routine results also appear in chat for review, while the next request uses the agent's conversation rather than those display-only run entries.",
      "New conversation clears the saved thread and fences late replies. Saved routine definitions remain separately available in Schedule.",
    ]),
  slide("activity", "Your wider workspace", "See what happened to the work",
    "Review when a routine ran, which task it attempted, its outcome, and the result that needs your attention.",
    "Make the outcome of recurring work easy to inspect.", [
      "History connects each manual or scheduled run to its routine, due time, status, and recorded output or error.",
      "A completed result, a failed attempt, and an uncertain outcome need distinct explanations.",
      "A concise summary can help the person decide whether to inspect the full result or take a next step.",
      "When an external action has an uncertain outcome, checking the connected service takes precedence over repeating it blindly.",
    ]),
  slide("marketplace", "Your wider workspace", "Find the apps your work needs",
    "Explore integrations by the jobs they support, see which accounts are connected, and choose the capabilities each agent should use.",
    "Discover capabilities without losing control of account access.", [
      "The integration-discovery experience brings supported apps and existing connections into one place.",
      "An app's description should explain the workloads it can help with before the person chooses it.",
      "Choosing an integration for an agent remains separate from connecting or removing an account.",
      "The current catalog includes Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs, and Reddit.",
    ]),
  slide("launch", "Your wider workspace", "Make the workspace part of your day",
    "Open Aevlo from a consistent place, sign in, and return to the agents and connected workflows you use regularly.",
    "A useful workspace should be easy to return to.", [
      "The launch experience brings sign-in, saved agents, and connected workloads together behind a consistent access point.",
      "A first visit should make it clear what to create, what to connect, and how to ask for a useful result.",
      "A returning visit should make the next task easy to find without repeating setup unnecessarily.",
      "This walkthrough does not claim that Aevlo has been published or that external accounts were used during the examples.",
    ]),
  slide("desktop", "Your wider workspace", "A virtual workspace",
    "A future virtual desktop would give an agent a separate place to use a browser, inspect pages, and work through tasks beyond connected apps.",
    "Virtual workspace implementation is future work.", [
      "A separate virtual desktop is a future extension of the workspace, after the connected-app workflows.",
      "It could support tasks such as visiting product pages and comparing information when an integration is unavailable.",
      "The person would need clear visibility into the workspace and the actions the agent is taking.",
      "Desktop access, agent control, session continuity, and pause behavior still require implementation; this presentation does not operate a virtual machine.",
    ], "Future"),
  slide("recap", "The walkthrough", "Purpose, access, and review",
    "Give the agent a clear job, save its guidance, connect the apps it needs, and keep both proposals and outcomes easy to review.",
    "Useful work begins with a clear purpose and ends with a result you understand.", [
      "The agent's purpose explains what kind of work it should help with.",
      "Saved guidance and verified account access shape the next request.",
      "Questions remove missing details, while routine drafts make recurring work reviewable before activation.",
      "The broader product experience connects recurring work with history and visible outcomes, followed by the future virtual workspace.",
    ]),
  slide("quiz", "The walkthrough", "Check the important choices",
    "Predict which instructions guide a request, what connecting an account proves, what survives a reload, and how to recover from an uncertain outcome.",
    "Understanding the choices makes the workflow easier to trust.", [
      "New requests use saved instructions rather than unfinished edits.",
      "Selecting an integration or returning from consent does not by itself establish ready account access.",
      "Saved agent details and recent submitted conversations return after a reload. Unsubmitted edits remain local; restored routine proposals still require Create or Update.",
      "An uncertain external outcome calls for checking the connected service before repeating the action.",
    ]),
  slide("references", "The walkthrough", "Choose the next useful workflow",
    "Pick one repetitive task, define a useful result, identify the apps it needs, and work through the choices that shape it.",
    "Begin with a workload that is easy to explain and review.", [
      "An inbox brief is useful when the person can explain which messages matter and what needs attention.",
      "Meeting preparation works best when the agent has the time, attendees, and intended outcome.",
      "A recurring project update needs clear timing, a destination, and the information to include.",
      "Choose one workflow, evaluate its results, and refine the guidance before expanding the agent's role.",
    ]),
  slide("finale", "The walkthrough", "Make room for your real work",
    "Bring purposeful agents, connected workflows, recurring tasks, and reviewable outcomes into a workspace shaped around the work you care about.",
    "Give your work a clear home and your agent a clear purpose.", [
      "The product vision is a workspace where requests, recurring work, and review belong together.",
      "The person keeps control over instructions, integration choices, account access, and the decision to act.",
      "A useful agent makes the work understandable, including the choices still needed and any uncertainty in the result.",
    ]),
];
