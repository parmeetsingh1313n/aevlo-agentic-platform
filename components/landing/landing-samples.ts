export type LandingSampleId = "morning" | "weekly";

export type LandingSampleDraft = {
  prompt: string;
  time: string;
  destination: string;
  days: number[];
};

export type LandingSample = {
  id: LandingSampleId;
  name: string;
  role: string;
  prompt: string;
  schedule: string;
  time: string;
  destination: string;
  days: readonly number[];
  tools: readonly string[];
  resultTitle: string;
  resultItems: readonly { label: string; title: string; detail: string }[];
};

// Synthetic examples only; these definitions do not connect tools or run tasks.
// Days use the existing landing schedule convention: Monday = 0, Sunday = 6.
export const landingSamples: Readonly<Record<LandingSampleId, LandingSample>> = {
  morning: {
    id: "morning",
    name: "Morning brief",
    role: "Daily planning assistant",
    prompt: "Bring together my calendar, important emails, and priorities for the day.",
    schedule: "Every weekday",
    time: "08:30",
    destination: "Example inbox",
    days: [0, 1, 2, 3, 4],
    tools: ["googlecalendar", "gmail", "notion"],
    resultTitle: "A little clarity for the day ahead.",
    resultItems: [
      { label: "Calendar", title: "09:30 · Product check-in", detail: "Bring the launch checklist and your open questions." },
      { label: "Inbox", title: "Partner review needs a reply", detail: "The example thread asks you to confirm Thursday’s agenda." },
      { label: "Priorities", title: "Finish the launch checklist", detail: "Start with the two items marked for today." },
    ],
  },
  weekly: {
    id: "weekly",
    name: "Weekly recap",
    role: "Weekly planning assistant",
    prompt: "Summarize this week’s progress, open questions, and priorities for next week.",
    schedule: "Every Friday",
    time: "16:00",
    destination: "Example Slack channel",
    days: [4],
    tools: ["slack", "github", "googledocs"],
    resultTitle: "Your week, with the loose ends gathered.",
    resultItems: [
      { label: "Progress", title: "Launch checklist reviewed", detail: "The example project is ready for the next review." },
      { label: "Open question", title: "Confirm the handover owner", detail: "Keep this on the agenda before the project moves forward." },
      { label: "Next week", title: "Prepare the partner review", detail: "Gather the draft agenda and the remaining decisions." },
    ],
  },
};

function createDraft(sample: LandingSample): LandingSampleDraft {
  return {
    prompt: sample.prompt,
    time: sample.time,
    destination: sample.destination,
    days: [...sample.days],
  };
}

export const initialLandingDrafts: Record<LandingSampleId, LandingSampleDraft> = {
  morning: createDraft(landingSamples.morning),
  weekly: createDraft(landingSamples.weekly),
};
