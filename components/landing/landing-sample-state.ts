import { initialLandingDrafts, type LandingSampleDraft, type LandingSampleId } from "./landing-samples";

export type LandingSampleState = {
  sampleId: LandingSampleId;
  drafts: Record<LandingSampleId, LandingSampleDraft>;
};

export type LandingSampleAction =
  | { type: "select"; id: LandingSampleId }
  | { type: "update-draft"; partial: Partial<LandingSampleDraft> };

export const initialLandingSampleState: LandingSampleState = {
  sampleId: "morning",
  drafts: initialLandingDrafts,
};

export function landingSampleReducer(state: LandingSampleState, action: LandingSampleAction): LandingSampleState {
  switch (action.type) {
    case "select":
      return action.id === state.sampleId ? state : { ...state, sampleId: action.id };
    case "update-draft": {
      const draft = state.drafts[state.sampleId];
      return {
        ...state,
        drafts: {
          ...state.drafts,
          [state.sampleId]: {
            ...draft,
            ...action.partial,
            days: action.partial.days === undefined ? draft.days : [...action.partial.days],
          },
        },
      };
    }
  }
}
