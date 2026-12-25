"use client";

import { createContext, useCallback, useContext, useMemo, useReducer, type ReactNode } from "react";
import { landingSamples, type LandingSample, type LandingSampleDraft, type LandingSampleId } from "./landing-samples";
import { initialLandingSampleState, landingSampleReducer } from "./landing-sample-state";

type LandingSampleContextValue = {
  sampleId: LandingSampleId;
  sample: LandingSample;
  draft: LandingSampleDraft;
  selectSample: (id: LandingSampleId) => void;
  updateDraft: (partial: Partial<LandingSampleDraft>) => void;
  drafts: Record<LandingSampleId, LandingSampleDraft>;
};

const LandingSampleContext = createContext<LandingSampleContextValue | null>(null);

export function LandingSampleProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(landingSampleReducer, initialLandingSampleState);
  const selectSample = useCallback((id: LandingSampleId) => {
    dispatch({ type: "select", id });
  }, [dispatch]);
  const updateDraft = useCallback((partial: Partial<LandingSampleDraft>) => {
    dispatch({ type: "update-draft", partial });
  }, [dispatch]);
  const value = useMemo<LandingSampleContextValue>(() => ({
    sampleId: state.sampleId,
    sample: landingSamples[state.sampleId],
    draft: state.drafts[state.sampleId],
    selectSample,
    updateDraft,
    drafts: state.drafts,
  }), [state, selectSample, updateDraft]);

  return <LandingSampleContext.Provider value={value}>{children}</LandingSampleContext.Provider>;
}

export function useLandingSample() {
  const context = useContext(LandingSampleContext);
  if (context === null) {
    throw new Error("useLandingSample must be used within a LandingSampleProvider.");
  }
  return context;
}
